declare const CAMERON_EXTENSION_BUILD_TAG: string;

/** Embedded by the reproducible extension build; source tests are unbundled. */
export function extensionBuildTag(): string {
	return typeof CAMERON_EXTENSION_BUILD_TAG === 'string' ? CAMERON_EXTENSION_BUILD_TAG : 'unbundled-source';
}

/** Derive capabilities from the actual dispatch table at request time. */
export function runtimeInfo(
	config: { uuid: string; version: string; displayName: string },
	registry: Record<string, unknown>,
): Record<string, unknown> {
	return {
		extensionUuid: config.uuid,
		extensionVersion: config.version,
		displayName: config.displayName,
		buildTag: extensionBuildTag(),
		supportedMethods: Object.keys(registry).filter((key) => typeof registry[key] === 'function').sort(),
	};
}
