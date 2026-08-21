/**
 * Regression tests for three failures found on 2026-08-19 while editing a live
 * ESP32-S3 schematic. Each one was silent or misleading in a way that cost real
 * debugging time, so each gets a test that fails loudly if the fix is reverted.
 *
 *  1. Element-id high-water mark. schematic-reader used to take maxId from the
 *     HEAD line alone. Documents whose HEAD has no maxId field then reported 0,
 *     SchematicWriter began allocating at e1, and every new element collided
 *     with an existing one. EasyEDA rejected the upload with a bare "the format
 *     may be invalid" that pointed nowhere near the cause.
 *
 *  2. Document-form sniffing in validateByDocType. EasyEDA has two forms of the
 *     same document: the newline-delimited JSON-array archive form (inside
 *     .epro) that the Zod schema describes, and the pipe-delimited runtime form
 *     that getDocumentSource returns. Validating runtime-form source against the
 *     archive-form schema marks every line invalid, and since uploads default to
 *     strict that aborted document_load_from_file for all schematics — including
 *     a byte-identical round-trip of EasyEDA's own output.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSchematic } from '../src/lib/schematic-reader';
import { SchematicWriter } from '../src/lib/schematic-writer';
import { validateByDocType } from '../src/bridge-daemon/tools/schema-tools';

const ESCH_FIXTURE = readFileSync(join(__dirname, 'fixtures/sample.esch'), 'utf8');
const ESYM_FIXTURE = readFileSync(join(__dirname, 'fixtures/sample.esym'), 'utf8');
const SYMBOLS = { 'sym-resistor-uuid': ESYM_FIXTURE };

/** Highest eN actually present in a source, independent of what HEAD claims. */
function highestElementId(source: string): number {
	let max = 0;
	for (const m of source.matchAll(/"e(\d+)"/g)) max = Math.max(max, Number(m[1]));
	return max;
}

const CONTENT_MAX = highestElementId(ESCH_FIXTURE);

test('maxId is recovered from content when HEAD omits it', () => {
	const noMaxId = ESCH_FIXTURE.replace(
		/^\["HEAD",\{[^\n]*\}\]/m,
		'["HEAD",{"originX":0,"originY":0,"version":"2"}]',
	);
	assert.ok(!noMaxId.includes('"maxId"'), 'fixture rewrite should have removed maxId from HEAD');

	const model = parseSchematic(noMaxId, SYMBOLS);
	assert.equal(model.maxId, CONTENT_MAX);
});

test('a stale low maxId in HEAD does not win over the document contents', () => {
	const staleHead = ESCH_FIXTURE.replace(
		/^\["HEAD",\{[^\n]*\}\]/m,
		'["HEAD",{"originX":0,"originY":0,"version":"2.0","maxId":3}]',
	);
	const model = parseSchematic(staleHead, SYMBOLS);
	assert.equal(model.maxId, CONTENT_MAX);
});

test('writer allocates element ids above every existing one when HEAD lacks maxId', () => {
	const noMaxId = ESCH_FIXTURE.replace(
		/^\["HEAD",\{[^\n]*\}\]/m,
		'["HEAD",{"originX":0,"originY":0,"version":"2"}]',
	);
	const model = parseSchematic(noMaxId, SYMBOLS);
	const writer = new SchematicWriter(noMaxId, model);

	// Any element-creating call is enough to exercise the allocator.
	writer.addJunctionWire(100, 100);
	const serialized = writer.serialize();

	// Every id present before must still appear exactly as often as before: a
	// collision would mean the new element reused an existing id.
	const before = ESCH_FIXTURE.match(/"e\d+"/g) ?? [];
	const seenBefore = new Set(before);
	const newIds = (serialized.match(/"e\d+"/g) ?? []).filter((id) => !seenBefore.has(id));
	assert.ok(newIds.length > 0, 'expected at least one freshly allocated element id');
	for (const id of newIds) {
		const n = Number(id.slice(2, -1));
		assert.ok(n > CONTENT_MAX, `new id ${id} must be above the existing high-water mark e${CONTENT_MAX}`);
	}
});

test('runtime-form source is skipped, not reported as entirely invalid', async () => {
	// Shape of what getDocumentSource actually returns: pipe-delimited records.
	const runtimeForm = [
		'{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"abc","version":"1"}|',
		'{"type":"CANVAS","ticket":1,"id":"CANVAS"}||{"originX":0,"originY":0}|',
	].join('\n');

	const report = await validateByDocType(runtimeForm, 1, {});
	assert.ok(report.skipped, 'runtime-form source should report as skipped');
	assert.equal(report.invalidCount, 0);
});

test('archive-form source is still validated normally', async () => {
	const report = await validateByDocType(ESCH_FIXTURE, 1, {});
	assert.ok(!report.skipped, 'archive-form source must not be skipped');
	assert.ok(report.lineCount > 0, 'archive-form source should have been parsed');
});
