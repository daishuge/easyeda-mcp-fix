export const pourFillHandlers: Record<string, (params: Record<string, any>) => Promise<any>> = {
	// === Pour ===

	'pcb.getAll.pour': async (params) => {
		return eda.pcb_PrimitivePour.getAll(params.net, params.layer, params.primitiveLock);
	},

	'pcb.get.pour': async (params) => {
		return eda.pcb_PrimitivePour.get(params.primitiveIds);
	},

	'pcb.create.pour': async (params) => {
		const polygon = eda.pcb_MathPolygon.createPolygon(params.polygon);
		if (!polygon) {
			throw new Error('Invalid polygon data');
		}
		return eda.pcb_PrimitivePour.create(
			params.net,
			params.layer,
			polygon,
			params.pourFillMethod,
			params.preserveSilos,
			params.pourName,
			params.pourPriority,
			params.lineWidth,
			params.primitiveLock,
		);
	},

	'pcb.rebuild.pours': async (params) => {
		const pours = await eda.pcb_PrimitivePour.getAll(params.net, params.layer, params.primitiveLock);
		let rebuiltCount = 0;
		let emptyCount = 0;
		const failures: Array<{ index: number; message: string }> = [];
		for (let index = 0; index < pours.length; index += 1) {
			try {
				const copper = await pours[index].rebuildCopperRegion();
				if (copper) rebuiltCount += 1;
				else emptyCount += 1;
			} catch (error) {
				failures.push({ index, message: error instanceof Error ? error.message : String(error) });
			}
		}
		return {
			requestedCount: pours.length,
			rebuiltCount,
			emptyCount,
			failedCount: failures.length,
			failures,
		};
	},

	'pcb.modify.pour': async (params) => {
		return eda.pcb_PrimitivePour.modify(params.primitiveId, params.property);
	},

	'pcb.delete.pour': async (params) => {
		return eda.pcb_PrimitivePour.delete(params.ids);
	},

	// === Fill ===

	'pcb.getAll.fill': async (params) => {
		return eda.pcb_PrimitiveFill.getAll(params.layer, params.net, params.primitiveLock);
	},

	'pcb.get.fill': async (params) => {
		return eda.pcb_PrimitiveFill.get(params.primitiveIds);
	},

	'pcb.create.fill': async (params) => {
		const polygon = eda.pcb_MathPolygon.createPolygon(params.polygon);
		if (!polygon) {
			throw new Error('Invalid polygon data');
		}
		return eda.pcb_PrimitiveFill.create(
			params.layer,
			polygon,
			params.net,
			params.fillMode,
			params.lineWidth,
			params.primitiveLock,
		);
	},

	'pcb.modify.fill': async (params) => {
		return eda.pcb_PrimitiveFill.modify(params.primitiveId, params.property);
	},

	'pcb.delete.fill': async (params) => {
		return eda.pcb_PrimitiveFill.delete(params.ids);
	},
};
