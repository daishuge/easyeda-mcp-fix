/// <reference types="@jlceda/pro-api-types" />

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { editorHandlers } from '../src/extension/handlers/editor';
import { ToolRegistry } from '../src/bridge-daemon/registry';
import type { ToolContext } from '../src/bridge-daemon/types';

function makeContext(sendToExtension: ToolContext['sendToExtension']): ToolContext {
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

test('extension project-open handler calls the official API and reports the opened project', async () => {
	const originalEda = (globalThis as any).eda;
	const calls: string[] = [];
	try {
		(globalThis as any).eda = {
			dmt_Project: {
				openProject: async (projectUuid: string) => {
					calls.push(projectUuid);
					return true;
				},
			},
		};

		const result = await editorHandlers['editor.project.open']({ projectUuid: 'project-123' });
		assert.deepEqual(calls, ['project-123']);
		assert.deepEqual(result, { success: true, projectUuid: 'project-123' });
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('extension project-open handler turns a false API result into an actionable failure', async () => {
	const originalEda = (globalThis as any).eda;
	try {
		(globalThis as any).eda = {
			dmt_Project: { openProject: async () => false },
		};

		await assert.rejects(
			() => editorHandlers['editor.project.open']({ projectUuid: 'missing-project' }),
			/Failed to open EasyEDA project missing-project/,
		);
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('project_open is registered with a required UUID schema and forwards routing context', async () => {
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const registry = new ToolRegistry(makeContext(async (method, params) => {
		calls.push({ method, params: params ?? {} });
		return { success: true, projectUuid: (params as any)?.projectUuid };
	}));

	const descriptor = registry.listDescriptors().find((candidate) => candidate.name === 'project_open');
	assert.ok(descriptor, 'project_open must be registered');
	assert.deepEqual((descriptor.inputSchema as any).required, ['projectUuid']);

	const response = await registry.dispatch('project_open', {
		projectUuid: 'project-456',
		instance_id: 'instance-a',
	});
	assert.deepEqual(calls, [{
		method: 'editor.project.open',
		params: { projectUuid: 'project-456', instance_id: 'instance-a' },
	}]);
	assert.deepEqual(JSON.parse((response.content[0] as { type: 'text'; text: string }).text), {
		success: true,
		projectUuid: 'project-456',
	});
});

test('editor_open_document can open the project first and preserves the existing no-project path', async () => {
	const originalEda = (globalThis as any).eda;
	const calls: string[] = [];
	try {
		(globalThis as any).eda = {
			dmt_Project: {
				openProject: async (projectUuid: string) => {
					calls.push(`project:${projectUuid}`);
					return true;
				},
			},
			dmt_EditorControl: {
				openDocument: async (documentUuid: string) => {
					calls.push(`document:${documentUuid}`);
					return true;
				},
			},
		};

		assert.equal(await editorHandlers['editor.openDocument']({
			projectUuid: 'project-789',
			documentUuid: 'document-a',
		}), true);
		assert.deepEqual(calls, ['project:project-789', 'document:document-a']);

		calls.length = 0;
		assert.equal(await editorHandlers['editor.openDocument']({ documentUuid: 'document-b' }), true);
		assert.deepEqual(calls, ['document:document-b']);
	} finally {
		(globalThis as any).eda = originalEda;
	}
});

test('editor_open_document schema and bridge forward the optional project UUID', async () => {
	const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
	const registry = new ToolRegistry(makeContext(async (method, params) => {
		calls.push({ method, params: params ?? {} });
		return true;
	}));
	const descriptor = registry.listDescriptors().find((candidate) => candidate.name === 'editor_open_document');
	assert.ok(descriptor);
	assert.deepEqual((descriptor.inputSchema as any).required, ['documentUuid']);
	assert.ok((descriptor.inputSchema as any).properties.projectUuid);

	await registry.dispatch('editor_open_document', {
		documentUuid: 'document-c',
		projectUuid: 'project-789',
		instance_id: 'instance-b',
	});
	assert.deepEqual(calls, [{
		method: 'editor.openDocument',
		params: {
			documentUuid: 'document-c',
			projectUuid: 'project-789',
			instance_id: 'instance-b',
		},
	}]);
});
