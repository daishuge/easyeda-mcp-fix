type WireSegment = [number, number, number, number];

interface RuntimeRecord {
	raw: string;
	header: Record<string, any>;
	payload: Record<string, any>;
}

export interface WireSourceProperty {
	line?: Array<number> | Array<Array<number>>;
	net?: string;
	color?: string | null;
	lineWidth?: number | null;
	lineType?: number | null;
}

export interface WireSourceRewriteResult {
	source: string;
	segments: WireSegment[];
	yScale: 1 | -1;
}

const hasOwn = (value: object, key: string): boolean =>
	Object.prototype.hasOwnProperty.call(value, key);

function parseRuntimeRecord(raw: string): RuntimeRecord | undefined {
	const separator = raw.indexOf('||');
	if (separator < 0) return undefined;
	const headerText = raw.slice(0, separator);
	let payloadText = raw.slice(separator + 2);
	if (payloadText.endsWith('|')) payloadText = payloadText.slice(0, -1);
	try {
		const header = JSON.parse(headerText);
		const payload = JSON.parse(payloadText);
		if (!header || typeof header !== 'object' || !payload || typeof payload !== 'object') {
			return undefined;
		}
		return { raw, header, payload };
	} catch {
		return undefined;
	}
}

function serializeRuntimeRecord(record: RuntimeRecord): string {
	return `${JSON.stringify(record.header)}||${JSON.stringify(record.payload)}|`;
}

function assertFiniteCoordinates(values: number[], label: string): void {
	if (values.some((value) => !Number.isFinite(value))) {
		throw new Error(`${label} contains a non-finite coordinate`);
	}
	if (values.length % 2 !== 0) {
		throw new Error(`${label} must contain complete x/y coordinate pairs`);
	}
}

function pointsToSegments(points: number[], label: string): WireSegment[] {
	assertFiniteCoordinates(points, label);
	if (points.length < 4) {
		throw new Error(`${label} must contain at least two coordinate pairs`);
	}
	const segments: WireSegment[] = [];
	for (let index = 0; index <= points.length - 4; index += 2) {
		segments.push([points[index], points[index + 1], points[index + 2], points[index + 3]]);
	}
	return segments;
}

/**
 * Normalize both line shapes accepted by the public MCP tool. A flat array is
 * a polyline. Nested two-number arrays are point pairs (the documented MCP
 * shape); all other nested arrays are independent SDK polyline groups.
 */
export function normalizeWireLine(line: Array<number> | Array<Array<number>>): WireSegment[] {
	if (!Array.isArray(line) || line.length === 0) {
		throw new Error('Wire line must not be empty');
	}
	if (typeof line[0] === 'number') {
		return pointsToSegments(line as number[], 'Wire line');
	}

	const groups = line as Array<Array<number>>;
	if (groups.some((group) => !Array.isArray(group))) {
		throw new Error('Wire line groups must be coordinate arrays');
	}
	if (groups.every((group) => group.length === 2)) {
		return pointsToSegments(groups.flat(), 'Wire point-pair line');
	}

	const segments: WireSegment[] = [];
	for (let index = 0; index < groups.length; index++) {
		const group = groups[index];
		if (group.length === 2) {
			throw new Error('Wire line cannot mix point pairs with polyline groups');
		}
		segments.push(...pointsToSegments(group, `Wire line group ${index + 1}`));
	}
	if (segments.length === 0) throw new Error('Wire line must contain at least one segment');
	return segments;
}

function sourceSegment(record: RuntimeRecord): WireSegment | undefined {
	const p = record.payload;
	const segment = [p.startX, p.startY, p.endX, p.endY];
	return segment.every((value) => typeof value === 'number' && Number.isFinite(value))
		? segment as WireSegment
		: undefined;
}

function sameSegment(a: WireSegment, b: WireSegment): boolean {
	const direct = a.every((value, index) => value === b[index]);
	const reverse = a[0] === b[2] && a[1] === b[3] && a[2] === b[0] && a[3] === b[1];
	return direct || reverse;
}

