import { fetchParsedNetlist, invalidateNetlistCache, resolveTemplateExpressions } from './sch-netlist-utils';
import type { ParsedNetlist } from './sch-netlist-parse';
import { bridgeLog, describeError } from '../diag';
import { preserveMetadataOnModify, BASE_METADATA_PRESERVE_FIELDS } from './preserve-metadata';
import { forEachSchematicPage } from './sch-page-walk';
import { matchesFilter, type MatchFilter } from './component-match';
import { readComponentIdentity, readPinIdentity } from './sch-primitive-state';

/**
 * Resolve ={...} template expressions in all string fields of a component
 * using resolved property values from the netlist.
 */
function resolveComponentTemplates(comp: any, netlist: ParsedNetlist): void {
	const { uniqueId } = readComponentIdentity(comp);
	if (!uniqueId) return;
	const entry = netlist[uniqueId];
	if (!entry) return;
	for (const key of Object.keys(comp)) {
		if (typeof comp[key] === 'string' && comp[key].includes('={')) {
			comp[key] = resolveTemplateExpressions(comp[key], entry.allProps);
		}
	}
}

/**
 * Apply an explicit device-UUID override for a net flag / net port.
 *
 * History — this is the fix for a total failure of net flag and net port
 * creation. The previous version pushed a hard-coded "known-good" UUID before
 * *every* create, on the theory that EasyEDA's own defaults go stale. Those
 * constants then went stale themselves: setNetFlagComponentUuid_* and
 * setNetPortComponentUuid_* resolve the UUID through getComponentDetail, which
 * 404s and throws "获取器件详情失败". The throw happened *before*
 * createNetFlag/createNetPort ran, so every GND symbol and every net port
 * failed to place — the only way through was to pass an empty uuid so that the
 * override was skipped entirely.
 *
 * Two changes make that unreachable:
 *   1. No default UUID is pushed. With no override, EasyEDA resolves its own
 *      current device for the requested kind, which is correct in the normal
 *      case (verified on v3.2.166: Ground resolves to "Ground-GND", BI to
 *      "Netport-BI").
 *   2. An explicit override is best-effort. A UUID the library cannot resolve
 *      degrades to EasyEDA's default and reports a warning, rather than
 *      aborting a create that would otherwise have succeeded.
 */
async function applyDeviceUuidOverride(
	component: any,
	setter: ((c: any) => Promise<boolean>) | undefined,
): Promise<string | undefined> {
	if (!component?.uuid || !setter) return undefined;
	try {
		const applied = await setter(component);
		if (!applied) {
			return `Device uuid override "${component.uuid}" was rejected by EasyEDA. Placed using EasyEDA's default device for this kind instead.`;
		}
		return undefined;
	} catch (err: any) {
		return `Device uuid override "${component.uuid}" could not be resolved (${err?.message ?? err}). Placed using EasyEDA's default device for this kind instead.`;
	}
}

/** Attach a non-fatal warning to a primitive result without changing its shape. */
function withWarning(result: any, warning: string | undefined): any {
	if (!warning || typeof result !== 'object' || result === null) return result;
	return { ...result, warning };
}

async function createOneNetFlag(params: Record<string, any>) {
	const setterMap: Record<string, (c: any) => Promise<boolean>> = {
		Power: (c) => eda.sch_PrimitiveComponent.setNetFlagComponentUuid_Power(c),
		Ground: (c) => eda.sch_PrimitiveComponent.setNetFlagComponentUuid_Ground(c),
		AnalogGround: (c) => eda.sch_PrimitiveComponent.setNetFlagComponentUuid_AnalogGround(c),
		ProtectGround: (c) => eda.sch_PrimitiveComponent.setNetFlagComponentUuid_ProtectGround(c),
	};
	const warning = await applyDeviceUuidOverride(params.component, setterMap[params.identification]);
	const result = await eda.sch_PrimitiveComponent.createNetFlag(
		params.identification,
		params.net,
		params.x,
		params.y,
		params.rotation,
		params.mirror,
	);
	return withWarning(result, warning);
}

