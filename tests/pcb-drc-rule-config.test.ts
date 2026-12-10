import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { z } from 'zod';
import { pcbDrcTools } from '../src/bridge-daemon/tools/pcb-drc-tools';
import type { ToolContext } from '../src/bridge-daemon/types';

test('overwrite_current validates and forwards only the ruleConfiguration object', async () => {
	const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
	const ctx: ToolContext = {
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

	const tool = pcbDrcTools(ctx).find(({ name }) => name === 'pcb_manage_rule_config');
	assert.ok(tool);

	const ruleConfiguration = { Spacing: { unit: 'mm' }, Physics: { Track: {} } };
	const input = z.object(tool.inputShape).parse({
		action: 'overwrite_current',
		document: 'pcb-document-id',
		instance_id: '1234abcd',
		ruleConfiguration,
	});
	const result = await tool.handler(input);

	assert.deepEqual(calls, [{
		method: 'pcb.drc.overwriteCurrentRuleConfig',
		params: {
			document: 'pcb-document-id',
			instance_id: '1234abcd',
			ruleConfiguration,
		},
	}]);
	assert.equal(result.content[0]?.type, 'text');
	assert.equal(result.content[0]?.text, 'true');
	assert.match(tool.description, /pass only its \.config object/);
	assert.match(tool.description, /cannot select or name a configuration/);
});
