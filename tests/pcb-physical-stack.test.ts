import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { z } from 'zod';
import { pcbLayerTools } from '../src/bridge-daemon/tools/pcb-layer-tools';
import type { ToolContext } from '../src/bridge-daemon/types';

function createContext(calls: Array<{ method: string; params?: Record<string, unknown> }>): ToolContext {
	return {
		async sendToExtension(method, params) {
			calls.push({ method, params });
			return true;
		},
		getConnectedInstances: () => [],
		getConnectedCount: () => 0,
		isConnected: () => false,
		getPort: () => 0, getDaemonVersion: () => '0.0.0-test',
		refreshAllInstanceInfo: async () => {},
		requestRestart: () => {},
	};
}

test('physical stack read actions map to the SDK bridge handlers', async () => {
	const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
	const tool = pcbLayerTools(createContext(calls)).find(({ name }) => name === 'pcb_manage_layers');
	assert.ok(tool);

	for (const [action, method] of [
		['get_physical_current_name', 'pcb.layer.getCurrentPhysicalStackingConfigurationName'],
		['get_physical_current', 'pcb.layer.getCurrentPhysicalStackingConfiguration'],
		['get_physical_all', 'pcb.layer.getAllPhysicalStackingConfigurations'],
	] as const) {
		const input = z.object(tool.inputShape).parse({
			action,
			document: 'pcb-document-id',
			instance_id: '1234abcd',
		});
		await tool.handler(input);
		assert.equal(calls.at(-1)?.method, method);
	}
});

test('physical stack overwrite forwards the complete configuration object', async () => {
	const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
	const tool = pcbLayerTools(createContext(calls)).find(({ name }) => name === 'pcb_manage_layers');
	assert.ok(tool);

	const physicalStackingConfiguration = {
		stackup: [
			{ type: 'copper', thickness: 1.378 },
			{ type: 'dielectric', thickness: 8.283, dielectricConstant: 4.4 },
		],
	};
	const input = z.object(tool.inputShape).parse({
		action: 'overwrite_physical_current',
		document: 'pcb-document-id',
		instance_id: '1234abcd',
		physicalStackingConfiguration,
	});
	await tool.handler(input);

	assert.deepEqual(calls, [{
		method: 'pcb.layer.overwriteCurrentPhysicalStackingConfiguration',
		params: {
			document: 'pcb-document-id',
			instance_id: '1234abcd',
			physicalStackingConfiguration,
		},
	}]);
});
