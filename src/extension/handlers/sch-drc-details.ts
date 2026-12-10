/** Bounded diagnostics from the public SDK only; never changes DRC results. */
type DrcLogType = 'fatalError' | 'error' | 'warn';
type PublicLogSort = (types: DrcLogType[]) => Promise<unknown>;

const LOG_TYPES: DrcLogType[] = ['fatalError', 'error', 'warn'];
const MAX_LINES = 40;
const MAX_MESSAGE_CHARS = 1200;
const MAX_TOTAL_MESSAGE_CHARS = 12000;
const LOG_READ_TIMEOUT_MS = 2000;

async function currentCheckDetails(sort: PublicLogSort, startedAtMs: number, completedAtMs: number): Promise<any> {
	const base = {
		details: [] as Array<{ timestamp: number; type: DrcLogType; message: string }>,
		detailsSource: 'eda.sys_Log.sort',
		detailsWindow: { startedAtMs, completedAtMs, timestampUnit: 'epoch-milliseconds' },
		detailsTruncated: false,
	};
	if (!Number.isSafeInteger(startedAtMs) || !Number.isSafeInteger(completedAtMs) || completedAtMs < startedAtMs) {
		return { ...base, detailsUnavailable: { reason: 'invalid-check-time-window' } };
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const logs = await Promise.race([
			sort([...LOG_TYPES]),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error('public-log-read-timeout')), LOG_READ_TIMEOUT_MS);
			}),
		]);
		if (!Array.isArray(logs)) {
			return { ...base, detailsUnavailable: { reason: 'public-log-result-is-not-an-array' } };
		}
		let messageChars = 0;
		for (const line of logs) {
			// Compare raw integer timestamps with Date.now's window. Never infer
			// seconds, parse strings, rescale units, or admit an earlier log entry.
			if (!line || !Number.isSafeInteger(line.timestamp) || line.timestamp < startedAtMs ||
				line.timestamp > completedAtMs || !LOG_TYPES.includes(line.type) || typeof line.message !== 'string') continue;
			const available = Math.min(MAX_MESSAGE_CHARS, MAX_TOTAL_MESSAGE_CHARS - messageChars);
			if (base.details.length >= MAX_LINES || available <= 0) {
				base.detailsTruncated = true;
				break;
			}
			const message = line.message.slice(0, available);
			if (message.length !== line.message.length) base.detailsTruncated = true;
			base.details.push({ timestamp: line.timestamp, type: line.type, message });
			messageChars += message.length;
		}
		return base.details.length ? base : {
			...base, detailsUnavailable: { reason: 'no-current-check-public-log-lines' },
		};
	} catch (error) {
		return { ...base, detailsUnavailable: { reason: error instanceof Error && error.message === 'public-log-read-timeout'
			? 'public-log-read-timeout' : 'public-log-read-failed' } };
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

export async function checkSchematicDrcWithDetails(check: () => Promise<unknown>, sort: PublicLogSort): Promise<any> {
	const startedAtMs = Date.now();
	const result = await check();
	const completedAtMs = Date.now();
	let response: any;
	if (typeof result === 'boolean') {
		response = {
			passed: result,
			note: 'This EDA Pro build returned only a pass/fail boolean (upstream pro-api-sdk issue #27); native per-violation records are unavailable. Public current-check logs are attached on failure when available.',
		};
	} else if (Array.isArray(result)) {
		response = { passed: result.length === 0, errors: result };
	} else {
		return result;
	}
	if (response.passed) return response;
	return { ...response, ...await currentCheckDetails(sort, startedAtMs, completedAtMs) };
}