async function createOneNetPort(params: Record<string, any>) {
	const setterMap: Record<string, (c: any) => Promise<boolean>> = {
		IN: (c) => eda.sch_PrimitiveComponent.setNetPortComponentUuid_IN(c),
		OUT: (c) => eda.sch_PrimitiveComponent.setNetPortComponentUuid_OUT(c),
		BI: (c) => eda.sch_PrimitiveComponent.setNetPortComponentUuid_BI(c),
	};
	const warning = await applyDeviceUuidOverride(params.component, setterMap[params.direction]);
	const result = await eda.sch_PrimitiveComponent.createNetPort(
		params.direction,
		params.net,
		params.x,
		params.y,
		params.rotation,
		params.mirror,
	);
	return withWarning(result, warning);
}

const schPrimitiveApi = {
	get: (ids: string[]) => eda.sch_PrimitiveComponent.get(ids),
	modify: (id: string, prop: Record<string, any>) => eda.sch_PrimitiveComponent.modify(id, prop),
};

// The schematic SDK reserializes an entire part from the partial property
// object passed to modify(). Supplier/BOM data was the first observed casualty,
// but live verification later caught a designator-only edit changing rotation
// 270 -> 90 as well. Preserve placement and presentation fields in the .eext
// itself; the daemon carries the same guard so version skew remains safe.
const SCHEMATIC_COMPONENT_PRESERVE_FIELDS = [
	...BASE_METADATA_PRESERVE_FIELDS,
	'x',
	'y',
	'rotation',
	'mirror',
	'addIntoBom',
	'addIntoPcb',
	'designator',
	'name',
] as const;

/**
 * Give a freshly created component a Unique ID if EasyEDA did not.
 *
 * eda.sch_PrimitiveComponent.create() returns a component with uniqueId "".
 * A component with an empty Unique ID is silently ignored by the netlist
 * engine: it never shows up in connectivity queries, never appears in DRC, and
 * never reaches the BOM — while looking completely normal on the canvas. That
 * makes it one of the nastiest ways to lose a part, because every visual check
 * passes.
 *
 * The id space is "ggeN". We take the highest N currently in the document and
 * allocate the next one. The write goes through preserveMetadataOnModify so
 * that setting uniqueId cannot clear supplier/otherProperty fields.
 */
async function ensureUniqueId(created: any, placement: Record<string, any> = {}): Promise<any> {
	if (!created?.primitiveId || created.uniqueId) return created;

	const raw = await eda.sch_PrimitiveComponent.getAll(undefined, false);
	const comps: any[] = Array.isArray(raw) ? raw : [];
	let highest = 0;
	for (const c of comps) {
		const m = /^gge(\d+)$/.exec(String(c?.uniqueId ?? ''));
		if (m) highest = Math.max(highest, Number(m[1]));
	}
	const uniqueId = `gge${highest + 1}`;

	try {
		await preserveMetadataOnModify(
			schPrimitiveApi,
			SCHEMATIC_COMPONENT_PRESERVE_FIELDS,
			created.primitiveId,
			// The caller's requested placement wins over the post-create
			// snapshot: on EasyEDA Pro 3.2.166 a part created at rotation 270
			// reads back as 90 immediately after create(), and re-writing that
			// snapshot would bake the wrong orientation in.
			{ ...placement, uniqueId },
		);
	} catch (err: any) {
		// Never fail the create over this — report it so the caller can set the
		// id explicitly with sch_modify_component rather than shipping a part
		// that is invisible to the netlist.
		return withWarning(created, `Component was created but could not be given a Unique ID (${err?.message ?? err}). It will be ignored by the netlist until one is set via sch_modify_component.`);
	}
	return { ...created, uniqueId };
}

const PLACEMENT_KEYS = ['x', 'y', 'rotation', 'mirror'] as const;

function requestedPlacement(params: Record<string, any>): Record<string, any> {
	const placement: Record<string, any> = {};
	for (const key of PLACEMENT_KEYS) {
		if (params[key] !== undefined && params[key] !== null) placement[key] = params[key];
	}
	return placement;
}

function normaliseAngle(value: unknown): number {
	const n = Number(value);
	return Number.isFinite(n) ? ((n % 360) + 360) % 360 : NaN;
}

function placementMismatches(actual: any, placement: Record<string, any>): string[] {
	const out: string[] = [];
	for (const key of PLACEMENT_KEYS) {
		if (placement[key] === undefined) continue;
		const want = placement[key];
		const got = actual?.[key];
		if (got === undefined) continue;
		const same = key === 'rotation'
			? normaliseAngle(got) === normaliseAngle(want)
			: key === 'mirror' ? Boolean(got) === Boolean(want) : Number(got) === Number(want);
		if (!same) out.push(`${key}: requested ${want}, stored ${got}`);
	}
	return out;
}

