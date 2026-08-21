/// <reference types="@jlceda/pro-api-types" />

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { schWireHandlers } from '../src/extension/handlers/sch-wire';
import {
	normalizeWireLine,
	readRuntimeWireState,
	rewriteRuntimeWireSource,
} from '../src/extension/handlers/sch-wire-source';

const WIRE_ID = 'wire000000000001';

function record(type: string, ticket: number, id: string, payload: Record<string, any>): string {
	return `${JSON.stringify({ type, ticket, id })}||${JSON.stringify(payload)}|`;
}

function runtimeSource(): string {
	return [
		'{' + '"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"page-1"}|',
		record('WIRE', 10, WIRE_ID, { zIndex: 50 }),
		record('LINE', 11, 'line000000000001', {
			fillColor: null,
			fillStyle: null,
			strokeColor: null,
			strokeStyle: null,
			strokeWidth: null,
			startX: 100,
			startY: -200,
			endX: 100,
			endY: -220,
			lineGroup: WIRE_ID,
			customMetadata: 'keep-first',
		}),
		record('ATTR', 12, 'attr000000000001', {
			key: 'Relevance',
			value: '[]',
			parentId: WIRE_ID,
			zIndex: 4,
		}),
		record('LINE', 13, 'line000000000002', {
			fillColor: null,
			fillStyle: null,
			strokeColor: null,
			strokeStyle: null,
			strokeWidth: null,
			startX: 100,
			startY: -220,
			endX: 140,
			endY: -220,
			lineGroup: WIRE_ID,
			customMetadata: 'keep-second',
		}),
		record('ATTR', 14, 'attr000000000002', {
			x: 120,
			y: -220,
			rotation: 0,
			value: '',
			keyVisible: false,
			valueVisible: true,
			key: 'NET',
			parentId: WIRE_ID,
			zIndex: 5,
		}),
		record('LINE', 15, 'unrelatedline001', {
			startX: 1,
			startY: 2,
			endX: 3,
			endY: 4,
			lineGroup: 'another-wire',
		}),
	].join('\n');
}

function parsedRecords(source: string): Array<{ header: any; payload: any }> {
	return source.split(/\r?\n/).flatMap((line) => {
		const separator = line.indexOf('||');
		if (separator < 0) return [];
		const payload = line.slice(separator + 2).replace(/\|$/, '');
		return [{ header: JSON.parse(line.slice(0, separator)), payload: JSON.parse(payload) }];
	});
}

