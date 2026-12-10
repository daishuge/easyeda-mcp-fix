import { z } from 'zod';
import type { ToolDef, ToolContext } from '../types';
import { withDocumentParam, PCB_COORD_NOTE } from './query-params';
import { backupDocument, formatBackupSummary } from '../backup';
import * as ANN from './annotations';

const layerParam = (description: string) => z.union([z.string(), z.number()]).describe(description);

// The installed native backend uses RECT slot4 as corner percentage (0..100),
// despite the SDK type comment calling it a radius. Radius = min(w,h)/2 * p/100.
// Complex/special pads are deliberately outside this tool.
const padDimension = z.number().positive();
const nativePadShape = z.union([
	z.tuple([z.literal('ELLIPSE'), padDimension, padDimension]),
	z.tuple([z.literal('OVAL'), padDimension, padDimension]),
	z.tuple([z.literal('RECT'), padDimension, padDimension, z.number().min(0).max(100)]),
	z.tuple([z.literal('NGON'), padDimension, z.number().int().min(3)]),
]);
const nativePadHole = z.union([
	z.tuple([z.literal('ROUND'), padDimension]),
	z.tuple([z.literal('SLOT'), padDimension, padDimension])
		.refine(([, diameter, length]) => length >= diameter,
			'Slot length must be at least its diameter.'),
]);

// The installed PCB polygon decoder handles these native commands. A raw `C`
// cubic token is deliberately excluded: unlike the SDK type documentation, the
// installed polyline decoder has no advancing branch for a mid-path C token.
const nativePolylineSource = z.array(z.union([
	z.number(), z.enum(['L', 'ARC', 'CARC', 'R', 'CIRCLE']),
])).min(4).superRefine((source, ctx) => {
	const fail = (message: string, index = 0) => {
		ctx.addIssue({ code: 'custom', message, path: [index] });
	};
	if (source[0] === 'R' || source[0] === 'CIRCLE') {
		const rectangle = source[0] === 'R';
		if (source.length !== (rectangle ? 7 : 4) || source.slice(1).some((value) => typeof value !== 'number')) {
			fail(rectangle ? 'Rectangle source must be [R, x, y, width, height, rotation, round].'
				: 'Circle source must be [CIRCLE, x, y, radius].');
		} else if (rectangle) {
			if ((source[3] as number) <= 0 || (source[4] as number) <= 0 || (source[6] as number) < 0) {
				fail('Rectangle width/height must be positive and round must be non-negative.');
			}
		} else if ((source[3] as number) <= 0) {
			fail('Circle radius must be positive.');
		}
		return;
	}
	if (typeof source[0] !== 'number' || typeof source[1] !== 'number') {
		fail('Path source must start with x, y, followed by L, ARC or CARC.');
		return;
	}
	let x = source[0], y = source[1], cursor = 2, hasLength = false;
	while (cursor < source.length) {
		const commandIndex = cursor, command = source[cursor++];
		if (command !== 'L' && command !== 'ARC' && command !== 'CARC') {
			fail('A path segment must begin with L, ARC or CARC.', commandIndex);
			return;
		}
		const firstArgument = cursor;
		while (cursor < source.length && typeof source[cursor] === 'number') cursor++;
		const args = source.slice(firstArgument, cursor) as number[];
		if (command === 'L') {
			if (args.length < 2 || args.length % 2 !== 0) {
				fail('L requires one or more complete x, y coordinate pairs.', commandIndex);
				return;
			}
			for (let index = 0; index < args.length; index += 2) {
				hasLength ||= x !== args[index] || y !== args[index + 1];
				x = args[index]; y = args[index + 1];
			}
		} else {
			if (args.length !== 3) {
				fail('ARC/CARC requires exactly angleDegrees, endX, endY; use a new command for the next segment.', commandIndex);
				return;
			}
			const [angle, endX, endY] = args;
			if (angle === 0 || Math.abs(angle) >= 360 || (x === endX && y === endY)) {
				fail('ARC/CARC needs distinct endpoints and a non-zero angle with absolute value below 360 degrees.', commandIndex);
				return;
			}
			hasLength = true; x = endX; y = endY;
		}
	}
	if (!hasLength) fail('Path source must contain a non-zero length segment.');
});