/**
 * Read the created part back and make sure the stored placement matches what
 * the caller asked for. create()'s own return value echoes the request, so it
 * cannot be trusted as proof. One corrective metadata-preserving modify is
 * attempted; a remaining mismatch is reported as a warning, never hidden.
 */
async function verifyCreatedPlacement(created: any, placement: Record<string, any>): Promise<any> {
	if (!created?.primitiveId || Object.keys(placement).length === 0) return created;
	const readBack = async () => {
		const raw = await eda.sch_PrimitiveComponent.get([created.primitiveId]);
		return Array.isArray(raw) ? raw[0] : raw;
	};
	try {
		let actual = await readBack();
		if (!actual) return created;
		if (placementMismatches(actual, placement).length > 0) {
			const fix: Record<string, any> = { ...placement };
			if (created.uniqueId) fix.uniqueId = created.uniqueId;
			await preserveMetadataOnModify(schPrimitiveApi, SCHEMATIC_COMPONENT_PRESERVE_FIELDS, created.primitiveId, fix);
			actual = await readBack();
		}
		const remaining = placementMismatches(actual, placement);
		const merged = { ...created };
		for (const key of PLACEMENT_KEYS) if (actual?.[key] !== undefined) merged[key] = actual[key];
		return remaining.length > 0
			? withWarning(merged, `Component placement differs from the request after create (${remaining.join('; ')}). Fix it with sch_modify_component.`)
			: merged;
	} catch (err: any) {
		return withWarning(created, `Component was created but its placement could not be read back (${err?.message ?? err}).`);
	}
}

