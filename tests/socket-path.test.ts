import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import { socketPath, usesNamedPipe } from '../src/bridge-daemon/protocol';

test('POSIX: a socket file inside the state dir', () => {
	assert.equal(socketPath('/home/ana/.easyeda-mcp', 'linux'), join('/home/ana/.easyeda-mcp', 'bridge.sock'));
	assert.equal(socketPath('/Users/ana/.easyeda-mcp', 'darwin'), join('/Users/ana/.easyeda-mcp', 'bridge.sock'));
	assert.equal(usesNamedPipe('darwin'), false);
	assert.equal(usesNamedPipe('linux'), false);
});

test('Windows: a named pipe, not a file path', () => {
	const p = socketPath('C:\\Users\\Ana\\.easyeda-mcp', 'win32');
	assert.match(p, /^\\\\\.\\pipe\\easyeda-mcp-bridge-[0-9a-f]{16}$/);
	assert.equal(usesNamedPipe('win32'), true);
});

test('Windows: one pipe per state dir, stable across calls and case', () => {
	const a = socketPath('C:\\Users\\Ana\\.easyeda-mcp', 'win32');
	assert.equal(socketPath('C:\\Users\\Ana\\.easyeda-mcp', 'win32'), a);
	assert.equal(socketPath('c:\\users\\ana\\.easyeda-mcp', 'win32'), a);
	assert.notEqual(socketPath('C:\\Users\\Ben\\.easyeda-mcp', 'win32'), a);
	assert.notEqual(socketPath('C:\\Temp\\easyeda-bridge-test-x1', 'win32'), a);
});

// Built from char codes so no tool or editor can mangle the backslashes.
const BS = String.fromCharCode(92);
const pipe = (name: string) => `${BS}${BS}.${BS}pipe${BS}${name}`;

test('Windows: the default state dir keeps the pre-1.7 production pipe name', async () => {
	const { homedir } = await import('node:os');
	const { LEGACY_WINDOWS_PIPE } = await import('../src/bridge-daemon/protocol');
	assert.equal(LEGACY_WINDOWS_PIPE, pipe('easyeda-bridge'));
	assert.equal(socketPath(join(homedir(), '.easyeda-mcp'), 'win32'), LEGACY_WINDOWS_PIPE);
	assert.equal(socketPath(join(homedir(), '.easyeda-mcp').toUpperCase(), 'win32'), LEGACY_WINDOWS_PIPE);
	assert.notEqual(socketPath(join(homedir(), '.easyeda-mcp-test'), 'win32'), LEGACY_WINDOWS_PIPE);
});

test('EDA_BRIDGE_SOCKET_PATH overrides every platform and state dir', () => {
	const prev = process.env.EDA_BRIDGE_SOCKET_PATH;
	process.env.EDA_BRIDGE_SOCKET_PATH = pipe('easyeda-bridge-test-x');
	try {
		assert.equal(socketPath(['C:', 'Users', 'Ana', '.easyeda-mcp'].join(BS), 'win32'), pipe('easyeda-bridge-test-x'));
		assert.equal(socketPath('/home/ana/.easyeda-mcp', 'linux'), pipe('easyeda-bridge-test-x'));
	} finally {
		if (prev === undefined) delete process.env.EDA_BRIDGE_SOCKET_PATH;
		else process.env.EDA_BRIDGE_SOCKET_PATH = prev;
	}
});
