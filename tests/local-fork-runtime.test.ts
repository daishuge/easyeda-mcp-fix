/// <reference types="@jlceda/pro-api-types" />
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { z } from 'zod';
import { ToolRegistry } from '../src/bridge-daemon/registry';
import type { ToolContext } from '../src/bridge-daemon/types';
import { libraryHandlers } from '../src/extension/handlers/library';
import { getExtensionRuntimeInfo, connectToMcpServers } from '../src/extension/ws-client';
import { runtimeInfo } from '../src/extension/runtime-info';
import { notifyExternalPermissionOnce } from '../src/extension/external-permission-notice';
import * as config from '../extension.json';

function context(sendToExtension: ToolContext['sendToExtension']): ToolContext {
	return { sendToExtension, getConnectedInstances: () => [], getConnectedCount: () => 0,
		isConnected: () => false, getPort: () => 16168, getDaemonVersion: () => '0.0.0-test', refreshAllInstanceInfo: async () => {}, requestRestart: () => {} };
}

test('local fork metadata uses a distinct valid UUID and synchronized version', () => {
	assert.match(config.uuid, /^[a-f0-9]{32}$/);
	assert.notEqual(config.uuid, '0d3d35b927d9451ba42c527576079161');
	assert.equal(config.displayName, 'Cameron EasyEDA MCP');
	assert.equal(config.version, '1.7.0');
});

test('runtime info reflects actual extension registry and embedded identity', () => {
	const info = getExtensionRuntimeInfo();
	assert.equal(info.extensionUuid, config.uuid);
	assert.equal(info.extensionVersion, config.version);
	assert.equal(info.displayName, config.displayName);
	assert.equal(info.buildTag, 'unbundled-source');
	const methods = info.supportedMethods as string[];
	assert.deepEqual(methods, [...new Set(methods)].sort());
	for (const method of ['extension.runtimeInfo', 'lib.footprint.create', 'lib.footprint.delete', 'editor.closeDocument', 'sch.drc.check']) assert.ok(methods.includes(method));
	assert.ok(!methods.includes('not.registered'));
});

test('capabilities are computed from live function entries, without a hardcoded list', () => {
	const registry: Record<string, unknown> = { beta: async () => {}, metadata: 'not a handler' };
	assert.deepEqual(runtimeInfo(config, registry).supportedMethods, ['beta']);
	registry.alpha = () => {};
	delete registry.beta;
	assert.deepEqual(runtimeInfo(config, registry).supportedMethods, ['alpha']);
});

test('runtime tool uses normal extension dispatch and cannot substitute daemon metadata', async () => {
	const calls: unknown[] = [];
	const registry = new ToolRegistry(context(async (method, params) => { calls.push([method, params]); return getExtensionRuntimeInfo(); }));
	const result = await registry.dispatch('extension_runtime_info', { instance_id: '1234abcd' });
	assert.deepEqual(calls, [['extension.runtimeInfo', { instance_id: '1234abcd' }]]);
	assert.equal(JSON.parse((result.content[0] as { text: string }).text).extensionUuid, config.uuid);
	const old = new ToolRegistry(context(async () => { throw new Error('Unknown method: extension.runtimeInfo'); }));
	await assert.rejects(old.dispatch('extension_runtime_info', {}), /Unknown method/);
});

test('delete descriptor roundtrips required exact identifiers through normal JSON Schema', () => {
	const descriptor = new ToolRegistry(context(async () => null)).listDescriptors().find(d => d.name === 'lib_footprint_delete');
	assert.ok(descriptor);
	const schema = z.fromJSONSchema(descriptor.inputSchema as any);
	assert.equal(schema.safeParse({ footprintUuid: 'fp', libraryUuid: 'lib', confirmFootprintUuid: 'fp' }).success, true);
	for (const params of [{ footprintUuid: 'fp', libraryUuid: 'lib' }, { footprintUuid: '', libraryUuid: 'lib', confirmFootprintUuid: '' }, { footprintUuid: 'fp', confirmFootprintUuid: 'fp' }]) {
		assert.equal(schema.safeParse(params).success, false);
	}
	assert.match(descriptor.description, /IRREVERSIBLE/);
	assert.match(descriptor.description, /document_get_source/);
});

test('daemon rejects missing, whitespace and mismatched delete targets before any dispatch', async () => {
	let calls = 0;
	const registry = new ToolRegistry(context(async () => { calls++; return true; }));
	for (const params of [
		{ footprintUuid: 'fp', libraryUuid: 'lib', confirmFootprintUuid: 'other' },
		{ footprintUuid: 'fp', libraryUuid: 'lib' },
		{ footprintUuid: ' fp', libraryUuid: 'lib', confirmFootprintUuid: ' fp' },
		{ footprintUuid: 'fp', libraryUuid: ' ', confirmFootprintUuid: 'fp' },
		{ footprintUuid: 'f p', libraryUuid: 'lib', confirmFootprintUuid: 'f p' },
	]) await assert.rejects(registry.dispatch('lib_footprint_delete', params), /exactly match|nonempty identifier/);
	assert.equal(calls, 0);
});

