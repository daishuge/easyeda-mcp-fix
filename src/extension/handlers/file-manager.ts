import { resolveImportSaveTo } from '../import-destination';

async function fileToBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const dataUrl = reader.result as string;
			resolve(dataUrl.split(',')[1] || '');
		};
		reader.onerror = () => reject(new Error('Failed to read file'));
		reader.readAsDataURL(file);
	});
}

function base64ToFile(base64: string, fileName: string, mimeType = 'application/octet-stream'): File {
	const binaryStr = atob(base64);
	const bytes = new Uint8Array(binaryStr.length);
	for (let i = 0; i < binaryStr.length; i++) {
		bytes[i] = binaryStr.charCodeAt(i);
	}
	return new File([bytes], fileName, { type: mimeType });
}

export const fileManagerHandlers: Record<string, (params: Record<string, any>) => Promise<any>> = {
	'pcb.createDocument': async (params) => {
		const pcbUuid = await eda.dmt_Pcb.createPcb(params.boardName);
		if (!pcbUuid) {
			throw new Error('Failed to create EasyEDA PCB document');
		}
		if (params.pcbName) {
			const renamed = await eda.dmt_Pcb.modifyPcbName(pcbUuid, params.pcbName);
			if (!renamed) {
				throw new Error(`Created PCB ${pcbUuid}, but failed to rename it to ${params.pcbName}`);
			}
		}
		const info = await eda.dmt_Pcb.getPcbInfo(pcbUuid);
		return { pcbUuid, info };
	},

	'pcb.deleteDocument': async (params) => {
		const deleted = await eda.dmt_Pcb.deletePcb(params.pcbUuid);
		if (!deleted) {
			throw new Error(`Failed to delete EasyEDA PCB document ${params.pcbUuid}`);
		}
		return { deleted, pcbUuid: params.pcbUuid };
	},

	'schematic.deleteDocument': async (params) => {
		if (params.schematicUuid !== params.confirmSchematicUuid) {
			throw new Error('Schematic deletion confirmation must exactly match schematicUuid');
		}
		const deleted = await eda.dmt_Schematic.deleteSchematic(params.schematicUuid);
		if (!deleted) {
			throw new Error(`Failed to delete EasyEDA schematic document ${params.schematicUuid}`);
		}
		return { deleted, schematicUuid: params.schematicUuid };
	},

	'project.deleteDetachedSchematic': async (params) => {
		if (params.schematicUuid !== params.confirmSchematicUuid) {
			throw new Error('Detached schematic deletion confirmation must exactly match schematicUuid');
		}
		const pageUuids = Array.isArray(params.pageUuids) ? params.pageUuids : [];
		const confirmPageUuids = Array.isArray(params.confirmPageUuids) ? params.confirmPageUuids : [];
		if (JSON.stringify(pageUuids) !== JSON.stringify(confirmPageUuids)) {
			throw new Error('Detached schematic page confirmations must exactly match pageUuids in the same order');
		}
		const deletedPageUuids: string[] = [];
		for (const pageUuid of pageUuids) {
			const pageDeleted = await eda.dmt_Schematic.deleteSchematicPage(pageUuid);
			if (!pageDeleted) {
				throw new Error(`Failed to delete EasyEDA schematic page ${pageUuid}`);
			}
			deletedPageUuids.push(pageUuid);
		}
		const deleted = await eda.dmt_Schematic.deleteSchematic(params.schematicUuid);
		if (!deleted) {
			throw new Error(`Deleted ${deletedPageUuids.length} page(s), but failed to delete detached schematic ${params.schematicUuid}`);
		}
		return { deleted, schematicUuid: params.schematicUuid, deletedPageUuids };
	},

	'project.deleteDetachedPcb': async (params) => {
		if (params.pcbUuid !== params.confirmPcbUuid) {
			throw new Error('Detached PCB deletion confirmation must exactly match pcbUuid');
		}
		const deleted = await eda.dmt_Pcb.deletePcb(params.pcbUuid);
		if (!deleted) {
			throw new Error(`Failed to delete detached EasyEDA PCB document ${params.pcbUuid}`);
		}
		return { deleted, pcbUuid: params.pcbUuid };
	},

	'project.deleteBoard': async (params) => {
		if (params.boardName !== params.confirmBoardName) {
			throw new Error('Board deletion confirmation must exactly match boardName');
		}
		const deleted = await eda.dmt_Board.deleteBoard(params.boardName);
		if (!deleted) {
			throw new Error(`Failed to delete EasyEDA board ${params.boardName}`);
		}
		return { deleted, boardName: params.boardName };
	},

	'project.create': async (params) => {
		const projectUuid = await eda.dmt_Project.createProject(
			params.projectFriendlyName,
			params.projectName,
			params.teamUuid,
			params.folderUuid,
			params.description,
			params.collaborationMode,
		);
		if (!projectUuid) {
			throw new Error('Failed to create EasyEDA project');
		}
		return {
			projectUuid,
			projectFriendlyName: params.projectFriendlyName,
			projectName: params.projectName,
		};
	},

	'fileManager.getDocumentSource': async () => {
		const [source, project, doc] = await Promise.all([
			eda.sys_FileManager.getDocumentSource(),
			eda.dmt_Project.getCurrentProjectInfo(),
			eda.dmt_SelectControl.getCurrentDocumentInfo(),
		]);
		if (source === undefined) {
			throw new Error('No document is currently open, or document source could not be retrieved');
		}
		const proj = project as any;
		const d = doc as any;
		return {
			source,
			context: {
				projectUuid: proj?.uuid,
				projectName: proj?.friendlyName ?? proj?.name,
				documentUuid: d?.uuid,
				documentType: d?.documentType,
			},
		};
	},

	'fileManager.setDocumentSource': async (params) => {
		const success = await eda.sys_FileManager.setDocumentSource(params.source);
		if (!success) {
			throw new Error('Failed to set document source — the format may be invalid');
		}
		return { success };
	},

	'fileManager.getProjectFile': async (params) => {
		const file = await eda.sys_FileManager.getProjectFile(
			params.fileName,
			params.password,
			params.fileType,
		);
		if (!file) {
			throw new Error('Failed to export project file — no project is open or export was denied');
		}
		const data = await fileToBase64(file);
		return { fileName: file.name, data, size: file.size };
	},

	'fileManager.getProjectFileByUuid': async (params) => {
		const file = await eda.sys_FileManager.getProjectFileByProjectUuid(
			params.projectUuid,
			params.fileName,
			params.password,
			params.fileType,
		);
		if (!file) {
			throw new Error(`Failed to export project file for UUID ${params.projectUuid} — project not found or export was denied`);
		}
		const data = await fileToBase64(file);
		let projectName: string | undefined;
		try {
			const proj = await eda.dmt_Project.getProjectInfo(params.projectUuid);
			projectName = (proj as any)?.friendlyName ?? (proj as any)?.name;
		} catch {
			// Best-effort — projectName is a nice-to-have for commit messages.
		}
		return { fileName: file.name, data, size: file.size, projectName };
	},

	'fileManager.importProjectByProjectFile': async (params) => {
		const file = base64ToFile(
			params.data,
			params.fileName || 'import.epro',
			'application/octet-stream',
		);
		const saveTo = await resolveImportSaveTo(params, {
			currentProjectTeamUuid: async () => (await eda.dmt_Project.getCurrentProjectInfo())?.teamUuid,
			currentTeamUuid: async () => (await eda.dmt_Team.getCurrentTeamInfo())?.uuid,
		});
		const fileType = params.fileType || 'EasyEDA Pro';
		const result = await eda.sys_FileManager.importProjectByProjectFile(file, fileType, undefined, saveTo as any);
		if (!result) {
			// EasyEDA gives no reason, so report what was attempted
			throw new Error(
				`EasyEDA rejected the import (it gives no reason): ${file.name}, ${file.size} bytes, `
				+ `fileType ${fileType}, saveTo ${JSON.stringify(saveTo)}`,
			);
		}
		return { ...result, saveTo };
	},
};
