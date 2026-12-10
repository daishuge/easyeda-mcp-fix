import { fetchParsedNetlist, fetchPinNames, fetchRawNetlist, invalidateNetlistCache } from './sch-netlist-utils';
import { forEachSchematicPage } from './sch-page-walk';
import { readComponentIdentity } from './sch-primitive-state';
import { checkSchematicDrcWithDetails } from './sch-drc-details';
import { mapWithConcurrency } from './concurrency';

// D4: cap on concurrent getAllPinsByPrimitiveId calls during the
// connectivity pin sweep. Unbounded, a 300-component board fired 300
// simultaneous EDA API calls; the renderer's tolerance for that is exactly
// the kind of thing that degrades unpredictably across builds.
const PIN_FETCH_CONCURRENCY = 12;

export const schDocumentHandlers: Record<string, (params: Record<string, any>) => Promise<any>> = {
	'sch.document.save': async () => {
		return eda.sch_Document.save();
	},

	'sch.document.importChanges': async () => {
		return eda.sch_Document.importChanges();
	},

	// Installed SDKs may return only booleans or category/count arrays even
	// with includeVerboseError=true. Read bounded logs through the public SDK
	// on failure without changing strict/UI arguments or native result counts.
	'sch.drc.check': async (params) => {
		return checkSchematicDrcWithDetails(
			() => eda.sch_Drc.check(params.strict, params.userInterface, true),
			(types) => eda.sys_Log.sort(types as ESYS_LogType[]),
		);
	},

	// Routed through getNetlistFile: the direct eda.sch_Netlist.getNetlist call is
	// deprecated and can hang ~5 minutes before rejecting with nothing (bug 4).
	'sch.netlist.get': async (params) => {
		return fetchRawNetlist(params.type);
	},

	'sch.netlist.set': async (params) => {
		const result = await eda.sch_Netlist.setNetlist(params.type, params.netlist);
		invalidateNetlistCache();
		return result;
	},

	'sch.connectivity.get': async (params) => {
		const depth: number = (params.depth as number) || 2;
		let designatorFilter: Set<string> | undefined = params.designators
			? new Set(params.designators as string[])
			: undefined;
		const netFilter: Set<string> | undefined = params.nets
			? new Set(params.nets as string[])
			: undefined;

		// 1. Finish native netlist generation before any page transitions. Both
		// operations use the active editor and must not run concurrently. The
		// old getAll('part', true) call returned only the active page (EDA Pro ignores the
		// allSchematicPages flag, bug 2), so on multi-page projects, off-page
		// components vanished from connectivity output and BFS could not
		// traverse through them (P1). Pin names are fetched per page while that
		// page is active, because getAllPinsByPrimitiveId is not verified to
		// resolve primitives on non-active pages. This over-fetches pins for
		// designator-filtered queries, but the calls are in-process and the
		// whole-schematic case needed every pin anyway.
		const netlist = await fetchParsedNetlist(params.refresh === true);

		// 2. Build uniqueId → primitiveId and uniqueId → pin-name maps
		const uniqueToPrimitive: Record<string, string> = {};
		const pinNamesMap: Record<string, Record<string, string>> = {}; // uniqueId → pinNumber → pinName
		await forEachSchematicPage(async () => {
			const pageComponents = await eda.sch_PrimitiveComponent.getAll(ESCH_PrimitiveComponentType.COMPONENT, false);
			if (!Array.isArray(pageComponents)) return;
			// Bounded fan-out (D4): same work as the old Promise.all, at most
			// PIN_FETCH_CONCURRENCY pin fetches in flight. Identity is read
			// through readComponentIdentity (state getters, not stale fields).
			await mapWithConcurrency(pageComponents, PIN_FETCH_CONCURRENCY, async (comp: any) => {
				const { uniqueId, primitiveId } = readComponentIdentity(comp);
				if (!uniqueId || !primitiveId) return;
				uniqueToPrimitive[uniqueId] = primitiveId;
				pinNamesMap[uniqueId] = await fetchPinNames(primitiveId);
			});
		});

		// 2b. If depth > 1 and designators specified, expand designator set by BFS through $-prefixed nets
		if (designatorFilter && depth > 1) {
			// Build lookup indices over the full netlist
			// netName → set of designators on that net
			const netToDesignators: Record<string, Set<string>> = {};
			// designator → set of $-prefixed nets the component is on
			const designatorToDollarNets: Record<string, Set<string>> = {};

			for (const [uniqueId, entry] of Object.entries(netlist)) {
				if (!uniqueToPrimitive[uniqueId]) continue;
				for (const [, netName] of Object.entries(entry.pins)) {
					if (!netName) continue;
					if (!netToDesignators[netName]) netToDesignators[netName] = new Set();
					netToDesignators[netName].add(entry.designator);
					if (netName.startsWith('$')) {
						if (!designatorToDollarNets[entry.designator]) designatorToDollarNets[entry.designator] = new Set();
						designatorToDollarNets[entry.designator].add(netName);
					}
				}
			}

			// BFS: expand through $-prefixed nets
			let frontier = new Set(designatorFilter);
			for (let hop = 1; hop < depth; hop++) {
				const nextFrontier = new Set<string>();
				for (const des of frontier) {
					const dollarNets = designatorToDollarNets[des];
					if (!dollarNets) continue;
					for (const net of dollarNets) {
						const neighbors = netToDesignators[net];
						if (!neighbors) continue;
						for (const neighbor of neighbors) {
							if (!designatorFilter.has(neighbor)) {
								nextFrontier.add(neighbor);
								designatorFilter.add(neighbor);
							}
						}
					}
				}
				if (nextFrontier.size === 0) break;
				frontier = nextFrontier;
			}
		}

		// 4. Build nets view: netName → ["designator.pinNumber(pinName)", ...]
		const netsView: Record<string, string[]> = {};
		// 5. Build components view: designator → { part, pins: { pinNumber: { name, net } } }
		const componentsView: Record<string, { part: string; pins: Record<string, { name: string; net: string }> }> = {};

		// Track which designators have pins on filtered nets (for net-based filtering)
		const designatorsOnFilteredNets = new Set<string>();

		for (const [uniqueId, entry] of Object.entries(netlist)) {
			if (!uniqueToPrimitive[uniqueId]) continue;
			if (designatorFilter && !designatorFilter.has(entry.designator)) continue;

			const pinNames = pinNamesMap[uniqueId] || {};
			const compPins: Record<string, { name: string; net: string }> = {};
			let hasMatchingNet = false;

			for (const [pinNumber, netName] of Object.entries(entry.pins)) {
				const pinName = pinNames[pinNumber] || '';

				// Check if this pin's net matches the net filter
				if (netFilter && netName && netFilter.has(netName)) {
					hasMatchingNet = true;
				}

				// Build component pins view (always include all pins for included components)
				compPins[pinNumber] = { name: pinName, net: netName };

				// Build nets view: skip unconnected and auto-generated single-connection nets
				if (!netName || netName.startsWith('$')) continue;

				if (!netsView[netName]) netsView[netName] = [];
				const label = pinName
					? `${entry.designator}.${pinNumber}(${pinName})`
					: `${entry.designator}.${pinNumber}`;
				netsView[netName].push(label);
			}

			if (netFilter && !hasMatchingNet) continue;
			if (netFilter) designatorsOnFilteredNets.add(entry.designator);

			componentsView[entry.designator] = {
				part: entry.part,
				pins: compPins,
			};
		}

		// 6. Apply net filter to nets view
		let filteredNets = netsView;
		if (netFilter) {
			filteredNets = {};
			for (const netName of netFilter) {
				if (netsView[netName]) {
					filteredNets[netName] = netsView[netName];
				}
			}
		}

		// If filtering by designator but not by net, only include nets that touch filtered components
		if (designatorFilter && !netFilter) {
			const relevantNets: Record<string, string[]> = {};
			for (const [netName, connections] of Object.entries(filteredNets)) {
				const relevant = connections.some((conn) => {
					const designator = conn.split('.')[0];
					return designatorFilter.has(designator);
				});
				if (relevant) {
					relevantNets[netName] = connections;
				}
			}
			filteredNets = relevantNets;
		}

		const note = designatorFilter
			? `depth=${depth} used. $-prefixed nets were traced ${depth - 1} hop(s) from the requested designators. To reach further (e.g. through a chain of series resistors), pass a higher depth (max 5).`
			: `depth=${depth} applies only when designators are specified; ignored for whole-schematic queries.`;
		return { note, nets: filteredNets, components: componentsView };
	},
};
