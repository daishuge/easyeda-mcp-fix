/// <reference types="@jlceda/pro-api-types" />

/**
 * Runtime-boundary regression tests for failures found while editing a live
 * EasyEDA schematic. These bugs crossed process boundaries, so source-level
 * fixes alone were not enough: every boundary must stay observable and emit a
 * valid MCP result.
 */
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { ToolRegistry } from '../src/bridge-daemon/registry';
import type { ToolContext } from '../src/bridge-daemon/types';
import { schComponentHandlers } from '../src/extension/handlers/sch-component';
import { disconnectFromAllMcpServers } from '../src/extension/ws-client';

function makeContext(overrides: Partial<ToolContext> = {}): ToolContext {
	return {
		sendToExtension: async () => null,
		getConnectedInstances: () => [],
		getConnectedCount: () => 0,
		isConnected: () => false,
		getPort: () => 16168,
		refreshAllInstanceInfo: async () => {},
		requestRestart: () => {},
		...overrides,
	};
}

test('tool registry converts an undefined extension result into valid MCP text', async () => {
	const registry = new ToolRegistry(makeContext({
		sendToExtension: async () => undefined,
	}));
	const result = await registry.dispatch('lib_get_device', { deviceUuid: 'missing-device' });
	const block = result.content[0] as { type: string; text?: unknown };
	assert.equal(block.type, 'text');
	assert.equal(typeof block.text, 'string');
	assert.equal(block.text, 'null');
});

test('server_info exposes the installed extension version', async () => {
	const registry = new ToolRegistry(makeContext({
		getConnectedInstances: () => [{
			instanceId: '1234abcd',
			connectedAt: Date.now(),
			extensionVersion: '1.5.1',
		} as any],
		isConnected: () => true,
	}));
	const result = await registry.dispatch('server_info', {});
	const payload = JSON.parse((result.content[0] as { type: 'text'; text: string }).text);
	assert.equal(payload.instances[0].extensionVersion, '1.5.1');
});

test('bridge_restart description says it cannot reload the installed eext', () => {
	const registry = new ToolRegistry(makeContext());
	const descriptor = registry.listDescriptors().find((item) => item.name === 'bridge_restart');
	assert.ok(descriptor);
	assert.match(descriptor.description, /does not reload the installed \.eext/i);
});

