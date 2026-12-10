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
import { fileManagerHandlers } from '../src/extension/handlers/file-manager';
import { libraryHandlers } from '../src/extension/handlers/library';
import { disconnectFromAllMcpServers } from '../src/extension/ws-client';

function makeContext(overrides: Partial<ToolContext> = {}): ToolContext {
	return {
		sendToExtension: async () => null,
		getConnectedInstances: () => [],
		getConnectedCount: () => 0,
		isConnected: () => false,
		getPort: () => 16168, getDaemonVersion: () => '0.0.0-test',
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

test('library creation tools forward symbol and device definitions', async () => {
	const calls: Array<{ method: string; params: Record<string, any> }> = [];
	const registry = new ToolRegistry(makeContext({
		sendToExtension: async (method, params) => {
			calls.push({ method, params: (params ?? {}) as Record<string, any> });
			return method === 'lib.symbol.create' ? 'symbol-new' : 'device-new';
		},
	}));

	await registry.dispatch('lib_symbol_create', {
		libraryUuid: 'project',
		symbolName: 'RGB_CORRECTED',
	});
	await registry.dispatch('lib_device_create', {
		libraryUuid: 'project',
		deviceName: 'RGB_CORRECTED',
		association: {
			symbol: { uuid: 'symbol-new', libraryUuid: 'project' },
			footprint: { uuid: 'fp-system', libraryUuid: 'system' },
		},
		property: { designator: 'LED?', addIntoBom: true, addIntoPcb: true },
	});

	assert.deepEqual(calls.map((call) => call.method), ['lib.symbol.create', 'lib.device.create']);
	assert.equal(calls[0].params.symbolType, undefined);
	assert.equal(calls[1].params.association.symbol.uuid, 'symbol-new');
});

test('library handlers call the EasyEDA create APIs with stable argument order', async () => {
	const originalEda = (globalThis as any).eda;
	const symbolCalls: any[][] = [];
	const deviceCalls: any[][] = [];
	try {
		(globalThis as any).eda = {
			lib_Symbol: { create: async (...args: any[]) => { symbolCalls.push(args); return 'symbol-new'; } },
			lib_Device: { create: async (...args: any[]) => { deviceCalls.push(args); return 'device-new'; } },
		};
		assert.equal(await libraryHandlers['lib.symbol.create']({
			libraryUuid: 'project',
			symbolName: 'RGB_CORRECTED',
		}), 'symbol-new');
		assert.equal(await libraryHandlers['lib.device.create']({
			libraryUuid: 'project',
			deviceName: 'RGB_CORRECTED',
			association: { symbol: { uuid: 'symbol-new', libraryUuid: 'project' } },
		}), 'device-new');
		assert.deepEqual(symbolCalls[0], ['project', 'RGB_CORRECTED', undefined, 2, undefined]);
		assert.deepEqual(deviceCalls[0], [
			'project',
			'RGB_CORRECTED',
			undefined,
			{ symbol: { uuid: 'symbol-new', libraryUuid: 'project' } },
			undefined,
			undefined,
		]);
	} finally {
		(globalThis as any).eda = originalEda;
	}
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

test('project_delete_board requires an exact repeated board name before dispatch', async () => {
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const registry = new ToolRegistry(makeContext({
		sendToExtension: async (method, params) => {
			calls.push({ method, params: params as Record<string, unknown> });
			return { deleted: true };
		},
	}));

	await assert.rejects(
		() => registry.dispatch('project_delete_board', {
			boardName: 'Board1_1',
			confirmBoardName: 'Board1',
		}),
		/exactly match/i,
	);
	assert.equal(calls.length, 0);

	await registry.dispatch('project_delete_board', {
		boardName: 'Board1_1',
		confirmBoardName: 'Board1_1',
	});
	assert.equal(calls.length, 1);
	assert.equal(calls[0].method, 'project.deleteBoard');
});

test('project.deleteBoard extension handler repeats the confirmation guard', async () => {
	const originalEda = (globalThis as any).eda;
	let deletedName: string | undefined;
	try {
		(globalThis as any).eda = {
			dmt_Board: {
				deleteBoard: async (name: string) => {
					deletedName = name;
					return true;
				},
			},
		};
		await assert.rejects(
			() => fileManagerHandlers['project.deleteBoard']({
				boardName: 'Board1_1',
				confirmBoardName: 'Board1',
			}),
			/exactly match/i,
		);
		assert.equal(deletedName, undefined);
		const result = await fileManagerHandlers['project.deleteBoard']({
			boardName: 'Board1_1',
			confirmBoardName: 'Board1_1',
		});
		assert.equal(deletedName, 'Board1_1');
		assert.deepEqual(result, { deleted: true, boardName: 'Board1_1' });
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('schematic_delete_document requires an exact repeated UUID before dispatch', async () => {
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const registry = new ToolRegistry(makeContext({
		sendToExtension: async (method, params) => {
			calls.push({ method, params: params as Record<string, unknown> });
			return { deleted: true };
		},
	}));

	await assert.rejects(
		() => registry.dispatch('schematic_delete_document', {
			schematicUuid: 'duplicate-schematic',
			confirmSchematicUuid: 'original-schematic',
		}),
		/exactly match/i,
	);
	assert.equal(calls.length, 0);

	await registry.dispatch('schematic_delete_document', {
		schematicUuid: 'duplicate-schematic',
		confirmSchematicUuid: 'duplicate-schematic',
	});
	assert.equal(calls.length, 1);
	assert.equal(calls[0].method, 'schematic.deleteDocument');
});

test('schematic.deleteDocument extension handler repeats the confirmation guard', async () => {
	const originalEda = (globalThis as any).eda;
	let deletedUuid: string | undefined;
	try {
		(globalThis as any).eda = {
			dmt_Schematic: {
				deleteSchematic: async (uuid: string) => {
					deletedUuid = uuid;
					return true;
				},
			},
		};
		await assert.rejects(
			() => fileManagerHandlers['schematic.deleteDocument']({
				schematicUuid: 'duplicate-schematic',
				confirmSchematicUuid: 'original-schematic',
			}),
			/exactly match/i,
		);
		assert.equal(deletedUuid, undefined);
		const result = await fileManagerHandlers['schematic.deleteDocument']({
			schematicUuid: 'duplicate-schematic',
			confirmSchematicUuid: 'duplicate-schematic',
		});
		assert.equal(deletedUuid, 'duplicate-schematic');
		assert.deepEqual(result, { deleted: true, schematicUuid: 'duplicate-schematic' });
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('detached document cleanup validates every destructive confirmation', async () => {
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const registry = new ToolRegistry(makeContext({
		sendToExtension: async (method, params) => {
			calls.push({ method, params: params as Record<string, unknown> });
			return { deleted: true };
		},
	}));

	await assert.rejects(
		() => registry.dispatch('project_delete_detached_schematic', {
			schematicUuid: 'sch-copy',
			confirmSchematicUuid: 'sch-copy',
			pageUuids: ['page-copy'],
			confirmPageUuids: ['page-original'],
		}),
		/exactly match/i,
	);
	await assert.rejects(
		() => registry.dispatch('project_delete_detached_pcb', {
			pcbUuid: 'pcb-copy',
			confirmPcbUuid: 'pcb-original',
		}),
		/exactly match/i,
	);
	assert.equal(calls.length, 0);

	await registry.dispatch('project_delete_detached_schematic', {
		schematicUuid: 'sch-copy',
		confirmSchematicUuid: 'sch-copy',
		pageUuids: ['page-copy'],
		confirmPageUuids: ['page-copy'],
	});
	await registry.dispatch('project_delete_detached_pcb', {
		pcbUuid: 'pcb-copy',
		confirmPcbUuid: 'pcb-copy',
	});
	assert.deepEqual(calls.map((call) => call.method), [
		'project.deleteDetachedSchematic',
		'project.deleteDetachedPcb',
	]);
});

test('detached schematic handler deletes confirmed pages before the schematic', async () => {
	const originalEda = (globalThis as any).eda;
	const calls: string[] = [];
	try {
		(globalThis as any).eda = {
			dmt_Schematic: {
				deleteSchematicPage: async (uuid: string) => {
					calls.push(`page:${uuid}`);
					return true;
				},
				deleteSchematic: async (uuid: string) => {
					calls.push(`schematic:${uuid}`);
					return true;
				},
			},
		};
		const result = await fileManagerHandlers['project.deleteDetachedSchematic']({
			schematicUuid: 'sch-copy',
			confirmSchematicUuid: 'sch-copy',
			pageUuids: ['page-copy'],
			confirmPageUuids: ['page-copy'],
		});
		assert.deepEqual(calls, ['page:page-copy', 'schematic:sch-copy']);
		assert.deepEqual(result, {
			deleted: true,
			schematicUuid: 'sch-copy',
			deletedPageUuids: ['page-copy'],
		});
	} finally {
		(globalThis as any).eda = originalEda;
	}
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

test('new schematic components keep the requested rotation when EasyEDA reads back a different one', async () => {
	const originalEda = (globalThis as any).eda;
	// Simulates EasyEDA Pro 3.2.166: create(rotation 270) stores/reads back 90.
	const stored: Record<string, any> = { primitiveId: 'part-r', uniqueId: '', x: 400, y: 300, rotation: 90, mirror: false };
	const modifies: Array<Record<string, any>> = [];
	try {
		(globalThis as any).eda = {
			sch_PrimitiveComponent: {
				create: async () => ({ ...stored, rotation: 270 }),
				getAll: async () => [{ uniqueId: 'gge1' }],
				get: async () => ({ ...stored }),
				modify: async (_id: string, property: Record<string, any>) => {
					modifies.push(property);
					Object.assign(stored, property);
					return { ...stored };
				},
			},
		};
		const result = await schComponentHandlers['sch.component.create']({ component: {}, x: 400, y: 300, rotation: 270 });
		assert.equal(modifies[0].rotation, 270, 'uniqueId write must carry the requested rotation, not the snapshot');
		assert.equal(result.uniqueId, 'gge2');
		assert.equal(result.rotation, 270);
		assert.equal(result.warning, undefined);
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('new schematic components report a placement that cannot be corrected', async () => {
	const originalEda = (globalThis as any).eda;
	try {
		(globalThis as any).eda = {
			sch_PrimitiveComponent: {
				create: async () => ({ primitiveId: 'part-s', uniqueId: 'gge5', x: 0, y: 0, rotation: 180 }),
				getAll: async () => [],
				get: async () => ({ primitiveId: 'part-s', uniqueId: 'gge5', x: 0, y: 0, rotation: 0 }),
				modify: async (_id: string, property: Record<string, any>) => ({ primitiveId: 'part-s', ...property, rotation: 0 }),
			},
		};
		const result = await schComponentHandlers['sch.component.create']({ component: {}, x: 0, y: 0, rotation: 180 });
		assert.equal(result.rotation, 0);
		assert.match(result.warning, /rotation: requested 180, stored 0/);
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
