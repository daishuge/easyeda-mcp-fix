/// <reference types="@jlceda/pro-api-types" />

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { schDocumentHandlers } from '../src/extension/handlers/sch-document';

const START = 1793859000000;
const END = START + 150;
const summary = [{ type: 'fatalError', count: 1 }, { type: 'warn', count: 1 }];

async function run(result: unknown, logs: unknown = [], options: {
	logError?: Error; logHang?: boolean; completedAtMs?: number; checkError?: Error; params?: Record<string, unknown>;
} = {}): Promise<{ result: any; calls: any[] }> {
	const oldEda = (globalThis as any).eda;
	const oldNow = Date.now;
	const calls: any[] = [];
	let current = START;
	Date.now = () => current;
	(globalThis as any).eda = {
		sch_Drc: { check: async (...args: any[]) => {
			calls.push(['check', ...args]);
			if (options.checkError) throw options.checkError;
			current = options.completedAtMs ?? END;
			return result;
		} },
		sys_Log: { sort: async (types: string[]) => {
			calls.push(['sort', types]);
			if (options.logError) throw options.logError;
			if (options.logHang) return new Promise(() => {});
			return logs;
		} },
	};
	try {
		return { result: await schDocumentHandlers['sch.drc.check'](options.params ?? {}), calls };
	} finally {
		(globalThis as any).eda = oldEda;
		Date.now = oldNow;
	}
}

test('failed summary array retains exact counts and reads only public current-check logs', async () => {
	const logs = [{ timestamp: START + 5, type: 'fatalError', message: 'BT1 missing Footprint' },
		{ timestamp: END, type: 'warn', message: 'CHG_QON_N singleton' }];
	const { result, calls } = await run(summary, logs, { params: { strict: true, userInterface: false } });
	assert.equal(result.passed, false);
	assert.strictEqual(result.errors, summary);
	assert.deepEqual(result.details, logs);
	assert.deepEqual(calls, [['check', true, false, true], ['sort', ['fatalError', 'error', 'warn']]]);
	assert.deepEqual(result.detailsWindow, { startedAtMs: START, completedAtMs: END, timestampUnit: 'epoch-milliseconds' });
});

test('boolean failure remains failed and receives details without inventing native errors', async () => {
	const { result } = await run(false, [{ timestamp: START, type: 'error', message: 'Actual native log' }]);
	assert.equal(result.passed, false);
	assert.equal(result.errors, undefined);
	assert.equal(result.details.length, 1);
});

test('successful booleans and empty arrays never read or surface old logs', async () => {
	for (const native of [true, []]) {
		const { result, calls } = await run(native, [{ timestamp: START, type: 'fatalError', message: 'unrelated' }]);
		assert.equal(result.passed, true);
		assert.equal(result.details, undefined);
		assert.equal(calls.length, 1);
	}
});

test('old and future log lines are excluded, with no guessed timestamp unit conversion', async () => {
	const { result } = await run(summary, [
		{ timestamp: START - 1, type: 'fatalError', message: 'old' },
		{ timestamp: END + 1, type: 'warn', message: 'future' },
		{ timestamp: START / 1000, type: 'error', message: 'seconds are not converted' },
		{ timestamp: String(START), type: 'error', message: 'strings are not parsed' },
		{ timestamp: START + 0.5, type: 'error', message: 'fractional timestamps are not guessed' },
		{ timestamp: START, type: 'info', message: 'not an error type' },
		{ timestamp: START + 10, type: 'fatalError', message: 'this check' },
	]);
	assert.deepEqual(result.details, [{ timestamp: START + 10, type: 'fatalError', message: 'this check' }]);
	assert.equal(result.detailsTruncated, false);
});

test('log read failure is explicit and never changes native status or counts', async () => {
	const { result } = await run(summary, [], { logError: new Error('private runtime internals') });
	assert.equal(result.passed, false);
	assert.strictEqual(result.errors, summary);
	assert.equal(result.detailsUnavailable.reason, 'public-log-read-failed');
	assert.deepEqual(result.details, []);
	assert.equal(JSON.stringify(result).includes('private runtime internals'), false);
});

test('absent current messages and malformed log results are explicitly unavailable', async () => {
	for (const logs of [[], [{ timestamp: START - 1, type: 'fatalError', message: 'old' }], { unexpected: true }]) {
		const { result } = await run(summary, logs);
		assert.equal(result.passed, false);
		assert.strictEqual(result.errors, summary);
		assert.deepEqual(result.details, []);
		assert.ok(result.detailsUnavailable);
	}
});

test('diagnostic messages and total output are capped without truncating native summary', async () => {
	const logs = Array.from({ length: 100 }, (_, n) => ({
		timestamp: START + n, type: 'error', message: `${n}:` + 'x'.repeat(5000),
	}));
	const { result } = await run(summary, logs);
	assert.strictEqual(result.errors, summary);
	assert.equal(result.detailsTruncated, true);
	assert.ok(result.details.length <= 40);
	assert.ok(result.details.every((line: any) => line.message.length <= 1200));
	assert.ok(result.details.reduce((sum: number, line: any) => sum + line.message.length, 0) <= 12000);
});

test('unknown native result shapes pass through and native check failures still throw', async () => {
	const native = { unexpected: 'SDK response' };
	assert.strictEqual((await run(native)).result, native);
	await assert.rejects(() => run(false, [], { checkError: new Error('native check failed') }), /native check failed/);
});

test('a hanging public log read has a bounded unavailable result', async () => {
	const { result } = await run(summary, [], { logHang: true });
	assert.equal(result.passed, false);
	assert.strictEqual(result.errors, summary);
	assert.equal(result.detailsUnavailable.reason, 'public-log-read-timeout');
});

test('short diagnostic lines also respect the line count cap', async () => {
	const logs = Array.from({ length: 100 }, (_, n) => ({ timestamp: START + n, type: 'warn', message: String(n) }));
	const { result } = await run(summary, logs);
	assert.equal(result.details.length, 40);
	assert.equal(result.detailsTruncated, true);
});

test('a backwards clock cannot admit an unbounded diagnostic window', async () => {
	const { result, calls } = await run(summary, [], { completedAtMs: START - 1 });
	assert.equal(result.passed, false);
	assert.strictEqual(result.errors, summary);
	assert.equal(result.detailsUnavailable.reason, 'invalid-check-time-window');
	assert.equal(calls.length, 1);
});

test('default strict and userInterface arguments remain undefined at the public SDK boundary', async () => {
	const { calls } = await run([]);
	assert.deepEqual(calls, [['check', undefined, undefined, true]]);
});
