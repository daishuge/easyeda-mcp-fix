import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { z } from 'zod';
import { writeTools } from '../src/bridge-daemon/tools/write-tools';

const calls: Array<{ method: string; params: unknown }> = [];
const tools = writeTools({
	sendToExtension: async (method: string, params: unknown) => {
		calls.push({ method, params });
		return { primitiveId: 'offline-mock-only' };
	},
} as any);
const tool = tools.find((item) => item.name === 'pcb_create_pad')!;
const schema = z.object(tool.inputShape!);
const base = { document: 'offline-pcb-fixture', layer: 'TopLayer', padNumber: 'BAT_P', x: 100, y: -200, net: 'VBAT' };

for (const pad of [
	['RECT', 78.74015748, 137.79527559, 25],
	['RECT', 2, 4, 0], ['RECT', 2, 4, 100],
	['ELLIPSE', 30, 40], ['OVAL', 40, 20], ['NGON', 30, 3], ['NGON', 30, 8],
]) {
	test(`pad schema preserves valid native shape ${JSON.stringify(pad)}`, () => {
		assert.deepEqual(schema.parse({ ...base, pad }).pad, pad);
	});
}

for (const [label, pad] of [
	['missing shape', undefined], ['unknown token', ['RECTANGLE', 20, 30, 0]],
	['flat dimensions', [20, 30]], ['missing rect radius', ['RECT', 20, 30]],
	['extra ellipse value', ['ELLIPSE', 20, 30, 0]],
	['zero width', ['RECT', 0, 30, 0]], ['negative height', ['RECT', 20, -1, 0]],
	['negative corner percentage', ['RECT', 20, 30, -1]], ['corner percentage above100', ['RECT', 20, 30, 100.01]],
	['nonfinite width', ['ELLIPSE', Infinity, 30]], ['NaN height', ['OVAL', 30, NaN]],
	['noninteger sides', ['NGON', 30, 3.5]], ['two sides', ['NGON', 30, 2]],
	['string width', ['RECT', '20', 30, 0]], ['unsupported complex shape', ['POLYGON', [0, 0, 'L', 1, 1]]],
] as Array<[string, unknown]>) {
	test(`pad schema rejects ${label}`, () => {
		const result = schema.safeParse({ ...base, pad });
		assert.equal(result.success, false);
		if (!result.success) assert.ok(result.error.issues.some((issue) => issue.path[0] === 'pad'));
	});
}

for (const hole of [null, ['ROUND', 12], ['SLOT', 12, 30], ['SLOT', 12, 12]]) {
	test(`pad schema preserves documented drill ${JSON.stringify(hole)}`, () => {
		assert.deepEqual(schema.parse({ ...base, layer: hole ? 'Multi' : 'TopLayer', pad: ['OVAL', 50, 40], hole }).hole, hole);
	});
}

for (const hole of [
	['ROUND', 0], ['ROUND', -1], ['ROUND', 10, 20],
	['SLOT', 12, 11], ['SLOT', 12], ['SLOT', 12, Infinity],
	['RECT', 12, 20], {}, 'none',
]) {
	test(`pad schema rejects malformed drill ${JSON.stringify(hole)}`, () => {
		const result = schema.safeParse({ ...base, pad: ['OVAL', 50, 40], hole });
		assert.equal(result.success, false);
		if (!result.success) assert.ok(result.error.issues.some((issue) => issue.path[0] === 'hole'));
	});
}

test('old incomplete call now fails locally instead of reaching the native missing-pad exception', () => {
	assert.equal(schema.safeParse(base).success, false);
	assert.equal(schema.safeParse({ ...base, width: 20, height: 30 }).success, false);
});

test('valid explicit land geometry and null hole reach the unchanged extension method exactly', async () => {
	const params = schema.parse({ ...base, rotation: 180, pad: ['RECT', 78.74, 137.795, 25], hole: null });
	calls.length = 0;
	await tool.handler(params);
	assert.deepEqual(calls, [{ method: 'pcb.create.pad', params }]);
});

test('RECT uses installed corner percentage independently of mil width, not the erroneous SDK radius comment', () => {
	const pad = schema.parse({ ...base, pad: ['RECT', 2 / 0.0254, 3.5 / 0.0254, 25] }).pad as ['RECT', number, number, number];
	assert.equal(pad[0], 'RECT');
	assert.equal(Math.min(pad[1], pad[2]) / 2 * pad[3]! / 100 * 0.0254, 0.25);
	assert.equal(schema.safeParse({ ...base, pad: ['RECT', 1, 1, 100] }).success, true);
});

test('other tool shapes and existing native polygon union remain intact', () => {
	const via = tools.find((item) => item.name === 'pcb_create_via')!;
	assert.equal(z.object(via.inputShape!).safeParse({ document: base.document, net: 'GND', x: 1, y: 2, holeDiameter: 12, diameter: 24 }).success, true);
	const poly = tools.find((item) => item.name === 'pcb_create_polyline_track')!;
	assert.equal(z.object(poly.inputShape!).safeParse({ document: base.document, layer: 11, net: '', polygon: [0, 0, 'ARC', 180, 0, 20] }).success, true);
});
