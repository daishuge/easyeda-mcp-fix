import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileManagerTools } from '../src/bridge-daemon/tools/file-manager-tools';
import type { ToolContext, ToolDef } from '../src/bridge-daemon/types';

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

function importTool(ctx: ToolContext): ToolDef {
	const tool = fileManagerTools(ctx).find((candidate) => candidate.name === 'project_import_file');
	assert.ok(tool, 'project_import_file must be registered');
	return tool;
}

async function withArchive<T>(extension: '.epro' | '.epro2', run: (filePath: string) => Promise<T>): Promise<T> {
	const directory = await mkdtemp(join(tmpdir(), 'easyeda-import-diagnostic-'));
	const filePath = join(directory, `fixture${extension}`);
	await writeFile(filePath, 'fixture archive bytes');
	try {
		return await run(filePath);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

test('project_import_file documents the runtime-gated .epro2 recovery path', () => {
	const tool = importTool(makeContext(async () => null));
	assert.match(tool.description, /\.epro2/i);
	assert.match(tool.description, /existingProjectUuid/i);
});

test('a successful legacy .epro import is attempted unchanged and gets no compatibility warning', async () => {
	await withArchive('.epro', async (filePath) => {
		const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
		const tool = importTool(makeContext(async (method, params) => {
			calls.push({ method, params: params ?? {} });
			return { projectUuid: 'imported-project' };
		}));

		const result = await tool.handler({ filePath });
		const payload = JSON.parse((result.content[0] as { type: 'text'; text: string }).text);

		assert.equal(payload.projectUuid, 'imported-project');
		assert.equal(JSON.stringify(payload).includes('.epro2'), false);
		assert.equal(calls.length, 1);
		assert.equal(calls[0].method, 'fileManager.importProjectByProjectFile');
		assert.equal(calls[0].params.fileName, 'fixture.epro');
	});
});

test('a runtime rejection of legacy .epro adds an actionable .epro2 recovery message', async () => {
	await withArchive('.epro', async (filePath) => {
		const failure = new Error('Failed to import project file');
		let calls = 0;
		const tool = importTool(makeContext(async () => {
			calls++;
			throw failure;
		}));

		await assert.rejects(
			() => tool.handler({ filePath }),
			(error: unknown) => {
				assert.ok(error instanceof Error);
				assert.match(error.message, /Failed to import project file/);
				assert.match(error.message, /\.epro2/i);
				assert.match(error.message, /existingProjectUuid/i);
				assert.equal(error.cause, failure);
				return true;
			},
		);
		assert.equal(calls, 1);
	});
});

test('an .epro2 runtime rejection is rethrown without legacy-format guidance', async () => {
	await withArchive('.epro2', async (filePath) => {
		const failure = new Error('runtime rejected modern archive');
		const tool = importTool(makeContext(async () => {
			throw failure;
		}));

		await assert.rejects(
			() => tool.handler({ filePath }),
			(error: unknown) => {
				assert.equal(error, failure);
				assert.doesNotMatch((error as Error).message, /existingProjectUuid/i);
				return true;
			},
		);
	});
});

test('a local .epro read failure is not misreported as an EasyEDA format rejection', async () => {
	let calls = 0;
	const tool = importTool(makeContext(async () => {
		calls++;
		return null;
	}));
	const missingPath = join(tmpdir(), `missing-easyeda-import-${process.pid}-${Date.now()}.epro`);

	await assert.rejects(
		() => tool.handler({ filePath: missingPath }),
		(error: unknown) => {
			assert.ok(error instanceof Error);
			assert.doesNotMatch(error.message, /\.epro2/i);
			return true;
		},
	);
	assert.equal(calls, 0);
});
