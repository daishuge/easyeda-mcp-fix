# Schematic DRC diagnostics through public logs

The installed EasyEDA3.2.166SDK returns category/count arrays from `SCH_Drc.check(...,true)`, rather than individual violations. The bridge previously returned only those summaries. Version1.5.15 preserves the native pass/fail value and exact summary, and adds bounded time-window log diagnostics on failure through public `eda.sys_Log.sort(['fatalError','error','warn'])`.

The check records `Date.now()` immediately before and after the original SDK call. Only raw integer timestamps within that inclusive interval are admitted. No string parsing, seconds/microseconds conversion or timestamp tolerance is used. Installed `ui.js` classW9 `addLog` assigns `new Date().getTime()`, which establishes milliseconds for this build; public SDK types only declare a number. A different unit/schema fails closed to `detailsUnavailable`.

Diagnostic output is capped at40lines,1200characters per message and12000message characters total. Public log reads time out after2seconds. Read failures, malformed results, invalid clock windows and no matching current lines are explicitly reported; they never change `passed` or `errors`. Successful checks do not read logs. Unknown native result shapes and native check exceptions preserve existing behavior. Existing strict/userInterface arguments remain unchanged.

This is a time-window correlation, not authenticated per-violation data. Other operations logging during the same interval may overlap. The bridge does not clear logs, invoke private APIs, open a DRC/log panel or change DRC rules. The public sort API may reflect its filter in a log panel that is already open.

## Installed routing limit

Static installed source also shows that public `SYS_Log.sort` reads the general`Log`store, while many schematic ERC messages target `schDrcLog`. These stores may be separate. Therefore1.5.15does **not** guarantee that actual schematic violations will be available through this public getter on every build. If no current lines are exposed, `detailsUnavailable.reason` is `no-current-check-public-log-lines`; category counts remain failed. Actual deployment/readback is required before claiming that messages are retrievable. No UI/private-RPC fallback is hidden in this change.

## Deployment

The package is prepared but not installed or reloaded as part of this repair. Existing running extension/daemon state remains unchanged. Rebuilding server assets does not load new extension code into an already running editor. Use the normal supported extension installer/update workflow only with applicable authorization; its manager UI is outside an instruction prohibiting Computer Use. Permission merely to view DRC details does not authorize installing1.5.15.

Focused tests cover native booleans/summary arrays, unchanged strict/UI arguments and counts, current/old/future/unsupported timestamps, log failure/timeout, malformed/empty results and output caps. No live native DRC cause is established by unit fixtures.
