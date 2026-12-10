export interface PermissionNoticeState { shown?: boolean }

/** Report the installed SDK's exact permission error once, without changing permissions. */
export function notifyExternalPermissionOnce(error: unknown, state: PermissionNoticeState, notify: () => void): boolean {
	const message = error instanceof Error ? error.message : String(error);
	if (state.shown || !message.includes('未启用扩展和独立脚本的外部交互权限')) return false;
	state.shown = true;
	try { notify(); } catch { /* diagnostics must not interrupt reconnect */ }
	return true;
}
