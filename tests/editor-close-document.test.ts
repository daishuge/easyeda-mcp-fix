/// <reference types="@jlceda/pro-api-types" />
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { z } from 'zod';
import { ToolRegistry } from '../src/bridge-daemon/registry';
import type { ToolContext } from '../src/bridge-daemon/types';
import { editorHandlers } from '../src/extension/handlers/editor';

function context(sendToExtension: ToolContext['sendToExtension']): ToolContext {
	return { sendToExtension, getConnectedInstances: () => [], getConnectedCount: () => 0,
		isConnected: () => false, getPort: () => 16168, getDaemonVersion: () => '0.0.0-test', refreshAllInstanceInfo: async () => {}, requestRestart: () => {} };
}

test('close descriptor survives normal schema roundtrip with required discard acknowledgement', () => {
	const descriptor = new ToolRegistry(context(async () => null)).listDescriptors().find(d => d.name === 'editor_close_document');
	assert.ok(descriptor);
	const schema = z.fromJSONSchema(descriptor.inputSchema as any);
	assert.equal(schema.safeParse({ tabId: 'observed-tab', confirmTabId: 'observed-tab', acknowledgeDiscardUnsaved: true }).success, true);
	for (const params of [
		{ tabId: 'tab', confirmTabId: 'tab' }, { tabId: 'tab', confirmTabId: 'tab', acknowledgeDiscardUnsaved: false },
		{ tabId: 'tab', confirmTabId: 'tab', acknowledgeDiscardUnsaved: 'true' },
		{ tabId: '', confirmTabId: '', acknowledgeDiscardUnsaved: true }, { tabId: 'tab', acknowledgeDiscardUnsaved: true },
	]) assert.equal(schema.safeParse(params).success, false);
	assert.match(descriptor.description, /directly discards unsaved/);
	assert.match(descriptor.description, /No automatic save, close-all/);
});

test('daemon blocks missing/mismatched/blank IDs and absent or false acknowledgement before dispatch', async () => {
	let calls = 0;
	const registry = new ToolRegistry(context(async () => { calls++; return true; }));
	for (const params of [
		{ tabId: 'tab', confirmTabId: 'other', acknowledgeDiscardUnsaved: true },
		{ tabId: 'tab', confirmTabId: 'tab' }, { tabId: 'tab', confirmTabId: 'tab', acknowledgeDiscardUnsaved: false },
		{ tabId: 'tab', confirmTabId: 'tab', acknowledgeDiscardUnsaved: 'true' },
		{ tabId: ' ', confirmTabId: ' ', acknowledgeDiscardUnsaved: true }, { confirmTabId: 'tab', acknowledgeDiscardUnsaved: true },
	]) await assert.rejects(registry.dispatch('editor_close_document', params), /exactly match|nonempty identifiers|must be true/);
	assert.equal(calls, 0);
});

test('close tool forwards exact unnormalized target, confirmation and instance', async () => {
	const calls: unknown[] = [];
	const registry = new ToolRegistry(context(async (method, params) => { calls.push([method, params]); return false; }));
	const params = { tabId: ' exact-tab ', confirmTabId: ' exact-tab ', acknowledgeDiscardUnsaved: true, instance_id: 'abcd1234' };
	const result = await registry.dispatch('editor_close_document', params);
	assert.deepEqual(calls, [['editor.closeDocument', params]]);
	assert.equal((result.content[0] as { text: string }).text, 'false');
});

test('extension repeats all guards and calls public closeDocument with only the exact tab', async () => {
	const original = (globalThis as any).eda;
	const calls: unknown[][] = [];
	try {
		(globalThis as any).eda = { dmt_EditorControl: { closeDocument: async (...args: unknown[]) => { calls.push(args); return true; } } };
		for (const params of [
			{ tabId: 'tab', confirmTabId: 'other', acknowledgeDiscardUnsaved: true },
			{ tabId: 'tab', confirmTabId: 'tab' }, { tabId: 'tab', confirmTabId: 'tab', acknowledgeDiscardUnsaved: false },
			{ tabId: 'tab', confirmTabId: 'tab', acknowledgeDiscardUnsaved: 'true' },
			{ tabId: '\t', confirmTabId: '\t', acknowledgeDiscardUnsaved: true },
		]) await assert.rejects(editorHandlers['editor.closeDocument'](params), /exactly match|nonempty identifiers|must be true/);
		assert.equal(calls.length, 0);
		assert.equal(await editorHandlers['editor.closeDocument']({ tabId: ' exact-tab ', confirmTabId: ' exact-tab ', acknowledgeDiscardUnsaved: true }), true);
		assert.deepEqual(calls, [[' exact-tab ']]);
	} finally { (globalThis as any).eda = original; }
});

test('native close false and errors propagate without save/close-all/retry fallback', async () => {
	const original = (globalThis as any).eda;
	let calls = 0;
	const params = { tabId: 'disposable-tab', confirmTabId: 'disposable-tab', acknowledgeDiscardUnsaved: true };
	try {
		(globalThis as any).eda = { dmt_EditorControl: { closeDocument: async () => { calls++; return false; } } };
		assert.equal(await editorHandlers['editor.closeDocument'](params), false);
		(globalThis as any).eda.dmt_EditorControl.closeDocument = async () => { calls++; throw new Error('Native close failed'); };
		await assert.rejects(editorHandlers['editor.closeDocument'](params), /Native close failed/);
		assert.equal(calls, 2);
	} finally { (globalThis as any).eda = original; }
});
