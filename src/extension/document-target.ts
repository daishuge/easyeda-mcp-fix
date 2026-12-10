/**
 * Select a request's document only when it differs from the active document.
 * Reopening an already-active tab is a native editor operation, not a harmless
 * read. In particular, a single-page read must not repeatedly initialise it.
 */
function matchesDocument(current: any, document: string): boolean {
	if (current?.tabId === document) return true;
	// A bare UUID addresses a schematic/PCB, not a different library tab that
	// happens to share its item UUID. Suffixed library tabs require an exact ID.
	return !document.includes('@') && current?.uuid === document &&
		current?.documentType !== 2 && current?.documentType !== 4;
}

export async function switchToDocument(document: string): Promise<unknown> {
	const current = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	if (matchesDocument(current, document)) return true;
	const [itemUuid, suffix] = document.split('@');
	let result: unknown;
	if (!suffix) {
		result = await eda.dmt_EditorControl.openDocument(itemUuid);
	} else {
		const tree: any = await eda.dmt_EditorControl.getSplitScreenTree();
		let doctype: number | undefined;
		(function walk(node: any): void {
			if (doctype !== undefined) return;
			if (node?.tabs) {
				for (const tab of node.tabs) {
					if (tab.tabId === document) {
						doctype = tab.data?.doctype;
						return;
					}
				}
			}
			if (node?.children) for (const child of node.children) walk(child);
		})(tree);
		if (doctype === 2) result = await eda.lib_Symbol.openInEditor(itemUuid, suffix);
		else if (doctype === 4) result = await eda.lib_Footprint.openInEditor(itemUuid, suffix);
		else result = await eda.dmt_EditorControl.openDocument(itemUuid);
	}
	const active = await eda.dmt_SelectControl.getCurrentDocumentInfo();
	if (!matchesDocument(active, document)) {
		throw new Error(`Failed to activate document ${document} (still on ${active?.tabId ?? active?.uuid ?? 'unknown'}); refusing to run against another document.`);
	}
	return result;
}
