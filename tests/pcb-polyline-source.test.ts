import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { z } from 'zod';
import { writeTools } from '../src/bridge-daemon/tools/write-tools';
import { toPolygonSource } from '../src/extension/handlers/pcb-params';
import type { ToolContext } from '../src/bridge-daemon/types';

const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
const ctx: ToolContext = {
	async sendToExtension(method, params) { calls.push({ method, params }); return { primitiveId: 'native-polyline' }; },
	getConnectedInstances: () => [], getConnectedCount: () => 0, isConnected: () => false,
	getPort: () => 0, getDaemonVersion: () => '0.0.0-test', refreshAllInstanceInfo: async () => {}, requestRestart: () => {},
};
const tools = writeTools(ctx);
const tool = tools.find(({ name }) => name === 'pcb_create_polyline_track')!;
const schema = z.object(tool.inputShape);
const input = (polygon: unknown) => ({ document: 'actual-pcb-id', instance_id: '1234abcd', net: '', layer: 11,
	lineWidth: 3.937007874, polygon });
const semicircle = [1608.253486, -2598.425197, 'ARC', 180, 1608.253486, -2677.165354];

test('existing point arrays preserve validation, conversion and forwarding', async () => {
	const points = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }];
	const parsed = schema.parse(input(points));
	assert.deepEqual(parsed.polygon, points);
	assert.deepEqual(toPolygonSource(parsed.polygon), [0, 0, 'L', 10, 0, 10, 5]);
	await tool.handler(parsed);
	assert.deepEqual(calls.at(-1), { method: 'pcb.create.polyline', params: parsed });
});

test('exact outline semicircle passes normal schema and reaches existing handler unchanged', async () => {
	const parsed = schema.parse(input(semicircle));
	assert.deepEqual(parsed.polygon, semicircle);
	assert.equal(toPolygonSource(parsed.polygon), parsed.polygon);
	await tool.handler(parsed);
	assert.deepEqual(calls.at(-1), { method: 'pcb.create.polyline', params: parsed });
	const radiusMil = Math.abs((semicircle[1] as number) - (semicircle[5] as number)) / 2;
	assert.ok(Math.abs(radiusMil * 0.0254 - 1) < 1e-8);
});

test('documented implemented native shapes and mixed segment arities are accepted', () => {
	for (const polygon of [
		[0, 0, 'L', 10, 0, 10, 10],
		[0, 0, 'L', 10, 0, 'ARC', 90, 20, 10, 'L', 20, 20],
		[0, 0, 'ARC', -180, 0, -10, 'CARC', 90, 10, -20],
		['R', 0, 0, 10, 20, 0, 2],
		['CIRCLE', 0, 0, 10],
	]) assert.deepEqual(schema.parse(input(polygon)).polygon, polygon);
});

for (const [name, polygon] of [
	['empty', []], ['short point array', [{ x: 0, y: 0 }]], ['missing point ordinate', [{ x: 0 }, { x: 1, y: 2 }]],
	['leading L', ['L', 0, 0, 1, 1]], ['implicit initial coordinates', [0, 0, 1, 1]],
	['unknown command', [0, 0, 'BOGUS', 1, 2]], ['unsupported cubic', [0, 0, 'C', 1, 1, 2, 2, 3, 3]],
	['odd L coordinates', [0, 0, 'L', 1, 2, 3]], ['empty L command', [0, 0, 'L', 'ARC', 90, 1, 2]],
	['missing arc angle/endpoint', [0, 0, 'ARC', 180, 1]],
	['numeric tail after arc without command', [0, 0, 'ARC', 90, 1, 1, 2, 2]],
	['zero arc angle', [0, 0, 'ARC', 0, 1, 1]], ['full-turn arc', [0, 0, 'ARC', 360, 1, 1]],
	['multiple-turn arc', [0, 0, 'CARC', -720, 1, 1]], ['coincident arc endpoints', [0, 0, 'ARC', 180, 0, 0]],
	['no nonzero segment', [0, 0, 'L', 0, 0]], ['string coordinate', [0, 0, 'ARC', 180, '1', 2]],
	['NaN', [0, 0, 'ARC', 180, NaN, 1]], ['infinite coordinate', [0, 0, 'L', Infinity, 2]],
	['rectangle missing parameter', ['R', 0, 0, 1, 2, 0]], ['rectangle negative width', ['R', 0, 0, -1, 2, 0, 0]],
	['rectangle negative round', ['R', 0, 0, 1, 2, 0, -1]], ['circle missing radius', ['CIRCLE', 0, 0]],
	['circle zero radius', ['CIRCLE', 0, 0, 0]], ['circle trailing command', ['CIRCLE', 0, 0, 1, 'L', 2, 2]],
] as Array<[string, unknown]>) {
	test(`reject malformed native polygon: ${name}`, () => assert.equal(schema.safeParse(input(polygon)).success, false));
}

test('MCP JSON schema exposes both variants and real arc token ordering', () => {
	const json = z.toJSONSchema(schema);
	assert.match(JSON.stringify(json), /ARC/);
	assert.match(JSON.stringify(json), /anyOf/);
	assert.match(tool.description, /angleDegrees,endX,endY/);
});

test('unrelated arc/track tool schemas and routing handlers remain unchanged', async () => {
	const arc = tools.find(({ name }) => name === 'pcb_create_arc')!;
	const args = { document: 'actual-pcb-id', net: 'USB_DP', layer: 1, startX: 1, startY: 2,
		endX: 3, endY: 4, arcAngle: 90, lineWidth: 6 };
	const parsed = z.object(arc.inputShape).parse(args);
	await arc.handler(parsed);
	assert.deepEqual(calls.at(-1), { method: 'pcb.create.arc', params: args });
	const line = tools.find(({ name }) => name === 'pcb_create_track')!;
	assert.ok(z.object(line.inputShape).safeParse({ document: 'actual-pcb-id', net: 'GND', layer: 1,
		startX: 0, startY: 0, endX: 1, endY: 1 }).success);
});
