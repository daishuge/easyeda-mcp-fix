/// <reference types="@jlceda/pro-api-types" />
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { z } from 'zod';
import { requireDocumentType, getExtensionRuntimeInfo } from '../src/extension/ws-client';
import { documentHandlers } from '../src/extension/handlers/document';
import { ToolRegistry } from '../src/bridge-daemon/registry';
import { writeTools } from '../src/bridge-daemon/tools/write-tools';

const methods = ['pcb.create.pad', 'pcb.get.pad', 'pcb.getAll.pad', 'pcb.modify.pad', 'pcb.delete.pad'];
const context = (sendToExtension: any): any => ({sendToExtension,
	getConnectedInstances: () => [], getConnectedCount: () => 0, isConnected: () => false,
	getPort: () => 16168, getDaemonVersion: () => '0.0.0-test', refreshAllInstanceInfo: async () => {}, requestRestart: () => {}});
const tool = writeTools(context(async () => null)).find(row => row.name === 'pcb_create_pad')!;
const schema = z.object(tool.inputShape!);
const mask = {topSolderMask: 1.9685039370078743, bottomSolderMask: 1.9685039370078743,
	topPasteMask: -3937.008, bottomPasteMask: -3937.008};
const params = {document: 'owned-footprint@project', layer: 1, padNumber: '1', x: -68.89763779527559,
	y: 0, rotation: 0, pad: ['RECT', 78.74015748031496, 98.4251968503937, 0],
	net: '', hole: null, metallization: false, padType: 1, solderMaskAndPasteMaskExpansion: mask};

test('exact five pad methods accept native PCB3 and footprint4; reject schematic/symbol/missing/string types', async () => {
	const before = (globalThis as any).eda;
	try {
		for (const documentType of [3,4,1,2,undefined,'4',23]) {
			(globalThis as any).eda = {dmt_SelectControl: {getCurrentDocumentInfo: async () => ({documentType})}};
			for (const method of methods) {
				if (documentType === 3 || documentType === 4) await requireDocumentType(method);
				else await assert.rejects(requireDocumentType(method), /requires a PCB or footprint document/);
			}
		}
	} finally {(globalThis as any).eda = before;}
});

test('all other registered pcb methods still reject footprint4; schematic gate remains unchanged', async () => {
	const before = (globalThis as any).eda;
	try {
		(globalThis as any).eda = {dmt_SelectControl: {getCurrentDocumentInfo: async () => ({documentType: 4})}};
		const registered = getExtensionRuntimeInfo().supportedMethods as string[];
		const other = registered.filter(method => method.startsWith('pcb.') && !methods.includes(method));
		assert.ok(other.length > 30);
		for (const method of other) await assert.rejects(requireDocumentType(method), /requires a PCB document/);
		await assert.rejects(requireDocumentType('pcb.create.pad.unregistered'), /requires a PCB document/);
		await assert.rejects(requireDocumentType('sch.component.get'), /requires a schematic document/);
		(globalThis as any).eda.dmt_SelectControl.getCurrentDocumentInfo = async () => ({documentType: 1});
		await requireDocumentType('sch.component.get');
	} finally {(globalThis as any).eda = before;}
});

test('document read failure is preserved and non-document methods do not query the active editor', async () => {
	const before = (globalThis as any).eda;
	try {
		(globalThis as any).eda = {dmt_SelectControl: {getCurrentDocumentInfo: async () => {throw new Error('document unavailable');}}};
		await assert.rejects(requireDocumentType('pcb.create.pad'), /document unavailable/);
		await requireDocumentType('extension.runtimeInfo');
	} finally {(globalThis as any).eda = before;}
});

test('registered schema preserves public finite masks, negative shrink, false metallization and all documented pad types', () => {
	assert.deepEqual(schema.parse(params), params);
	for (const padType of [0,1,2]) assert.equal(schema.parse({...params,padType}).padType,padType);
	assert.equal(schema.parse({...params,metallization: true}).metallization,true);
	assert.deepEqual(schema.parse({...params,solderMaskAndPasteMaskExpansion: {topPasteMask: -1}}).solderMaskAndPasteMaskExpansion,{topPasteMask:-1});
});

test('schema rejects malformed masks/types instead of dropping or coercing the requested field', () => {
	for (const bad of [null, 'noPaste', {topPasteMask: null}, {topPasteMask: '-1'},
		{bottomPasteMask: Infinity}, {topSolderMask: NaN}, {noPaste: true}]) {
		assert.equal(schema.safeParse({...params,solderMaskAndPasteMaskExpansion: bad}).success,false);
	}
	for (const padType of [-1,3,0.5,'TEST',null]) assert.equal(schema.safeParse({...params,padType}).success,false);
	for (const metallization of [0,1,'false',null]) assert.equal(schema.safeParse({...params,metallization}).success,false);
});

test('normal registry preserves create arguments and extension calls only the public seventeen-argument SDK signature', async () => {
	const before = (globalThis as any).eda;
	const calls: any[][] = [];
	const forwarded: any[] = [];
	try {
		(globalThis as any).eda = {pcb_PrimitivePad: {create: async (...args: any[]) => {calls.push(args);return {primitiveId:'mock-pad'};}}};
		const registry = new ToolRegistry(context(async (method: string,p: any) => {
			forwarded.push([method,p]);return documentHandlers[method](p);
		}));
		const result = await registry.dispatch('pcb_create_pad', {...params,instance_id:'abcd1234'});
		assert.equal(JSON.parse((result.content[0] as any).text).primitiveId,'mock-pad');
		assert.deepEqual(forwarded,[['pcb.create.pad',{...params,instance_id:'abcd1234'}]]);
		assert.deepEqual(calls,[[1,'1',params.x,0,0,params.pad,'',null,undefined,undefined,undefined,false,1,undefined,mask,undefined,undefined]]);
	} finally {(globalThis as any).eda = before;}
});

test('existing get/getAll/modify/delete pad handlers preserve exact IDs/filters/results and native rejection', async () => {
	const before = (globalThis as any).eda;
	const calls: any[] = [];
	try {
		(globalThis as any).eda = {pcb_PrimitivePad: Object.fromEntries(['get','getAll','modify','delete'].map(name =>
			[name,async (...args: any[]) => {calls.push([name,args]);return false;}]))};
		assert.equal(await documentHandlers['pcb.get.pad']({primitiveIds:['exact-pad']}),false);
		assert.equal(await documentHandlers['pcb.getAll.pad']({layer:1,net:'',primitiveLock:false}),false);
		assert.equal(await documentHandlers['pcb.modify.pad']({primitiveId:'exact-pad',property:{x:12}}),false);
		assert.equal(await documentHandlers['pcb.delete.pad']({ids:['exact-pad']}),false);
		assert.deepEqual(calls,[['get',[['exact-pad']]],['getAll',[1,'',false]],['modify',['exact-pad',{x:12}]],['delete',[['exact-pad']]]]);
		(globalThis as any).eda.pcb_PrimitivePad.create = async () => {throw new Error('native pad rejected');};
		await assert.rejects(documentHandlers['pcb.create.pad'](params),/native pad rejected/);
	} finally {(globalThis as any).eda = before;}
});
