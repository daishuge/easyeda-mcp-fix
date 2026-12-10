import { confirmedFootprintDeletion } from '../../lib/footprint-delete-guard';

export const libraryHandlers: Record<string, (params: Record<string, any>) => Promise<any>> = {
	'lib.device.search': async (params) => {
		return eda.lib_Device.search(
			params.key,
			params.libraryUuid,
			params.classification,
			params.symbolType,
			params.itemsOfPage,
			params.page,
		);
	},

	'lib.device.get': async (params) => {
		return eda.lib_Device.get(params.deviceUuid, params.libraryUuid);
	},

	'lib.device.getByLcscIds': async (params) => {
		return eda.lib_Device.getByLcscIds(params.lcscIds, params.libraryUuid);
	},

	'lib.device.create': async (params) => {
		return eda.lib_Device.create(
			params.libraryUuid,
			params.deviceName,
			params.classification,
			params.association,
			params.description,
			params.property,
		);
	},

	'lib.device.copy': async (params) => {
		return eda.lib_Device.copy(
			params.deviceUuid,
			params.libraryUuid,
			params.targetLibraryUuid,
			params.targetClassification,
			params.newDeviceName,
		);
	},

	'lib.device.modify': async (params) => {
		return eda.lib_Device.modify(
			params.deviceUuid,
			params.libraryUuid,
			params.deviceName,
			params.classification,
			params.association,
			params.description,
			params.property,
		);
	},

	'lib.device.delete': async (params) => {
		return eda.lib_Device.delete(params.deviceUuid, params.libraryUuid);
	},

	'lib.symbol.get': async (params) => {
		return eda.lib_Symbol.get(params.symbolUuid, params.libraryUuid);
	},

	'lib.symbol.create': async (params) => {
		return eda.lib_Symbol.create(
			params.libraryUuid,
			params.symbolName,
			params.classification,
			params.symbolType ?? 2,
			params.description,
		);
	},

	'lib.symbol.copy': async (params) => {
		return eda.lib_Symbol.copy(
			params.symbolUuid,
			params.libraryUuid,
			params.targetLibraryUuid,
			params.targetClassification,
			params.newSymbolName,
		);
	},

	'lib.symbol.delete': async (params) => {
		return eda.lib_Symbol.delete(params.symbolUuid, params.libraryUuid);
	},

	'lib.symbol.openInEditor': async (params) => {
		return eda.lib_Symbol.openInEditor(params.symbolUuid, params.libraryUuid, params.splitScreenId);
	},

	'lib.symbol.updateDocumentSource': async (params) => {
		return eda.lib_Symbol.updateDocumentSource(
			params.symbolUuid,
			params.libraryUuid,
			params.documentSource,
		);
	},

	'lib.footprint.create': async (params) => {
		return eda.lib_Footprint.create(
			params.libraryUuid,
			params.footprintName,
			params.classification,
			params.description,
		);
	},

	'lib.footprint.get': async (params) => {
		return eda.lib_Footprint.get(params.footprintUuid, params.libraryUuid);
	},

	'lib.footprint.delete': async (params) => {
		const [footprintUuid, libraryUuid] = confirmedFootprintDeletion(params);
		return eda.lib_Footprint.delete(footprintUuid, libraryUuid);
	},

	'lib.footprint.openInEditor': async (params) => {
		return eda.lib_Footprint.openInEditor(
			params.footprintUuid,
			params.libraryUuid,
			params.splitScreenId,
		);
	},

	'lib.footprint.updateDocumentSource': async (params) => {
		return eda.lib_Footprint.updateDocumentSource(
			params.footprintUuid,
			params.libraryUuid,
			params.documentSource,
		);
	},

	'lib.getSystemLibraryUuid': async () => {
		return eda.lib_LibrariesList.getSystemLibraryUuid();
	},

	'lib.getPersonalLibraryUuid': async () => {
		return eda.lib_LibrariesList.getPersonalLibraryUuid();
	},

	'lib.getProjectLibraryUuid': async () => {
		return eda.lib_LibrariesList.getProjectLibraryUuid();
	},

	'lib.getAllLibraries': async () => {
		return eda.lib_LibrariesList.getAllLibrariesList();
	},
};