test('confirmed delete forwards the exact library, repeated target and instance', async () => {
	const calls: unknown[] = [];
	const registry = new ToolRegistry(context(async (method, params) => { calls.push([method, params]); return false; }));
	const params = { footprintUuid: 'Exact-FP', libraryUuid: 'Exact-Library', confirmFootprintUuid: 'Exact-FP', instance_id: 'abcd1234' };
	const result = await registry.dispatch('lib_footprint_delete', params);
	assert.deepEqual(calls, [['lib.footprint.delete', params]]);
	assert.equal((result.content[0] as { text: string }).text, 'false');
});

test('extension repeats delete guard and calls only public SDK delete(fp, library)', async () => {
	const original = (globalThis as any).eda;
	const calls: unknown[][] = [];
	try {
		(globalThis as any).eda = { lib_Footprint: { delete: async (...args: unknown[]) => { calls.push(args); return true; } } };
		await assert.rejects(libraryHandlers['lib.footprint.delete']({ footprintUuid: 'fp', libraryUuid: 'lib', confirmFootprintUuid: 'FP' }), /exactly match/);
		await assert.rejects(libraryHandlers['lib.footprint.delete']({ footprintUuid: 'fp', libraryUuid: '', confirmFootprintUuid: 'fp' }), /nonempty identifier/);
		assert.equal(calls.length, 0);
		assert.equal(await libraryHandlers['lib.footprint.delete']({ footprintUuid: 'fp', libraryUuid: 'lib', confirmFootprintUuid: 'fp' }), true);
		assert.deepEqual(calls, [['fp', 'lib']]);
	} finally { (globalThis as any).eda = original; }
});

test('native deletion false/rejection is preserved without fallback or retry', async () => {
	const original = (globalThis as any).eda;
	let calls = 0;
	const params = { footprintUuid: 'fp', libraryUuid: 'lib', confirmFootprintUuid: 'fp' };
	try {
		(globalThis as any).eda = { lib_Footprint: { delete: async () => { calls++; return false; } } };
		assert.equal(await libraryHandlers['lib.footprint.delete'](params), false);
		(globalThis as any).eda.lib_Footprint.delete = async () => { calls++; throw new Error('Native delete denied'); };
		await assert.rejects(libraryHandlers['lib.footprint.delete'](params), /Native delete denied/);
		assert.equal(calls, 2);
	} finally { (globalThis as any).eda = original; }
});

test('known external permission error notifies once; other errors and toast failure do not escape', () => {
	const state = {};
	let notices = 0;
	assert.equal(notifyExternalPermissionOnce(new Error('Network unavailable'), state, () => notices++), false);
	for (let i = 0; i < 3; i++) notifyExternalPermissionOnce(new Error('错误：未启用扩展和独立脚本的外部交互权限！'), state, () => notices++);
	assert.equal(notices, 1);
	assert.doesNotThrow(() => notifyExternalPermissionOnce('未启用扩展和独立脚本的外部交互权限', {}, () => { throw new Error('No toast'); }));
});

test('register permission failure retains reconnect scheduling without toast spam', () => {
	const g = globalThis as any;
	const keys = ['eda', 'setTimeout', 'ESYS_ToastMessageType', '__claude_mcp_connected__', '__claude_mcp_connecting__',
		'__claude_mcp_live_mode__', '__claude_mcp_reconnect_timer__', '__claude_mcp_reconnect_attempt__', `__cameron_permission_notice_${config.uuid}`];
	const before = new Map(keys.map(key => [key, { present: Object.hasOwn(g, key), value: g[key] }]));
	const delays: number[] = [];
	let registrations = 0, notices = 0;
	try {
		g.__claude_mcp_connected__ = false;
		g.__claude_mcp_connecting__ = false;
		g.__claude_mcp_live_mode__ = true;
		delete g.__claude_mcp_reconnect_timer__;
		g.setTimeout = (_fn: unknown, delay: number) => { delays.push(delay); return delays.length; };
		g.ESYS_ToastMessageType = { WARNING: 'warn' };
		g.eda = { sys_WebSocket: { register: () => { registrations++; throw new Error('未启用扩展和独立脚本的外部交互权限'); } },
			sys_Message: { showToastMessage: () => notices++ } };
		connectToMcpServers(config.uuid);
		connectToMcpServers(config.uuid);
		assert.equal(registrations, 2);
		assert.equal(notices, 1);
		assert.ok(delays.includes(2000));
		assert.equal(g.__claude_mcp_connecting__, false);
	} finally {
		for (const [key, saved] of before) { if (saved.present) g[key] = saved.value; else delete g[key]; }
	}
});
