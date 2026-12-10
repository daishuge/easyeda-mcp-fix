/** Require explicit, byte-exact asset identifiers before irreversible deletion. */
export function confirmedFootprintDeletion(params: Record<string, unknown>): [string, string] {
	for (const key of ['footprintUuid', 'libraryUuid', 'confirmFootprintUuid']) {
		const value = params[key];
		if (typeof value !== 'string' || value.length === 0 || /\s/.test(value)) {
			throw new Error(`${key} must be an explicit nonempty identifier without whitespace`);
		}
	}
	if (params.confirmFootprintUuid !== params.footprintUuid) {
		throw new Error('confirmFootprintUuid must exactly match footprintUuid before deletion');
	}
	return [params.footprintUuid as string, params.libraryUuid as string];
}
