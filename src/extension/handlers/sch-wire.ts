import { invalidateNetlistCache } from './sch-netlist-utils';
import {
	getWireLineState,
	readRuntimeWireState,
	readRuntimeWireStyles,
	rewriteRuntimeWireSource,
} from './sch-wire-source';

const hasOwn = (value: object, key: string): boolean =>
	Object.prototype.hasOwnProperty.call(value, key);

function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (error === undefined) return '<rejected with undefined>';
	if (error === null) return '<rejected with null>';
	return String(error);
}

async function restoreExactDocumentSource(preimage: string): Promise<{
	ok: boolean;
	detail: string;
}> {
	try {
		const restored = await eda.sys_FileManager.setDocumentSource(preimage);
		if (!restored) {
			return { ok: false, detail: 'setDocumentSource returned false' };
		}
	} catch (error) {
		return { ok: false, detail: `setDocumentSource rejected: ${errorMessage(error)}` };
	}

	try {
		const readback = await eda.sys_FileManager.getDocumentSource();
		if (typeof readback !== 'string') {
			return { ok: false, detail: 'rollback readback did not return a source string' };
		}
		if (readback !== preimage) {
			return { ok: false, detail: 'rollback readback did not match the exact source preimage' };
		}
	} catch (error) {
		return { ok: false, detail: `rollback readback rejected: ${errorMessage(error)}` };
	}

	return { ok: true, detail: 'exact source preimage restored and verified' };
}

function verifyWireReadback(
	persisted: string,
	primitiveId: string,
	property: Record<string, any>,
	expectedSegments: number[][],
): void {
	const state = readRuntimeWireState(persisted, primitiveId);
	if (JSON.stringify(state.segments) !== JSON.stringify(expectedSegments)) {
		throw new Error(`WIRE ${primitiveId} read-back geometry does not match the requested line`);
	}
	if (
		hasOwn(property, 'net') &&
		(state.netValues.length === 0 || !state.netValues.every((value) => value === property.net))
	) {
		throw new Error(`WIRE ${primitiveId} read-back NET attribute does not match the request`);
	}

	const styles = readRuntimeWireStyles(persisted, primitiveId);
	const styleFields = [
		['color', 'color'],
		['lineWidth', 'lineWidth'],
		['lineType', 'lineType'],
	] as const;
	for (const [propertyKey, stateKey] of styleFields) {
		if (!hasOwn(property, propertyKey)) continue;
		if (
			styles.length !== expectedSegments.length ||
			!styles.every((style) => style[stateKey] === property[propertyKey])
		) {
			throw new Error(`WIRE ${primitiveId} read-back ${propertyKey} does not match the request`);
		}
	}
}

export const schWireHandlers: Record<string, (params: Record<string, any>) => Promise<any>> = {
	'sch.wire.create': async (params) => {
		const result = await eda.sch_PrimitiveWire.create(
			params.line,
			params.net,
			params.color,
			params.lineWidth,
			params.lineType,
		);
		invalidateNetlistCache();
		return result;
	},

	// No backup here: the daemon-layer sch_delete_wire tool snapshots the
	// document before dispatching, and it is the only route to this handler.
	'sch.wire.delete': async (params) => {
		const result = await eda.sch_PrimitiveWire.delete(params.ids);
		invalidateNetlistCache();
		return result;
	},

	'sch.wire.modify': async (params) => {
		const before: any = await eda.sch_PrimitiveWire.get(params.primitiveId);
		if (!before) throw new Error(`WIRE ${params.primitiveId} was not found`);
		const source = await eda.sys_FileManager.getDocumentSource();
		if (typeof source !== 'string') {
			throw new Error('Unable to read the current EasyEDA runtime document source');
		}
		const rewrite = rewriteRuntimeWireSource(
			source,
			params.primitiveId,
			params.property,
			getWireLineState(before),
		);
		if (rewrite.source !== source) {
			const success = await eda.sys_FileManager.setDocumentSource(rewrite.source);
			if (!success) throw new Error(`Failed to persist WIRE ${params.primitiveId}`);
			invalidateNetlistCache();
			const expected = rewrite.segments.map((segment) => [
				segment[0], segment[1] * rewrite.yScale, segment[2], segment[3] * rewrite.yScale,
			]);
			try {
				const persisted = await eda.sys_FileManager.getDocumentSource();
				if (typeof persisted !== 'string') {
					throw new Error(`WIRE ${params.primitiveId} was written but read-back did not return a source string`);
				}
				verifyWireReadback(persisted, params.primitiveId, params.property, expected);
			} catch (verificationError) {
				const rollback = await restoreExactDocumentSource(source);
				invalidateNetlistCache();
				const failure = errorMessage(verificationError);
				if (rollback.ok) {
					throw new Error(
						`${failure}; the change was rolled back to the exact preimage and the rollback was verified`,
					);
				}
				throw new Error(
					`${failure}. Rollback failed: ${rollback.detail}. ` +
					'The document may still contain the unverified wire change; use Undo or reopen the last saved document before continuing.',
				);
			}
		}
		invalidateNetlistCache();
		return (await eda.sch_PrimitiveWire.get(params.primitiveId)) ?? before;
	},

	'sch.wire.get': async (params) => {
		return eda.sch_PrimitiveWire.get(params.primitiveIds);
	},

	'sch.wire.getAll': async (params) => {
		return eda.sch_PrimitiveWire.getAll(params.net);
	},
};