// D9: closed shapes (pour, fill, region) accept the same ergonomic point
// array as pcb_create_polyline_track, auto-closed and converted to L-mode on
// the extension side (toClosedPolygonSource), OR the raw L-mode source array.
const closedPolygonParam = z
	.union([
		z.array(z.object({ x: z.number(), y: z.number() })).min(3),
		z.array(z.union([z.string(), z.number()])),
	])
	.describe(
		'Either an ergonomic point array [{x, y}, ...] (minimum 3 points; the ring is closed automatically and converted to L-mode), or a raw EasyEDA L-mode source array [x1, y1, "L", x2, y2, ..., x1, y1] — coordinates of the first point, then the "L" token, then the remaining points (closed: last point repeats the first)',
	);

const LAYER_DESC =
	'Layer name (e.g. "TopLayer", "BottomLayer", "Inner1".."Inner30", "Multi") or numeric EPCB_LayerId (1=Top, 2=Bottom, 12=Multi). Names are converted to the numeric id EasyEDA requires.';

const DELETE_HANDLER_MAP: Record<string, string> = {
	component: 'pcb.delete.component',
	track: 'pcb.delete.line',
	polyline: 'pcb.delete.polyline',
	via: 'pcb.delete.via',
	pad: 'pcb.delete.pad',
	pour: 'pcb.delete.pour',
	fill: 'pcb.delete.fill',
	arc: 'pcb.delete.arc',
	region: 'pcb.delete.region',
};

const MODIFY_HANDLER_MAP: Record<string, string> = {
	via: 'pcb.modify.via',
	polyline: 'pcb.modify.polyline',
	arc: 'pcb.modify.arc',
	pad: 'pcb.modify.pad',
	pour: 'pcb.modify.pour',
	fill: 'pcb.modify.fill',
	region: 'pcb.modify.region',
};

