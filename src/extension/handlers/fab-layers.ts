// Pure layer selection for the default Gerber / ODB++ export. No `eda` access,
// so it can be unit-tested outside EasyEDA.

export interface FabLayerInfo {
	id: number;
	name?: string;
	type: string;
	layerStatus: number;
}

// EPCB_LayerType values worth fabricating. The earlier list used names such as
// TOP_SILK / TOP_SOLDER_MASK that are not EPCB_LayerType values at all (the real
// ones are SIGNAL, PLANE, SILKSCREEN, SOLDER_MASK, PASTE_MASK, ASSEMBLY, OTHER,
// CUSTOM), so only SIGNAL ever matched and silk, mask, paste and PLANE inner
// layers were silently dropped.
const FAB_LAYER_TYPES = new Set([
	'SIGNAL', 'PLANE', 'SILKSCREEN', 'SOLDER_MASK', 'PASTE_MASK',
	// Fork 1.5.x: the document serialisation spells layer types TOP / BOTTOM /
	// TOP_SILK / TOP_SOLDER_MASK / OUTLINE. No measured runtime reports them,
	// but accept them too so a build that does is not silently cut back to
	// copper only (measured 2026-09-05: 4 copper + 3 drill files, nothing else).
	'TOP', 'BOTTOM',
	'TOP_SILK', 'BOT_SILK',
	'TOP_SOLDER_MASK', 'BOT_SOLDER_MASK',
	'TOP_PASTE_MASK', 'BOT_PASTE_MASK',
	'OUTLINE',
]);

// The board outline is typed OTHER (shared with Multi-Layer, Document,
// Mechanical and Ratline), so it is picked out by id, or by name as the fork
// did before 1.7.0.
const BOARD_OUTLINE_LAYER_ID = 11;
const OUTLINE_NAME = /board\s*outline/i;

// EPCB_LayerStatus: 0 NOT_USED, 1 SHOW, 2 HIDDEN. A used layer the user has
// merely hidden in the editor must still be fabricated, so only 0 is skipped.
const LAYER_NOT_USED = 0;

export function selectFabLayers(
	layers: FabLayerInfo[],
	mirrorKey: 'isMirror' | 'mirror',
): Array<Record<string, unknown>> {
	return layers
		.filter((l) => l.layerStatus !== LAYER_NOT_USED && (FAB_LAYER_TYPES.has(l.type) || l.id === BOARD_OUTLINE_LAYER_ID || OUTLINE_NAME.test(l.name ?? '')))
		.map((l) => ({ layerId: l.id, [mirrorKey]: false }));
}
