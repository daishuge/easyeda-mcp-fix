/// <reference types="@jlceda/pro-api-types" />

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { schDocumentHandlers } from '../src/extension/handlers/sch-document';
import { schComponentHandlers } from '../src/extension/handlers/sch-component';
import { forEachSchematicPage } from '../src/extension/handlers/sch-page-walk';
import { invalidateNetlistCache } from '../src/extension/handlers/sch-netlist-utils';
import { switchToDocument } from '../src/extension/document-target';
import { readComponentIdentity, readPinIdentity } from '../src/extension/handlers/sch-primitive-state';

// EasyEDA 3.2.166 exports these Unique IDs in JLCEDA JSON but omits them from
// enumerable component fields. The public SDK getters remain available.
class NativeComponent {
	constructor(public primitiveId: string, private readonly id: string) {}
	getState_UniqueId(): string { return this.id; }
	getState_PrimitiveId(): string { return this.primitiveId; }
}

class NativePin {
	#number: string;
	#name: string;
	constructor(number: string, name: string) { this.#number = number; this.#name = name; }
	getState_PinNumber(): string { return this.#number; }
	getState_PinName(): string { return this.#name; }
}

const u1Pins = ['1', '2', '3', '4', '5', '6', '7', '10', '11', '12', '13'];
const headerPins = u1Pins.map((_, index) => String(index + 1));
const netlist = {
	version: '2.0.0',
	components: {
		gge1: {
			props: { Designator: 'U1', Name: 'STM32F103C8T6' },
			pinInfoMap: Object.fromEntries(u1Pins.map((pin, index) => [pin, { net: `$1N${index + 1}` }])),
		},
		gge2: {
			props: { Designator: 'H1', Name: 'Header' },
			pinInfoMap: Object.fromEntries(headerPins.map((pin) => [pin, { net: `$1N${pin}` }])),
		},
	},
};

async function withRuntime(run: (opens: string[]) => Promise<void>): Promise<void> {
	const g = globalThis as any;
	const before = { eda: g.eda, ESYS_NetlistType: g.ESYS_NetlistType, ESCH_PrimitiveComponentType: g.ESCH_PrimitiveComponentType };
	const opens: string[] = [];
	let active = 'page-a';
	const components = [new NativeComponent('u1', 'gge1'), new NativeComponent('h1', 'gge2')];
	try {
		g.ESYS_NetlistType = { JLCEDA_PRO: 'JLCEDA' };
		g.ESCH_PrimitiveComponentType = { COMPONENT: 'part' };
		g.eda = {
			dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: 'project-a' }) },
			dmt_Schematic: {
				getAllSchematicPagesInfo: async () => [{ uuid: 'page-a' }],
				getCurrentSchematicPageInfo: async () => ({ uuid: active }),
			},
			dmt_EditorControl: { openDocument: async (uuid: string) => { opens.push(uuid); active = uuid; return true; } },
			sch_ManufactureData: { getNetlistFile: async () => ({ text: async () => JSON.stringify(netlist) }) },
			sch_PrimitiveComponent: {
				getAll: async () => components,
				get: async (id: string) => components.find((component) => component.primitiveId === id),
				getAllPinsByPrimitiveId: async (id: string) => (id === 'h1' ? headerPins : u1Pins)
					.map((pin) => new NativePin(pin, id === 'h1' ? pin : `GPIO${pin}`)),
			},
		};
		invalidateNetlistCache();
		await run(opens);
	} finally {
		Object.assign(g, before);
		invalidateNetlistCache();
	}
}

test('single-page reads do not reopen the current page or restore it unnecessarily', async () => {
	await withRuntime(async (opens) => {
		let visits = 0;
		await forEachSchematicPage(async () => { visits++; });
		assert.equal(visits, 1);
		assert.deepEqual(opens, []);
	});
});

test('connectivity reads SDK Unique ID getters and retains all eleven H1 connections', async () => {
	await withRuntime(async (opens) => {
		const result = await schDocumentHandlers['sch.connectivity.get']({ designators: ['H1'], refresh: true, depth: 1 });
		assert.deepEqual(Object.keys(result.components), ['H1']);
		assert.equal(Object.keys(result.components.H1.pins).length, 11);
		for (const pin of headerPins) {
			assert.deepEqual(result.components.H1.pins[pin], { name: pin, net: `$1N${pin}` });
		}
		assert.deepEqual(result.nets, {}, 'unnamed nets stay hidden in the compact nets view');
		assert.deepEqual(opens, []);
	});
});

test('connectivity depth traverses unnamed nets with SDK-backed components', async () => {
	await withRuntime(async () => {
		const result = await schDocumentHandlers['sch.connectivity.get']({ designators: ['H1'], refresh: true, depth: 2 });
		assert.deepEqual(Object.keys(result.components).sort(), ['H1', 'U1']);
		assert.deepEqual(result.components.U1.pins['10'], { name: 'GPIO10', net: '$1N8' });
	});
});

