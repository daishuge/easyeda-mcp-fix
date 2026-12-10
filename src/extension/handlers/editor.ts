/**
 * Recursively strip keys that are useless to LLMs (e.g. titleBlockData, showTitleBlock).
 * Mutates in place for efficiency — callers should pass a fresh copy if needed.
 */
function stripBloat(obj: any): any {
	if (obj == null || typeof obj !== 'object') return obj;
	if (Array.isArray(obj)) {
		for (const item of obj) stripBloat(item);
		return obj;
	}
	delete obj.titleBlockData;
	delete obj.showTitleBlock;
	for (const val of Object.values(obj)) {
		if (val && typeof val === 'object') stripBloat(val);
	}
	return obj;
}

async function openProjectByUuid(projectUuid: string): Promise<void> {
	const success = await eda.dmt_Project.openProject(projectUuid);
	if (!success) {
		throw new Error(`Failed to open EasyEDA project ${projectUuid}`);
	}
}

// Screenshot/image capture is NOT implemented. As of 2026-03-15, all three
// candidate EasyEDA Pro APIs fail in the web app:
//   - sch_ManufactureData.getExportDocumentFile() — hangs forever (never resolves),
//     regardless of file type (PNG/SVG/PDF) or parameters. The function exists and
//     is callable, but the returned Promise never settles.
//   - pcb_ManufactureData.getPdfFile() — same behavior (never resolves).
//   - dmt_EditorControl.getCurrentRenderedAreaImage() — returns undefined immediately.
// These APIs may work in the desktop Electron app but not the web version.
// Reported to EasyEDA Pro engineering (Haidy @ LCSC/JLCPCB).

export const editorHandlers: Record<string, (params: Record<string, any>) => Promise<any>> = {
	'editor.project.getStructure': async () => {
		const [project, currentDoc] = await Promise.all([
			eda.dmt_Project.getCurrentProjectInfo(),
			eda.dmt_SelectControl.getCurrentDocumentInfo(),
		]);
		return { project: stripBloat(project), currentDocument: currentDoc };
	},

	'editor.project.open': async (params) => {
		await openProjectByUuid(params.projectUuid);
		return { success: true, projectUuid: params.projectUuid };
	},

	'editor.getCurrentDocument': async () => {
		const doc = await eda.dmt_SelectControl.getCurrentDocumentInfo();
		if (!doc) {
			return { document: undefined };
		}

		const result: Record<string, any> = { document: doc };

		// Schematic page (documentType 1)
		if (doc.documentType === 1) {
			const [page, schematic] = await Promise.all([
				eda.dmt_Schematic.getCurrentSchematicPageInfo(),
				eda.dmt_Schematic.getCurrentSchematicInfo(),
			]);
			result.schematicPage = page;
			result.schematic = schematic;
		}

		// PCB (documentType 3)
		if (doc.documentType === 3) {
			const [pcb, board] = await Promise.all([
				eda.dmt_Pcb.getCurrentPcbInfo(),
				eda.dmt_Board.getCurrentBoardInfo(),
			]);
			result.pcb = pcb;
			result.board = board;
		}

		return result;
	},

	'editor.openDocument': async (params) => {
		if (params.projectUuid) {
			await openProjectByUuid(params.projectUuid);
		}
		return eda.dmt_EditorControl.openDocument(params.documentUuid);
	},

	'editor.getOpenTabs': async () => {
		const [tree, currentDoc] = await Promise.all([
			eda.dmt_EditorControl.getSplitScreenTree(),
			eda.dmt_SelectControl.getCurrentDocumentInfo(),
		]);

		const tabs: Array<{ title: string; tabId: string; isActive: boolean }> = [];
		const activeUuid = currentDoc?.uuid;

		function collectTabs(node: any): void {
			if (node.tabs) {
				for (const tab of node.tabs) {
					tabs.push({
						title: tab.title,
						tabId: tab.tabId,
						isActive: activeUuid ? tab.tabId.startsWith(activeUuid) : false,
					});
				}
			}
			if (node.children) {
				for (const child of node.children) {
					collectTabs(child);
				}
			}
		}

		if (tree) {
			collectTabs(tree);
		}

		return { tabs, splitScreenTree: tree };
	},

	'editor.closeDocument': async (params) => {
		if (typeof params.tabId !== 'string' || !params.tabId.trim() || typeof params.confirmTabId !== 'string' || !params.confirmTabId.trim()) {
			throw new Error('tabId and confirmTabId must be explicit nonempty identifiers');
		}
		if (params.confirmTabId !== params.tabId) throw new Error('confirmTabId must exactly match tabId before closing');
		if (params.acknowledgeDiscardUnsaved !== true) throw new Error('acknowledgeDiscardUnsaved must be true before closing');
		// The acknowledgement is only a caller guard. Native SDK receives one exact ID.
		return eda.dmt_EditorControl.closeDocument(params.tabId);
	},
};