function detectRuntimeYScale(source: WireSegment[], apiLine: unknown): 1 | -1 {
	if (!Array.isArray(apiLine) || apiLine.length === 0 || source.length === 0) return -1;
	let api: WireSegment[];
	try {
		api = normalizeWireLine(apiLine as Array<number> | Array<Array<number>>);
	} catch {
		return -1;
	}

	const score = (scale: 1 | -1): number => source.reduce((matches, sourceLine) => {
		const found = api.some((segment) => sameSegment(sourceLine, [
			segment[0], segment[1] * scale, segment[2], segment[3] * scale,
		]));
		return matches + Number(found);
	}, 0);
	const identity = score(1);
	const inverted = score(-1);
	return identity > inverted ? 1 : -1;
}

function randomRecordId(): string {
	const bytes = new Uint8Array(8);
	if (globalThis.crypto?.getRandomValues) {
		globalThis.crypto.getRandomValues(bytes);
	} else {
		for (let index = 0; index < bytes.length; index++) {
			bytes[index] = Math.floor(Math.random() * 256);
		}
	}
	return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
}

function makeUniqueRecordId(usedIds: Set<string>, idFactory: () => string): string {
	for (let attempt = 0; attempt < 100; attempt++) {
		const id = idFactory();
		if (/^[0-9a-f]{16}$/i.test(id) && !usedIds.has(id)) {
			usedIds.add(id);
			return id;
		}
	}
	throw new Error('Unable to allocate a unique EasyEDA runtime record ID');
}

function applyLineStyle(payload: Record<string, any>, property: WireSourceProperty): void {
	if (hasOwn(property, 'color')) payload.strokeColor = property.color;
	if (hasOwn(property, 'lineWidth')) payload.strokeWidth = property.lineWidth;
	if (hasOwn(property, 'lineType')) payload.strokeStyle = property.lineType;
}

/**
 * Rewrite a wire in EasyEDA's persisted runtime document form. A WIRE record
 * owns one LINE child per segment through LINE.payload.lineGroup. The SDK's
 * sch_PrimitiveWire.modify() updates only its flattened wrapper state on some
 * EDA Pro builds, so the underlying LINE children must be changed directly.
 */