test('sch_modify_wire persists split LINE children instead of only mutating the SDK wrapper', async () => {
	const originalEda = (globalThis as any).eda;
	let activeSource = runtimeSource();
	let setCalls = 0;
	let modifyCalls = 0;
	let getCalls = 0;
	try {
		(globalThis as any).eda = {
			sch_PrimitiveWire: {
				get: async () => {
					getCalls++;
					return {
						primitiveId: WIRE_ID,
						line: getCalls === 1
							? [100, 200, 100, 220, 140, 220]
							: [100, 200, 100, 210, 100, 220, 140, 220],
						net: '',
					};
				},
				modify: async () => {
					modifyCalls++;
					throw new Error('The persistence fix must not call the defective SDK modify path');
				},
			},
			sys_FileManager: {
				getDocumentSource: async () => activeSource,
				setDocumentSource: async (source: string) => {
					setCalls++;
					activeSource = source;
					return true;
				},
			},
		};

		const result = await schWireHandlers['sch.wire.modify']({
			primitiveId: WIRE_ID,
			property: {
				line: [100, 200, 100, 210, 100, 220, 140, 220],
			},
		});

		assert.equal(modifyCalls, 0);
		assert.equal(setCalls, 1, 'all LINE children must be committed in one source replacement');
		assert.equal(result.primitiveId, WIRE_ID);
		const state = readRuntimeWireState(activeSource, WIRE_ID);
		assert.deepEqual(state.segments, [
			[100, -200, 100, -210],
			[100, -210, 100, -220],
			[100, -220, 140, -220],
		]);
		assert.deepEqual(state.netValues, [''], 'an existing blank NET attribute must remain blank');

		const records = parsedRecords(activeSource);
		const children = records.filter((entry) =>
			entry.header.type === 'LINE' && entry.payload.lineGroup === WIRE_ID);
		assert.deepEqual(children.map((entry) => entry.header.id).slice(0, 2), [
			'line000000000001',
			'line000000000002',
		]);
		assert.equal(children[0].payload.customMetadata, 'keep-first');
		assert.equal(children[1].payload.customMetadata, 'keep-second');
		assert.equal(children[2].payload.customMetadata, 'keep-second');
		assert.match(children[2].header.id, /^[0-9a-f]{16}$/);
		assert.ok(children[2].header.ticket > 15);
		const unrelated = records.find((entry) => entry.header.id === 'unrelatedline001');
		assert.deepEqual(unrelated?.payload, {
			startX: 1,
			startY: 2,
			endX: 3,
			endY: 4,
			lineGroup: 'another-wire',
		});
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('sch_modify_wire verifies requested style fields after the whole-page write', async () => {
	const originalEda = (globalThis as any).eda;
	let activeSource = runtimeSource();
	const writes: string[] = [];
	try {
		(globalThis as any).eda = {
			sch_PrimitiveWire: {
				get: async () => ({
					primitiveId: WIRE_ID,
					line: [100, 200, 100, 220, 140, 220],
				}),
			},
			sys_FileManager: {
				getDocumentSource: async () => activeSource,
				setDocumentSource: async (source: string) => {
					writes.push(source);
					activeSource = source;
					return true;
				},
			},
		};

		await schWireHandlers['sch.wire.modify']({
			primitiveId: WIRE_ID,
			property: {
				color: '#123456',
				lineWidth: 3,
				lineType: 2,
			},
		});

		assert.equal(writes.length, 1, 'a verified write must not trigger rollback');
		const children = parsedRecords(activeSource).filter((entry) =>
			entry.header.type === 'LINE' && entry.payload.lineGroup === WIRE_ID);
		assert.equal(children.length, 2);
		assert.ok(children.every((entry) => entry.payload.strokeColor === '#123456'));
		assert.ok(children.every((entry) => entry.payload.strokeWidth === 3));
		assert.ok(children.every((entry) => entry.payload.strokeStyle === 2));
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('sch_modify_wire restores the exact source preimage when style readback verification fails', async () => {
	const originalEda = (globalThis as any).eda;
	const originalSource = runtimeSource();
	let activeSource = originalSource;
	const writes: string[] = [];
	try {
		(globalThis as any).eda = {
			sch_PrimitiveWire: {
				get: async () => ({
					primitiveId: WIRE_ID,
					line: [100, 200, 100, 220, 140, 220],
				}),
			},
			sys_FileManager: {
				getDocumentSource: async () => activeSource,
				setDocumentSource: async (source: string) => {
					writes.push(source);
					if (writes.length === 1) {
						activeSource = source.replace(/\"strokeWidth\":3/g, '\"strokeWidth\":99');
					} else {
						activeSource = source;
					}
					return true;
				},
			},
		};

		await assert.rejects(
			schWireHandlers['sch.wire.modify']({
				primitiveId: WIRE_ID,
				property: { lineWidth: 3 },
			}),
			/read-back lineWidth does not match the request.*rolled back to the exact preimage/i,
		);

		assert.equal(writes.length, 2);
		assert.notEqual(writes[0], originalSource);
		assert.equal(writes[1], originalSource, 'rollback must write the byte-exact source preimage');
		assert.equal(activeSource, originalSource, 'rollback readback must match the exact source preimage');
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('sch_modify_wire reports a failed rollback after readback mismatch', async () => {
	const originalEda = (globalThis as any).eda;
	const originalSource = runtimeSource();
	let activeSource = originalSource;
	let writeCount = 0;
	try {
		(globalThis as any).eda = {
			sch_PrimitiveWire: {
				get: async () => ({
					primitiveId: WIRE_ID,
					line: [100, 200, 100, 220, 140, 220],
				}),
			},
			sys_FileManager: {
				getDocumentSource: async () => activeSource,
				setDocumentSource: async (source: string) => {
					writeCount++;
					if (writeCount === 1) {
						activeSource = source.replace(/\"strokeStyle\":2/g, '\"strokeStyle\":0');
						return true;
					}
					return false;
				},
			},
		};

		await assert.rejects(
			schWireHandlers['sch.wire.modify']({
				primitiveId: WIRE_ID,
				property: { lineType: 2 },
			}),
			/read-back lineType does not match the request.*Rollback failed: setDocumentSource returned false.*may still contain the unverified wire change/i,
		);
		assert.equal(writeCount, 2, 'one write and one rollback attempt are required');
		assert.notEqual(activeSource, originalSource);
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('runtime rewrite removes surplus children and changes only requested style and NET fields', () => {
	const source = runtimeSource();
	const rewritten = rewriteRuntimeWireSource(
		source,
		WIRE_ID,
		{
			line: [[100, 200], [100, 220]],
			net: '',
			color: '#123456',
			lineWidth: 3,
			lineType: 2,
		},
		[100, 200, 100, 220, 140, 220],
		() => 'fedcba9876543210',
	);
	const records = parsedRecords(rewritten.source);
	const children = records.filter((entry) =>
		entry.header.type === 'LINE' && entry.payload.lineGroup === WIRE_ID);
	assert.equal(children.length, 1);
	assert.equal(children[0].header.id, 'line000000000001');
	assert.equal(children[0].payload.strokeColor, '#123456');
	assert.equal(children[0].payload.strokeWidth, 3);
	assert.equal(children[0].payload.strokeStyle, 2);
	assert.equal(children[0].payload.fillColor, null);
	assert.equal(children[0].payload.customMetadata, 'keep-first');
	assert.deepEqual(readRuntimeWireState(rewritten.source, WIRE_ID), {
		segments: [[100, -200, 100, -220]],
		netValues: [''],
	});
});

test('wire line normalization supports flat paths, point pairs, and SDK polyline groups', () => {
	assert.deepEqual(normalizeWireLine([0, 0, 10, 0, 10, 20]), [
		[0, 0, 10, 0],
		[10, 0, 10, 20],
	]);
	assert.deepEqual(normalizeWireLine([[0, 0], [10, 0], [10, 20]]), [
		[0, 0, 10, 0],
		[10, 0, 10, 20],
	]);
	assert.deepEqual(normalizeWireLine([[0, 0, 10, 0], [10, 0, 10, 20]]), [
		[0, 0, 10, 0],
		[10, 0, 10, 20],
	]);
});
