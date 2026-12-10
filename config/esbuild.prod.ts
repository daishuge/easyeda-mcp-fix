import esbuild from 'esbuild';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as pkg from '../package.json';

// Hash exact inputs, including paths, so same-version rebuilds remain distinguishable.
function extensionSourceBuildTag(): string {
	const root = path.resolve(__dirname, '..');
	// auth-mac.ts lives under the daemon but is bundled into the extension (D1).
	const files = ['extension.json', 'config/esbuild.prod.ts', 'src/bridge-daemon/auth-mac.ts'];
	for (const directory of ['src/extension', 'src/lib']) {
		for (const name of fs.readdirSync(path.join(root, directory), { recursive: true })) {
			const relative = `${directory}/${String(name).replace(/\\/g, '/')}`;
			if (relative.endsWith('.ts') && fs.statSync(path.join(root, relative)).isFile()) files.push(relative);
		}
	}
	const hash = createHash('sha256');
	for (const relative of files.sort()) hash.update(relative+'\0').update(fs.readFileSync(path.join(root, relative))).update('\0');
	return 'sha256:'+hash.digest('hex');
}

// Q6: the MCP server advertises its version to clients; inject the real one
// at build time so /mcp listings and logs stop reporting a hardcoded 1.0.0.
const versionDefine = { __EASYEDA_MCP_VERSION__: JSON.stringify(pkg.version) };

// Extension build: IIFE for EDA Pro browser environment
const extensionConfig: esbuild.BuildOptions = {
	entryPoints: { 'index': './src/extension/index' },
	entryNames: '[name]',
	bundle: true,
	minify: false,
	outdir: './dist/',
	platform: 'browser',
	format: 'iife',
	globalName: 'edaEsbuildExportName',
	treeShaking: true,
	ignoreAnnotations: true,
	define: { CAMERON_EXTENSION_BUILD_TAG: JSON.stringify(extensionSourceBuildTag()) },
};

// MCP Server build: CJS for Node.js
const mcpServerConfig: esbuild.BuildOptions = {
	entryPoints: { 'index': './src/mcp-server/index' },
	entryNames: '[name]',
	bundle: true,
	minify: false,
	outdir: './dist/mcp-server/',
	platform: 'node',
	format: 'cjs',
	treeShaking: true,
	external: [],
	define: versionDefine,
};

// Bridge daemon: CJS for Node.js. Shipped as a sibling of dist/mcp-server so
// spawn.ts can resolve it via __dirname/../bridge-daemon/index.js.
const bridgeDaemonConfig: esbuild.BuildOptions = {
	entryPoints: { 'index': './src/bridge-daemon/index' },
	entryNames: '[name]',
	bundle: true,
	minify: false,
	outdir: './dist/bridge-daemon/',
	platform: 'node',
	format: 'cjs',
	treeShaking: true,
	external: [],
	define: versionDefine,
};

(async () => {
	// Build extension
	await esbuild.build(extensionConfig);
	console.log('[esbuild] Extension built');

	// Build MCP server
	await esbuild.build(mcpServerConfig);
	console.log('[esbuild] MCP Server built');

	// Build bridge daemon
	await esbuild.build(bridgeDaemonConfig);
	console.log('[esbuild] Bridge daemon built');
})();
