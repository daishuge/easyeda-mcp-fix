import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import {
	callToolTimeoutMs,
	DEFAULT_DRC_REQUEST_TIMEOUT_MS,
	DEFAULT_EXTENSION_REQUEST_TIMEOUT_MS,
	extensionRequestTimeoutMs,
} from '../src/bridge-daemon/protocol';

function withTimeoutEnvironment(values: Record<string, string | undefined>, run: () => void): void {
	const keys = ['EDA_REQUEST_TIMEOUT_MS', 'EASYEDA_REQUEST_TIMEOUT_MS', 'EDA_DRC_REQUEST_TIMEOUT_MS'];
	const original = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
	try {
		for (const key of keys) delete process.env[key];
		for (const [key, value] of Object.entries(values)) {
			if (value !== undefined) process.env[key] = value;
		}
		run();
	} finally {
		for (const key of keys) {
			const value = original[key];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

test('uses a long timeout only for full PCB DRC', () => {
	withTimeoutEnvironment({}, () => {
		assert.equal(extensionRequestTimeoutMs(), DEFAULT_EXTENSION_REQUEST_TIMEOUT_MS);
		assert.equal(extensionRequestTimeoutMs('pcb.net.getAllNames'), DEFAULT_EXTENSION_REQUEST_TIMEOUT_MS);
		assert.equal(extensionRequestTimeoutMs('pcb.drc.check'), DEFAULT_DRC_REQUEST_TIMEOUT_MS);
		assert.equal(callToolTimeoutMs(), DEFAULT_DRC_REQUEST_TIMEOUT_MS * 3 + 30000);
	});
});

test('honours independent generic and DRC timeout overrides', () => {
	withTimeoutEnvironment(
		{
			EDA_REQUEST_TIMEOUT_MS: '60000',
			EDA_DRC_REQUEST_TIMEOUT_MS: '240000',
		},
		() => {
			assert.equal(extensionRequestTimeoutMs('pcb.net.getAllNames'), 60000);
			assert.equal(extensionRequestTimeoutMs('pcb.drc.check'), 240000);
			assert.equal(callToolTimeoutMs(), 240000 * 3 + 30000);
		},
	);
});