test('component-pin reads enrich SDK-backed pins using the component Unique ID getter', async () => {
	await withRuntime(async (opens) => {
		const result = await schComponentHandlers['sch.component.getAllPins']({ primitiveId: 'h1', refresh: true });
		assert.equal(result.length, 11);
		for (let index = 0; index < result.length; index++) {
			assert.equal(result[index].pinNumber, String(index + 1));
			assert.equal(result[index].pinName, String(index + 1));
			assert.equal(result[index].net, `$1N${index + 1}`);
		}
		assert.deepEqual(opens, []);
	});
});

test('plain-object state remains supported for older runtime responses', () => {
	assert.deepEqual(readComponentIdentity({ primitiveId: 'h1', uniqueId: 'gge2' }), { primitiveId: 'h1', uniqueId: 'gge2' });
	assert.deepEqual(readPinIdentity({ pinNumber: 1, pinName: 'GND' }), { pinNumber: '1', pinName: 'GND' });
});

test('document targeting does not reopen an already-active schematic on repeated reads', async () => {
	await withRuntime(async (opens) => {
		(globalThis as any).eda.dmt_SelectControl = {
			getCurrentDocumentInfo: async () => ({ uuid: 'page-a', tabId: 'page-a', documentType: 1 }),
		};
		assert.equal(await switchToDocument('page-a'), true);
		assert.equal(await switchToDocument('page-a'), true);
		assert.deepEqual(opens, []);
	});
});

test('document targeting switches once and rejects a native open that leaves another page active', async () => {
	await withRuntime(async (opens) => {
		const eda = (globalThis as any).eda;
		let active = 'page-a';
		eda.dmt_SelectControl = { getCurrentDocumentInfo: async () => ({ tabId: active, documentType: 1 }) };
		eda.dmt_EditorControl.openDocument = async (uuid: string) => { opens.push(uuid); active = uuid; return true; };
		await switchToDocument('page-b');
		await switchToDocument('page-b');
		assert.deepEqual(opens, ['page-b']);
		eda.dmt_EditorControl.openDocument = async () => true;
		await assert.rejects(switchToDocument('page-c'), /refusing to run against another document/);
	});
});

test('library tabs with the same item UUID are selected by exact suffixed tab ID', async () => {
	await withRuntime(async () => {
		const eda = (globalThis as any).eda;
		let active = 'symbol@first';
		const opened: string[] = [];
		eda.dmt_SelectControl = { getCurrentDocumentInfo: async () => ({ uuid: 'symbol', tabId: active, documentType: 2 }) };
		eda.dmt_EditorControl.getSplitScreenTree = async () => ({ tabs: [{ tabId: 'symbol@second', data: { doctype: 2 } }] });
		eda.lib_Symbol = {
			openInEditor: async (uuid: string, suffix: string) => { active = `${uuid}@${suffix}`; opened.push(active); return true; },
		};
		await switchToDocument('symbol@second');
		await switchToDocument('symbol@second');
		assert.deepEqual(opened, ['symbol@second']);
	});
});

test('multi-page walks open only different pages and restore the original after a failure', async () => {
	await withRuntime(async (opens) => {
		(globalThis as any).eda.dmt_Schematic.getAllSchematicPagesInfo = async () => [{ uuid: 'page-a' }, { uuid: 'page-b' }];
		const visited: string[] = [];
		await assert.rejects(forEachSchematicPage(async (page) => {
			visited.push(page.uuid!);
			if (page.uuid === 'page-b') throw new Error('pin read failed');
		}), /pin read failed/);
		assert.deepEqual(visited, ['page-a', 'page-b']);
		assert.deepEqual(opens, ['page-b', 'page-a']);
	});
});

test('connectivity completes the netlist read before a page walk can switch editor state', async () => {
	await withRuntime(async () => {
		const eda = (globalThis as any).eda;
		let fetched = false;
		eda.sch_ManufactureData.getNetlistFile = async () => ({ text: async () => { fetched = true; return JSON.stringify(netlist); } });
		eda.dmt_Schematic.getAllSchematicPagesInfo = async () => {
			assert.equal(fetched, true, 'native netlist generation must not overlap document transitions');
			return [{ uuid: 'page-a' }];
		};
		await schDocumentHandlers['sch.connectivity.get']({ designators: ['H1'], refresh: true, depth: 1 });
	});
});

test('all-page component reads also finish native netlist generation before walking pages', async () => {
	await withRuntime(async () => {
		const eda = (globalThis as any).eda;
		let fetched = false;
		eda.sch_ManufactureData.getNetlistFile = async () => ({ text: async () => { fetched = true; return JSON.stringify(netlist); } });
		eda.dmt_Schematic.getAllSchematicPagesInfo = async () => {
			assert.equal(fetched, true);
			return [{ uuid: 'page-a' }];
		};
		const result = await schComponentHandlers['sch.component.getAll']({ allSchematicPages: true, refresh: true });
		assert.equal(result.length, 2);
	});
});