test('net flag creation uses the EasyEDA default device when no override is supplied', async () => {
	const originalEda = (globalThis as any).eda;
	let setterCalls = 0;
	try {
		(globalThis as any).eda = {
			sch_PrimitiveComponent: {
				setNetFlagComponentUuid_Ground: async () => {
					setterCalls++;
					throw new Error('stale device');
				},
				createNetFlag: async () => ({ primitiveId: 'gnd-1' }),
			},
		};
		const result = await schComponentHandlers['sch.component.createNetFlag']({
			identification: 'Ground',
			net: 'GND',
			x: 10,
			y: 20,
		});
		assert.equal(setterCalls, 0);
		assert.equal(result.primitiveId, 'gnd-1');
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('a stale explicit net flag override degrades to the EasyEDA default', async () => {
	const originalEda = (globalThis as any).eda;
	let createCalls = 0;
	try {
		(globalThis as any).eda = {
			sch_PrimitiveComponent: {
				setNetFlagComponentUuid_Ground: async () => {
					throw new Error('stale device');
				},
				createNetFlag: async () => {
					createCalls++;
					return { primitiveId: 'gnd-2' };
				},
			},
		};
		const result = await schComponentHandlers['sch.component.createNetFlag']({
			identification: 'Ground',
			net: 'GND',
			x: 10,
			y: 20,
			component: { libraryUuid: 'system', uuid: 'stale-device' },
		});
		assert.equal(createCalls, 1);
		assert.equal(result.primitiveId, 'gnd-2');
		assert.match(result.warning, /placed using EasyEDA's default device/i);
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('a rejected explicit net flag override degrades to the EasyEDA default', async () => {
	const originalEda = (globalThis as any).eda;
	let createCalls = 0;
	try {
		(globalThis as any).eda = {
			sch_PrimitiveComponent: {
				setNetFlagComponentUuid_Ground: async () => false,
				createNetFlag: async () => {
					createCalls++;
					return { primitiveId: 'gnd-false' };
				},
			},
		};
		const result = await schComponentHandlers['sch.component.createNetFlag']({
			identification: 'Ground',
			net: 'GND',
			x: 10,
			y: 20,
			component: { libraryUuid: 'system', uuid: 'rejected-device' },
		});
		assert.equal(createCalls, 1);
		assert.equal(result.primitiveId, 'gnd-false');
		assert.match(result.warning, /placed using EasyEDA's default device/i);
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('new schematic components receive a non-empty unique id', async () => {
	const originalEda = (globalThis as any).eda;
	let modified: Record<string, any> | undefined;
	try {
		(globalThis as any).eda = {
			sch_PrimitiveComponent: {
				create: async () => ({ primitiveId: 'part-1', uniqueId: '' }),
				getAll: async () => [{ uniqueId: 'gge3' }, { uniqueId: 'gge19' }],
				get: async () => ({ primitiveId: 'part-1', uniqueId: '' }),
				modify: async (_id: string, property: Record<string, any>) => {
					modified = property;
					return { primitiveId: 'part-1', ...property };
				},
			},
		};
		const result = await schComponentHandlers['sch.component.create']({
			component: {},
			x: 10,
			y: 20,
		});
		assert.equal(result.uniqueId, 'gge20');
		assert.equal(modified?.uniqueId, 'gge20');
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('sch_modify_component preserves placement when only the designator changes', async () => {
	const calls: Array<{ method: string; params: Record<string, any> }> = [];
	const registry = new ToolRegistry(makeContext({
		sendToExtension: async (method, params) => {
			const request = (params ?? {}) as Record<string, any>;
			calls.push({ method, params: request });
			if (method === 'sch.component.get') {
				return [{
					primitiveId: 'cap-1',
					componentType: 'part',
					x: 1840,
					y: 2640,
					rotation: 270,
					mirror: false,
					addIntoBom: true,
					addIntoPcb: true,
					designator: 'C?',
					name: '22uF',
					uniqueId: 'gge38',
					supplierId: 'C45783',
				}];
			}
			if (method === 'sch.component.modify') return request.property;
			return null;
		},
	}));

	const result = await registry.dispatch('sch_modify_component', {
		document: 'page-1',
		primitiveId: 'cap-1',
		designator: 'C16',
	});
	const payload = JSON.parse((result.content[0] as { type: 'text'; text: string }).text);
	assert.equal(payload.designator, 'C16');
	assert.equal(payload.x, 1840);
	assert.equal(payload.y, 2640);
	assert.equal(payload.rotation, 270);
	assert.equal(payload.mirror, false);
	assert.equal(payload.uniqueId, 'gge38');
	assert.equal(payload.supplierId, 'C45783');
	assert.deepEqual(calls.map((call) => call.method), ['sch.component.get', 'sch.component.modify']);
});

test('sch_modify_component rejects net ports with an actionable recovery path', async () => {
	const registry = new ToolRegistry(makeContext({
		sendToExtension: async (method) => method === 'sch.component.get'
			? [{ primitiveId: 'port-1', componentType: 'netport' }]
			: null,
	}));

	await assert.rejects(
		() => registry.dispatch('sch_modify_component', {
			document: 'page-1',
			primitiveId: 'port-1',
			x: 100,
		}),
		/recreate net ports\/flags/i,
	);
});

test('extension shutdown uses a browser-valid WebSocket close code', () => {
	const originalEda = (globalThis as any).eda;
	let closedWith: any[] | undefined;
	try {
		(globalThis as any).eda = {
			sys_WebSocket: {
				close: (...args: any[]) => { closedWith = args; },
			},
		};
		disconnectFromAllMcpServers('extension-uuid');
		assert.ok(closedWith);
		assert.equal(closedWith[1], 1000);
		assert.equal(typeof closedWith[2], 'string');
		assert.ok(closedWith[2].length > 0);
	} finally {
		(globalThis as any).eda = originalEda;
	}
});