export const schComponentHandlers: Record<string, (params: Record<string, any>) => Promise<any>> = {
	'sch.component.create': async (params) => {
		const result = await eda.sch_PrimitiveComponent.create(
			params.component,
			params.x,
			params.y,
			params.subPartName,
			params.rotation,
			params.mirror,
			params.addIntoBom,
			params.addIntoPcb,
		);
		const placement = requestedPlacement(params);
		const withId = await ensureUniqueId(result, placement);
		const verified = await verifyCreatedPlacement(withId, placement);
		invalidateNetlistCache();
		return verified;
	},

	'sch.component.createNetFlag': async (params) => {
		if (params.batch) {
			const results = [];
			for (const item of params.batch) {
				results.push(await createOneNetFlag(item));
			}
			invalidateNetlistCache();
			return results;
		}
		const result = await createOneNetFlag(params);
		invalidateNetlistCache();
		return result;
	},

	'sch.component.createNetPort': async (params) => {
		if (params.batch) {
			const results = [];
			for (const item of params.batch) {
				results.push(await createOneNetPort(item));
			}
			invalidateNetlistCache();
			return results;
		}
		const result = await createOneNetPort(params);
		invalidateNetlistCache();
		return result;
	},

	// No backup here: the daemon-layer sch_delete_component tool snapshots the
	// document before dispatching, and it is the only route to this handler.
	'sch.component.delete': async (params) => {
		const result = await eda.sch_PrimitiveComponent.delete(params.ids);
		invalidateNetlistCache();
		return result;
	},

	'sch.component.modify': async (params) => {
		const result = await preserveMetadataOnModify(
			schPrimitiveApi,
			SCHEMATIC_COMPONENT_PRESERVE_FIELDS,
			params.primitiveId,
			params.property,
		);
		invalidateNetlistCache();
		return result;
	},

	// Bulk-swap supplier metadata on components matching a filter. Uses the
	// same bug-1 guard as sch.component.modify so a swap that only touches
	// supplierId doesn't wipe the rest of the BOM row. dryRun previews matches
	// without writing, so callers can verify the selection before committing.
	'sch.component.swapSupplierPart': async (params) => {
		const match: MatchFilter = params.match ?? {};
		const replace: Record<string, any> = {};
		for (const key of ['supplierId', 'manufacturerId', 'manufacturer', 'supplier'] as const) {
			if (params.replace?.[key] !== undefined) replace[key] = params.replace[key];
		}
		if (Object.keys(replace).length === 0) {
			throw new Error('replace must contain at least one of: supplierId, manufacturerId, manufacturer, supplier');
		}
		const dryRun = params.dryRun === true;
		const swapped: any[] = [];

		// Q9: match against RESOLVED values. EasyEDA stores fields like
		// manufacturerId as ={...} template expressions pointing at netlist
		// properties; matching the raw stored value made
		// match: {manufacturerId: "MP1584EN"} silently miss every templated
		// component (dryRun reported 0 rather than an error). Fetch the parsed
		// netlist once (cached 60s) and resolve on a COPY per component. If
		// the netlist is unavailable, fall back to raw-value matching rather
		// than failing the whole swap.
		let netlist: ParsedNetlist = {};
		try {
			netlist = await fetchParsedNetlist(params.refresh === true);
		} catch (err) {
			bridgeLog(`swapSupplierPart: netlist unavailable, matching against raw stored values: ${describeError(err)}`);
		}

		const captureBefore = (c: any) => ({
			supplierId: c?.supplierId ?? null,
			manufacturerId: c?.manufacturerId ?? null,
			manufacturer: c?.manufacturer ?? null,
			supplier: c?.supplier ?? null,
		});

		/**
		 * Guard against a "half swap".
		 *
		 * This tool deliberately preserves otherProperty (Value, LCSC Part Name,
		 * Description) and the symbol. That is exactly right when rotating to an
		 * equivalent part — same 10kΩ, different brand. It is exactly wrong when
		 * the replacement has different parameters: the supplier fields then point
		 * at the new part while the displayed value, the BOM value and the symbol
		 * name still describe the old one. The schematic reads 22Ω, the BOM orders
		 * 0Ω, and no netlist or DRC check can see the difference — it only shows up
		 * if a human happens to look at the value text.
		 *
		 * So we look the replacement part up and refuse the whole operation if its
		 * Value differs from any matched component's. Changing a part's parameters
		 * is a delete + sch_create_component job, not a metadata swap.
		 */
		let replacementValue: string | undefined;
		if (replace.supplierId && params.allowParameterChange !== true) {
			try {
				const devs: any = await eda.lib_Device.getByLcscIds([replace.supplierId], undefined);
				const dev = Array.isArray(devs) ? devs[0] : devs;
				const v = dev?.otherProperty?.Value;
				if (typeof v === 'string' && v.length > 0) replacementValue = v;
			} catch {
				// Library unreachable — fall through unguarded rather than block a
				// legitimate swap. The tool description still carries the warning.
			}
		}

		// Pass 1: collect every match without modifying anything, so the guard can
		// veto the operation as a whole. Modifying as we go would leave a partial
		// swap behind when the veto fires on a later page.
		const parameterChanges: string[] = [];
		const collectPage = async (pageInfo: { uuid?: string; name?: string }) => {
			const raw = await eda.sch_PrimitiveComponent.getAll(undefined, false);
			const comps: any[] = Array.isArray(raw) ? raw : [];
			for (const c of comps) {
				// Resolve templates on a shallow COPY only. The write below must
				// carry the RAW stored values (preserveMetadataOnModify snapshots
				// them), or a swap would bake resolved literals into components
				// that intentionally template their fields.
				const view = { ...c };
				resolveComponentTemplates(view, netlist);
				if (!matchesFilter(view, match)) continue;
				const before = captureBefore(c);
				swapped.push({
					primitiveId: c.primitiveId,
					designator: c.designator,
					// Multi-schematic projects (e.g. Splitflap Board1/2/3 in one project)
					// have per-schematic "P1"/"P2" names that collide across boards;
					// pageUuid is the disambiguator.
					page: pageInfo.name ?? null,
					pageUuid: pageInfo.uuid ?? null,
					before,
					after: { ...before, ...replace },
				});
				const currentValue = c?.otherProperty?.Value;
				if (replacementValue !== undefined && typeof currentValue === 'string' && currentValue !== replacementValue) {
					parameterChanges.push(`${c.designator ?? c.primitiveId}: ${currentValue} → ${replacementValue}`);
				}
			}
		};

		const walk = async (visit: (p: { uuid?: string; name?: string }) => Promise<void>) => {
			if (params.allSchematicPages) {
				await forEachSchematicPage(visit);
			} else {
				const current: any = await eda.dmt_Schematic.getCurrentSchematicPageInfo();
				await visit({ uuid: current?.uuid, name: current?.name });
			}
		};

		await walk(collectPage);

		if (parameterChanges.length > 0) {
			throw new Error(
				`Refusing to swap: the replacement part has a different Value, so this would leave a half-swapped component ` +
					`(supplier fields updated, but Value / LCSC Part Name / Description / symbol still describing the old part). ` +
					`Affected: ${parameterChanges.join(', ')}. ` +
					`To genuinely change a part's parameters, delete the component and place the new one with sch_create_component ` +
					`(restore its designator and uniqueId afterwards). ` +
					`If you really do want supplier metadata rewritten while keeping the existing value text, pass allowParameterChange: true.`,
			);
		}

		// Pass 2: apply.
		if (!dryRun && swapped.length > 0) {
			const byId = new Map(swapped.map((e) => [e.primitiveId, e]));
			await walk(async () => {
				const raw = await eda.sch_PrimitiveComponent.getAll(undefined, false);
				const comps: any[] = Array.isArray(raw) ? raw : [];
				for (const c of comps) {
					if (!byId.has(c.primitiveId)) continue;
					await preserveMetadataOnModify(
						schPrimitiveApi,
						SCHEMATIC_COMPONENT_PRESERVE_FIELDS,
						c.primitiveId,
						replace,
					);
				}
			});
			invalidateNetlistCache();
		}

		return { dryRun, swappedCount: swapped.length, swapped };
	},

	'sch.component.get': async (params) => {
		if (params.skipNetlist) {
			return eda.sch_PrimitiveComponent.get(params.primitiveIds);
		}
		const [components, netlist] = await Promise.all([
			eda.sch_PrimitiveComponent.get(params.primitiveIds),
			fetchParsedNetlist(params.refresh === true),
		]);
		const arr = Array.isArray(components) ? components : components ? [components] : [];
		for (const comp of arr) {
			resolveComponentTemplates(comp, netlist);
		}
		return components;
	},

	'sch.component.getAll': async (params) => {
		// Finish native netlist generation before a multi-page walk can change
		// the active editor. skipNetlist bypasses it: on large projects the
		// whole-project netlist call can exceed the RPC timeout, so callers who only need
		// component geometry/metadata (e.g. a multi-page component count) can opt
		// out and accept unresolved ={...} templates and pin-net names.
		const netlist: ParsedNetlist | null = params.skipNetlist
			? null
			: await fetchParsedNetlist(params.refresh === true);

		let components: any[];
		if (params.allSchematicPages) {
			// EDA Pro ignores the flag on the native getAll(type, allSchematicPages)
			// call — it only ever returns the active page — so walk the pages via
			// the shared helper and union the results.
			const all: any[] = [];
			await forEachSchematicPage(async () => {
				const pageComponents = await eda.sch_PrimitiveComponent.getAll(params.componentType, false);
				if (Array.isArray(pageComponents)) {
					all.push(...pageComponents);
				}
			});
			components = all;
		} else {
			components = (await eda.sch_PrimitiveComponent.getAll(params.componentType, false)) as any[];
		}

		if (netlist) {
			if (Array.isArray(components)) {
				for (const comp of components) {
					resolveComponentTemplates(comp, netlist);
				}
			}
		}
		return components;
	},

	'sch.component.getAllPins': async (params) => {
		const pins = await eda.sch_PrimitiveComponent.getAllPinsByPrimitiveId(params.primitiveId);
		if (!Array.isArray(pins) || pins.length === 0) return pins;

		// Look up the component's uniqueId, then find its nets in the netlist
		const rawComp: any = await eda.sch_PrimitiveComponent.get(params.primitiveId);
		const comp = Array.isArray(rawComp) ? rawComp[0] : rawComp;
		const { uniqueId } = readComponentIdentity(comp);
		if (!uniqueId) return pins;

		const netlist = await fetchParsedNetlist(params.refresh === true);
		const netEntry = netlist[uniqueId];
		if (!netEntry) return pins;

		return pins.map((pin: any) => {
			const { pinNumber, pinName } = readPinIdentity(pin);
			return { ...pin, pinNumber, pinName, net: pinNumber == null ? '' : netEntry.pins[pinNumber] ?? '' };
		});
	},
};