export function writeTools(ctx: ToolContext): ToolDef[] {
	return [
		// === Create Tools (keep separate — different param schemas) ===

		{
			name: 'pcb_create_track',
			annotations: ANN.WRITE_CREATE,
			description: `Create a single track segment (line) between two points on a specified layer and net. ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				net: z.string().describe('Net name for the track'),
				layer: layerParam(LAYER_DESC),
				startX: z.number().describe('Start X coordinate'),
				startY: z.number().describe('Start Y coordinate'),
				endX: z.number().describe('End X coordinate'),
				endY: z.number().describe('End Y coordinate'),
				lineWidth: z.number().optional().describe('Track width (default uses design rules)'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.create.line', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_create_polyline_track',
			annotations: ANN.WRITE_CREATE,
			description: `Create a polyline from point objects or a native polygon source. Native paths use [startX,startY,"L",endX,endY,...] or [startX,startY,"ARC",angleDegrees,endX,endY]; L/ARC/CARC may be mixed. R and CIRCLE shapes are also supported. Cubic C is not supported by the installed polyline decoder. On non-copper layers, use an ARC inside this registered polyline for persistent graphical/board-outline arcs. ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				net: z.string().describe('Net name for the track'),
				layer: layerParam(LAYER_DESC),
				polygon: z.union([
					z.array(z.object({ x: z.number(), y: z.number() })).min(2),
					nativePolylineSource,
				]).describe('Point objects [{x,y},...] OR native source [x,y,"ARC",angleDegrees,endX,endY] / [x,y,"L",x2,y2,...]. Native commands: L, ARC, CARC, R, CIRCLE. Coordinates/lengths in mil; arc angles in degrees.'),
				lineWidth: z.number().optional().describe('Track width'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.create.polyline', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_create_via',
			annotations: ANN.WRITE_CREATE,
			description:
				'Create a via at the specified position. Warning (upstream EDA bug, pro-api-sdk issue #32): if an internal plane (PLANE layer) has already been generated, a via on a different net created afterwards does NOT get its anti-pad cut. Rebuilding pours does not fix it; DRC reports "Plane Zone to Via". Regenerate the internal plane after placing vias. This is a fabrication risk, so do not ship until that DRC error is clear. ' + PCB_COORD_NOTE,
			inputShape: withDocumentParam({
				net: z.string().describe('Net name'),
				x: z.number().describe('X coordinate'),
				y: z.number().describe('Y coordinate'),
				holeDiameter: z.number().describe('Hole diameter'),
				diameter: z.number().describe('Via pad diameter'),
				viaType: z
					.union([z.string(), z.number()])
					.optional()
					.describe('Via type: "through" (0, default), "blind" (1, blind/buried) or "suture" (2, stitching), or the number. Names are converted to the numeric value EasyEDA requires.'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.create.via', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_create_arc',
			annotations: ANN.WRITE_CREATE,
			description: `Create an arc track segment on the PCB. ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				net: z.string().describe('Net name'),
				layer: layerParam(LAYER_DESC),
				startX: z.number().describe('Start X coordinate'),
				startY: z.number().describe('Start Y coordinate'),
				endX: z.number().describe('End X coordinate'),
				endY: z.number().describe('End Y coordinate'),
				arcAngle: z.number().describe('Arc angle in degrees'),
				lineWidth: z.number().optional().describe('Track width'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.create.arc', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_create_pad',
			annotations: ANN.WRITE_CREATE,
			description: `Create a standalone pad in a PCB or footprint editor using the public pad SDK. An explicit pad shape is required. Save and reopen the actual asset to verify persistence; a tool response alone is not proof. ${PCB_COORD_NOTE}
Shapes: [ELLIPSE|OVAL, width, height], [RECT, width, height, cornerPercent0to100] or [NGON, diameter, sides]; polygon and special pads are deliberately not offered here. Holes: [ROUND, diameter] or [SLOT, diameter, totalLength]; null or omitted for an SMD pad. Sizes in mil.
Examples:
- SMD pad: layer 1, padNumber "1", pad ['ELLIPSE', 60, 60], hole null.
- Through-hole pad: layer 12 (Multi), padNumber "1", pad ['ELLIPSE', 80, 80], hole ['ROUND', 35], metallization true.`,
			inputShape: withDocumentParam({
				layer: layerParam(LAYER_DESC),
				padNumber: z.string().describe('Pad number/name'),
				x: z.number().describe('X coordinate'),
				y: z.number().describe('Y coordinate'),
				rotation: z.number().optional().describe('Rotation angle in degrees'),
				pad: nativePadShape.describe('Native shape: [ELLIPSE|OVAL, widthMil, heightMil], [RECT, widthMil, heightMil, cornerPercent0to100] (physical radius=min(width,height)/2*percent/100), or [NGON, diameterMil, integerSides>=3]. RECT slot4 is a percentage in the installed backend, not a mil radius.'),
				net: z.string().optional().describe('Net name'),
				hole: nativePadHole.nullable().optional().describe('Native drill in mil: null for no hole (default), [ROUND, diameter], or [SLOT, diameter, totalLength]. A Multi-layer pad requires a hole.'),
				holeOffsetX: z.number().optional().describe('Hole X offset from the pad centre (mil)'),
				holeOffsetY: z.number().optional().describe('Hole Y offset from the pad centre (mil)'),
				holeRotation: z.number().optional().describe('Hole rotation in degrees'),
				metallization: z.boolean().optional().describe('Public SDK hole-wall metallization flag; forwarded exactly, including false. Inspect the actual native pad after creation.'),
				padType: z.union([z.literal(0), z.literal(1), z.literal(2)]).optional().describe('Public SDK pad type: 0 NORMAL, 1 TEST, 2 MARK_POINT.'),
				solderMaskAndPasteMaskExpansion: z.object({
					topSolderMask: z.number().finite().optional(),
					bottomSolderMask: z.number().finite().optional(),
					topPasteMask: z.number().finite().optional(),
					bottomPasteMask: z.number().finite().optional(),
				}).strict().optional().describe('Public SDK solder/paste mask expansions in mil. Omitted values follow native rules. Negative numeric paste shrink is forwarded exactly; verify the reopened asset and fabrication apertures.'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.create.pad', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_create_pour',
			annotations: ANN.WRITE_CREATE,
			description:
				'Create a copper pour region on the PCB. Two upstream EDA bugs to note: (1) pours reflow using the design-rule snapshot taken when the document was opened, so rules written via the API do not affect reflow until the PCB document is closed and reopened (pro-api-sdk issue #34); reopen before rebuilding pours after rule changes. (2) Rebuilding a pour does not cut internal-plane anti-pads for different-net vias created after plane generation (issue #32); regenerate the plane instead. ' + PCB_COORD_NOTE,
			inputShape: withDocumentParam({
				net: z.string().describe('Net name for the pour'),
				layer: layerParam(LAYER_DESC),
				polygon: closedPolygonParam,
				pourFillMethod: z.enum(['solid', '45grid', '90grid']).optional().describe('Fill method'),
				preserveSilos: z.boolean().optional().describe('Whether to preserve copper islands'),
				pourName: z.string().optional().describe('Name for the pour region'),
				pourPriority: z.number().optional().describe('Pour priority (higher = poured first)'),
				lineWidth: z.number().optional().describe('Line width'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.create.pour', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_rebuild_pours',
			annotations: ANN.WRITE_MODIFY,
			description:
				'Rebuild the native copper fill for existing PCB pour regions. Use this after loading or changing pours and before treating DRC connectivity as authoritative. The operation can be limited by net and layer; omit both to rebuild every pour in the active PCB. Returns { requestedCount, rebuiltCount, emptyCount, failedCount, failures }. ' +
				'Alternatively pass primitiveIds (and no net/layer) to rebuild exactly those pours; that path returns { method, rebuilt, failed:[{id, reason}], pouredCount } and falls back to the collection rebuild call when the per-pour call is unavailable or fails for all. ' +
				'If nothing could be rebuilt, the result carries a note: on EasyEDA Pro 3.2.206 EasyEDA cannot rebuild a pour that was created through the API; ask the user to rebuild all copper in the PCB editor (Shift+B). ' +
				'Warning (upstream EDA bug, pro-api-sdk issue #34): pours reflow using the design-rule snapshot taken when the document was opened, so rule changes written via the API do not take effect until the PCB document is closed and reopened. Rebuilding does not cut internal-plane anti-pads for different-net vias created after plane generation (issue #32).',
			inputShape: withDocumentParam({
				net: z.string().optional().describe('Optional net name filter'),
				layer: layerParam(LAYER_DESC).optional(),
				primitiveIds: z.array(z.string()).min(1).optional().describe('Exact pour primitive IDs to rebuild; cannot be combined with net/layer'),
			}),
			handler: async ({ primitiveIds, ...params }) => {
				if (primitiveIds !== undefined) {
					if (params.net !== undefined || params.layer !== undefined) {
						throw new Error('pcb_rebuild_pours: pass either primitiveIds or net/layer filters, not both.');
					}
					const byId = await ctx.sendToExtension('pcb.pour.rebuild', { ...params, primitiveIds });
					return { content: [{ type: 'text', text: JSON.stringify(byId, null, 2) }] };
				}
				const result = await ctx.sendToExtension('pcb.rebuild.pours', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_create_fill',
			annotations: ANN.WRITE_CREATE,
			description: `Create a fill region on the PCB. The result is read back from the board, and notApplied lists any requested value EasyEDA did not keep (EasyEDA Pro 3.2.206 stores every fill as solid with a 0.2 outline width, whatever fillMode and lineWidth say). ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				layer: layerParam(LAYER_DESC),
				polygon: closedPolygonParam,
				net: z.string().optional().describe('Net name'),
				fillMode: z
					.union([z.string(), z.number()])
					.optional()
					.describe('Fill mode: "solid" (0), "mesh" (1) or "inner_electrical_layer" (2), or the number. Names are converted to the numeric value EasyEDA requires.'),
				lineWidth: z.number().optional().describe('Line width'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.create.fill', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_create_region',
			annotations: ANN.WRITE_CREATE,
			description: `Create a design rule region (keepout/constraint area) on the PCB. The result is read back from the board, and notApplied lists any requested value EasyEDA did not keep (EasyEDA Pro 3.2.206 keeps the rule types but not regionName or lineWidth). ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				layer: layerParam(LAYER_DESC),
				polygon: closedPolygonParam,
				ruleType: z
					.array(z.union([z.string(), z.number()]))
					.optional()
					.describe('Rule type(s) for the region: "no_components" (2), "no_wires" (5), "no_fills" (6), "no_pours" (7), "no_inner_layers" (8), "follow_region_rule" (9), or the numbers. Names are converted to the numeric values EasyEDA requires; a string stored as-is makes EasyEDA save an empty rule.'),
				regionName: z.string().optional().describe('Name for the region'),
				lineWidth: z.number().optional().describe('Outline width'),
			}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.create.region', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		// === Modify Tools ===

		{
			name: 'pcb_move_component',
			annotations: ANN.WRITE_MODIFY,
			description: `Move and/or rotate a component. Can also change its layer (flip), lock status, designator, etc. ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				primitiveId: z.string().describe('The component primitive ID'),
				x: z.number().optional().describe('New X coordinate'),
				y: z.number().optional().describe('New Y coordinate'),
				rotation: z.number().optional().describe('New rotation angle in degrees'),
				layer: layerParam('Target layer: "TopLayer"/1 or "BottomLayer"/2').optional(),
				primitiveLock: z.boolean().optional().describe('Whether to lock the component'),
				designator: z.string().optional().describe('New designator (e.g. "R1", "U2")'),
			}),
			handler: async ({ primitiveId, instance_id, document, ...property }) => {
				const result = await ctx.sendToExtension('pcb.modify.component', { primitiveId, property, instance_id, document });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_modify_track',
			annotations: ANN.WRITE_MODIFY,
			description: `Modify properties of an existing track segment (line). ${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				primitiveId: z.string().describe('The track primitive ID'),
				net: z.string().optional().describe('New net name'),
				layer: layerParam(LAYER_DESC).optional(),
				startX: z.number().optional().describe('New start X'),
				startY: z.number().optional().describe('New start Y'),
				endX: z.number().optional().describe('New end X'),
				endY: z.number().optional().describe('New end Y'),
				lineWidth: z.number().optional().describe('New track width'),
			}),
			handler: async ({ primitiveId, instance_id, document, ...property }) => {
				const result = await ctx.sendToExtension('pcb.modify.line', { primitiveId, property, instance_id, document });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'pcb_modify_primitive',
			annotations: ANN.WRITE_MODIFY,
			description: `Modify properties of a PCB primitive. Property keys vary by type:
- via: net, x, y, holeDiameter, diameter, viaType ("through"/"blind"/"suture" or 0/1/2)
- polyline: net, layer, lineWidth
- arc: net, layer, startX, startY, endX, endY, arcAngle, lineWidth
- pad: x, y, rotation, net, padNumber, layer
- pour: net, layer, pourFillMethod, preserveSilos, pourName, pourPriority, lineWidth
- fill: layer, net, fillMode ("solid"/"mesh"/"inner_electrical_layer" or 0/1/2), lineWidth
- region: layer, ruleType (array of "no_components"/"no_wires"/"no_fills"/"no_pours"/"no_inner_layers"/"follow_region_rule" or 2/5/6/7/8/9), regionName, lineWidth
Enum names are converted to the numeric values EasyEDA requires. Fill and region results are read back from the board, with notApplied listing any requested value EasyEDA did not keep.
All types support: primitiveLock
${PCB_COORD_NOTE}`,
			inputShape: withDocumentParam({
				type: z
					.enum(['via', 'polyline', 'arc', 'pad', 'pour', 'fill', 'region'])
					.describe('Primitive type to modify'),
				primitiveId: z.string().describe('The primitive ID'),
				property: z
					.record(z.string(), z.any())
					.describe('Properties to modify (see description for valid keys per type)'),
			}),
			handler: async ({ type, ...rest }) => {
				const result = await ctx.sendToExtension(MODIFY_HANDLER_MAP[type], rest);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		// === Delete (consolidated) ===

		{
			name: 'pcb_delete_primitives',
			annotations: ANN.DESTRUCTIVE,
			description:
				'Delete one or more PCB primitives by type and IDs. Irreversible via this API: there is no undo call. The whole document is snapshotted to the local backup repo first; the response includes the backup SHA for recovery.',
			inputShape: withDocumentParam({
				type: z
					.enum(['component', 'track', 'polyline', 'via', 'pad', 'pour', 'fill', 'arc', 'region'])
					.describe('Primitive type to delete'),
				ids: z
					.union([z.string(), z.array(z.string())])
					.describe('Primitive ID(s) to delete'),
			}),
			handler: async ({ type, ...rest }) => {
				const backup = await backupDocument(ctx, {
					instance_id: rest.instance_id,
					document: rest.document,
					toolName: 'pcb_delete_primitives',
				});
				const result = await ctx.sendToExtension(DELETE_HANDLER_MAP[type], rest);
				return { content: [{ type: 'text', text: JSON.stringify({ result, backup, note: formatBackupSummary(backup) }, null, 2) }] };
			},
		},

		// === Save ===

		{
			name: 'pcb_save',
			annotations: ANN.WRITE_MODIFY,
			// D7: no `uuid` param — the underlying save() takes no arguments and
			// saves the ACTIVE document; the required `document` routing param is
			// what selects the target. The old advertised-but-ignored uuid let a
			// model believe it saved a non-active document.
			description: 'Save the PCB document selected by the "document" parameter (the editor switches to it first, then saves the active document).',
			inputShape: withDocumentParam({}),
			handler: async (params) => {
				const result = await ctx.sendToExtension('pcb.document.save', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},
	];
}