export function rewriteRuntimeWireSource(
	source: string,
	primitiveId: string,
	property: WireSourceProperty,
	currentApiLine?: unknown,
	idFactory: () => string = randomRecordId,
): WireSourceRewriteResult {
	const newline = source.includes('\r\n') ? '\r\n' : '\n';
	const lines = source.split(/\r?\n/);
	const records = lines.map(parseRuntimeRecord);
	const wireCount = records.filter((record) =>
		record?.header.type === 'WIRE' && record.header.id === primitiveId).length;
	if (wireCount !== 1) {
		throw new Error(`Expected one WIRE record for ${primitiveId}, found ${wireCount}`);
	}

	const lineIndexes: number[] = [];
	const existingSegments: WireSegment[] = [];
	const netIndexes: number[] = [];
	let maxTicket = 0;
	const usedIds = new Set<string>();
	for (let index = 0; index < records.length; index++) {
		const record = records[index];
		if (!record) continue;
		if (typeof record.header.id === 'string') usedIds.add(record.header.id);
		if (typeof record.header.ticket === 'number' && Number.isFinite(record.header.ticket)) {
			maxTicket = Math.max(maxTicket, record.header.ticket);
		}
		if (record.header.type === 'LINE' && record.payload.lineGroup === primitiveId) {
			const segment = sourceSegment(record);
			if (!segment) throw new Error(`LINE child ${record.header.id ?? index} has invalid coordinates`);
			lineIndexes.push(index);
			existingSegments.push(segment);
		}
		if (
			record.header.type === 'ATTR' &&
			record.payload.parentId === primitiveId &&
			record.payload.key === 'NET'
		) {
			netIndexes.push(index);
		}
	}
	if (lineIndexes.length === 0) {
		throw new Error(`WIRE ${primitiveId} has no persisted LINE children`);
	}
	if (hasOwn(property, 'net') && netIndexes.length === 0) {
		throw new Error(`WIRE ${primitiveId} has no NET attribute to update safely`);
	}

	const yScale = detectRuntimeYScale(existingSegments, currentApiLine);
	const requested = property.line === undefined
		? existingSegments.map((segment) => [
			segment[0], segment[1] / yScale, segment[2], segment[3] / yScale,
		] as WireSegment)
		: normalizeWireLine(property.line);
	const persisted = requested.map((segment) => [
		segment[0], segment[1] * yScale, segment[2], segment[3] * yScale,
	] as WireSegment);

	const template = records[lineIndexes[lineIndexes.length - 1]]!;
	const linePosition = new Map(lineIndexes.map((index, position) => [index, position]));
	const lastLineIndex = lineIndexes[lineIndexes.length - 1];
	const output: string[] = [];
	let nextTicket = maxTicket + 1;
	for (let index = 0; index < lines.length; index++) {
		const position = linePosition.get(index);
		if (position !== undefined) {
			if (position < persisted.length) {
				const record = records[index]!;
				const segment = persisted[position];
				const payload = {
					...record.payload,
					startX: segment[0],
					startY: segment[1],
					endX: segment[2],
					endY: segment[3],
					lineGroup: primitiveId,
				};
				applyLineStyle(payload, property);
				output.push(serializeRuntimeRecord({ ...record, payload }));
			}
			if (index === lastLineIndex && persisted.length > lineIndexes.length) {
				for (let extra = lineIndexes.length; extra < persisted.length; extra++) {
					const segment = persisted[extra];
					const header = {
						...template.header,
						ticket: nextTicket++,
						id: makeUniqueRecordId(usedIds, idFactory),
					};
					const payload = {
						...template.payload,
						startX: segment[0],
						startY: segment[1],
						endX: segment[2],
						endY: segment[3],
						lineGroup: primitiveId,
					};
					applyLineStyle(payload, property);
					output.push(serializeRuntimeRecord({ raw: '', header, payload }));
				}
			}
			continue;
		}

		if (netIndexes.includes(index) && hasOwn(property, 'net')) {
			const record = records[index]!;
			output.push(serializeRuntimeRecord({
				...record,
				payload: { ...record.payload, value: property.net },
			}));
			continue;
		}
		output.push(lines[index]);
	}

	return { source: output.join(newline), segments: requested, yScale };
}

export function getWireLineState(wire: any): unknown {
	if (!wire) return undefined;
	if (typeof wire.getState_Line === 'function') return wire.getState_Line();
	return wire.line;
}

export function readRuntimeWireState(source: string, primitiveId: string): {
	segments: WireSegment[];
	netValues: unknown[];
} {
	const segments: WireSegment[] = [];
	const netValues: unknown[] = [];
	for (const raw of source.split(/\r?\n/)) {
		const record = parseRuntimeRecord(raw);
		if (!record) continue;
		if (record.header.type === 'LINE' && record.payload.lineGroup === primitiveId) {
			const segment = sourceSegment(record);
			if (segment) segments.push(segment);
		}
		if (
			record.header.type === 'ATTR' &&
			record.payload.parentId === primitiveId &&
			record.payload.key === 'NET'
		) {
			netValues.push(record.payload.value);
		}
	}
	return { segments, netValues };
}

export function readRuntimeWireStyles(source: string, primitiveId: string): Array<{
	color: unknown;
	lineWidth: unknown;
	lineType: unknown;
}> {
	const styles: Array<{ color: unknown; lineWidth: unknown; lineType: unknown }> = [];
	for (const raw of source.split(/\r?\n/)) {
		const record = parseRuntimeRecord(raw);
		if (
			record?.header.type !== 'LINE' ||
			record.payload.lineGroup !== primitiveId
		) {
			continue;
		}
		styles.push({
			color: record.payload.strokeColor,
			lineWidth: record.payload.strokeWidth,
			lineType: record.payload.strokeStyle,
		});
	}
	return styles;
}
