/// <reference types="@jlceda/pro-api-types" />

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { z } from 'zod';
import { ToolRegistry } from '../src/bridge-daemon/registry';
import type { ToolContext } from '../src/bridge-daemon/types';
import { libraryHandlers } from '../src/extension/handlers/library';

function context(sendToExtension: ToolContext['sendToExtension']): ToolContext {
	return {
		sendToExtension,
		getConnectedInstances: () => [],
		getConnectedCount: () => 0,
		isConnected: () => false,
		getPort: () => 16168, getDaemonVersion: () => '0.0.0-test',
		refreshAllInstanceInfo: async () => {},
		requestRestart: () => {},
	};
}

test('footprint-create descriptor survives normal JSON Schema rehydration', () => {
	const registry = new ToolRegistry(context(async () => null));
	const descriptor = registry.listDescriptors().find((d) => d.name === 'lib_footprint_create');
	assert.ok(descriptor);
	const schema = z.fromJSONSchema(descriptor.inputSchema as any);
	assert.equal(schema.safeParse({ libraryUuid: 'project-library', footprintName: 'WIRE_CONNECTION_2P' }).success, true);
	assert.equal(schema.safeParse({ libraryUuid: 'project-library', footprintName: 'WIRE_CONNECTION_2P', classification: [], description: 'Two real wire lands', instance_id: '1234abcd' }).success, true);
	for (const invalid of [
		{ footprintName: 'WIRE_CONNECTION_2P' },
		{ libraryUuid: '', footprintName: 'WIRE_CONNECTION_2P' },
		{ libraryUuid: 'project-library', footprintName: '' },
		{ libraryUuid: 'project-library', footprintName: 'WIRE_CONNECTION_2P', classification: [1] },
		{ libraryUuid: 'project-library', footprintName: 'WIRE_CONNECTION_2P', classification: { libraryUuid: 'legacy' } },
	]) {
		assert.equal(schema.safeParse(invalid).success, false);
	}
	assert.match(descriptor.description, /native footprint UUID/i);
	assert.match(descriptor.description, /does not assign a device or create PCB pads/i);
});

test('footprint-create dispatch forwards the explicit library and instance without inventing an ID', async () => {
	const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
	const registry = new ToolRegistry(context(async (method, params) => {
		calls.push({ method, params });
		return 'mock-native-created-footprint';
	}));
	const result = await registry.dispatch('lib_footprint_create', {
		libraryUuid: 'project-library', footprintName: 'WIRE_CONNECTION_2P',
		classification: ['Connections'], description: 'Two real battery wire lands', instance_id: '1234abcd',
	});
	assert.deepEqual(calls, [{ method: 'lib.footprint.create', params: {
		libraryUuid: 'project-library', footprintName: 'WIRE_CONNECTION_2P',
		classification: ['Connections'], description: 'Two real battery wire lands', instance_id: '1234abcd',
	} }]);
	assert.equal(JSON.parse((result.content[0] as { text: string }).text), 'mock-native-created-footprint');
});

test('footprint create handler uses only the installed public four-argument SDK method', async () => {
	const original = (globalThis as any).eda;
	const calls: unknown[][] = [];
	try {
		(globalThis as any).eda = { lib_Footprint: { create: async (...args: unknown[]) => {
			calls.push(args); return 'mock-native-id';
		} } };
		assert.equal(await libraryHandlers['lib.footprint.create']({
			libraryUuid: 'project-library', footprintName: 'WIRE_CONNECTION_2P',
		}), 'mock-native-id');
		assert.equal(await libraryHandlers['lib.footprint.create']({
			libraryUuid: 'team-library', footprintName: 'OTHER_CONNECTION', classification: [], description: 'Description',
		}), 'mock-native-id');
		assert.deepEqual(calls, [
			['project-library', 'WIRE_CONNECTION_2P', undefined, undefined],
			['team-library', 'OTHER_CONNECTION', [], 'Description'],
		]);
	} finally { (globalThis as any).eda = original; }
});

test('no native UUID remains null at the MCP boundary, with no copy or retry fallback', async () => {
	const calls: string[] = [];
	const registry = new ToolRegistry(context(async (method) => { calls.push(method); return undefined; }));
	const result = await registry.dispatch('lib_footprint_create', { libraryUuid: 'read-only', footprintName: 'FAILS' });
	assert.equal((result.content[0] as { text: string }).text, 'null');
	assert.deepEqual(calls, ['lib.footprint.create']);
});

test('native creation rejection propagates once and leaves independent readback tools intact', async () => {
	const original = (globalThis as any).eda;
	let attempts = 0;
	try {
		(globalThis as any).eda = { lib_Footprint: { create: async () => { attempts++; throw new Error('Native permission denied'); } } };
		await assert.rejects(libraryHandlers['lib.footprint.create']({ libraryUuid: 'read-only', footprintName: 'FAILS' }), /Native permission denied/);
		assert.equal(attempts, 1);
	} finally { (globalThis as any).eda = original; }
	const registry = new ToolRegistry(context(async () => null));
	const names = new Set(registry.listDescriptors().map((d) => d.name));
	for (const name of ['lib_get_project_library_uuid', 'lib_footprint_get', 'lib_footprint_open_in_editor', 'lib_footprint_update_document_source', 'document_get_source']) {
		assert.ok(names.has(name), `Missing public readback/source tool: ${name}`);
	}
});
