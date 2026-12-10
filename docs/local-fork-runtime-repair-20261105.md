# Local extension identity and actual runtime verification

The maintained package is **Cameron EasyEDA MCP**, package name `cameron-easyeda-mcp`,
UUID `c875c7010e3047cab0e33fcf3fa6451f`, version1.5.18. The historical UUID is
`0d3d35b927d9451ba42c527576079161`. On 2026-11-05 root installed this exact local
package through the normal Extension Manager and verified its executing identity
after cold restart. One disposable fixture asset was created, read, source-backed
up, closed and deleted; independent post-close/cold evidence completed cleanup
acceptance as described below. Preparation or version labels alone remain
insufficient evidence. No HDAS hardware completion follows from this software test.

## Measured partial import failure

After a normal manual import, the actual version index was1.5.16 while the
executing bridge was1.5.13 and returned `Unknown method: lib.footprint.create`.
Independent read-only storage decoding found latest old package/file records
whose own keys were `[key,path,source]`, with `uuid` absent; the old entry blob
was110568bytes and old package blob176295bytes. The reviewed1.5.16 package instead
has SHA256 `0c4a7adc81ee2f065b26bbbf255945e41a89841692274ef55ca358a3c4a5b50f`,
entry115149bytes/SHA256 `411b65d3a288dc68c753cdc278e26af19496aff0d422a8ab49e6d9c064eb10c9`,
and contains the new create handler. These are different payloads.

The installed primary `pro-api/0.3.4.b3076052/api.js` (SHA256
`6addcc4bd6da7fca697c2af66d402fbd477cd1776ed331997caaa0845f7e1529`)
explains the mismatch:

- `mw` at character1884956 deletes the index then deletes object rows returned
  by the `uuid` secondary index. Missing-uuid objects are invisible to that query.
- `yw` at1906216 inserts the new version index first, then package keyUUID,
  then UUID|file rows. Each `wg.insert` at1872030 uses `objectStore.add` in a
  separate transaction. The old orphan key rejects the new package insert after
  the new version index has been committed; entry files are never replaced.
- UI version comes from `extensionsIndex.config.version`. `Ta` at1885336 loads
  actual entry text through `gh`/`mh` at1781790, reading `extensionsObjectStorage`
  keyUUID|normalized-entry. Startup therefore repeats the old code.
- A historical August21 offline installer source used `put({key,path,source})`
  without uuid for package/files. This matches the malformed stored shape. It
  was inspected as evidence and was not executed for this repair.
- `Xy` at468301 returns false for current1.5.16/candidate1.5.13. Ordinary fresh
  numeric auto-update comparison does not downgrade that pair. No network
  payload or in-flight updater cause has been established.

No installed database/core edits or broad cache deletion are part of the fix.
The distinct local UUID produces distinct normal import keys, avoiding those
orphan keys. It isolates the maintained package; it does not claim to repair
historical database records.

## Supported install and readback

Use **Advanced → Extension Manager → Import**. Disable/uninstall the historical
extension normally, import the reviewed local fork, keep only the intended fork
enabled, enable its external interaction permission, and leave marketplace
auto-update off. Do not use CDP/private RPC/database writers. Protect unsaved
projects before any normal restart.

`extension_runtime_info` calls the normal `extension.runtimeInfo` handler. It
returns UUID/version/displayName embedded in the executing bundle, a reproducible
`sha256:` buildTag, and sorted `supportedMethods` from actual function entries in
the live handler table. It does not return daemon metadata as an extension
fallback. An old extension without the handler must fail.

The buildTag hashes sorted relative paths and exact bytes of extension.json,
the build configuration, and TypeScript source under src/extension and src/lib,
plus src/bridge-daemon/auth-mac.ts (bundled into the extension since 1.7.0),
with NUL separators. It distinguishes same-version source rebuilds. The final
package receipt separately records entry/package SHA256. Compare all of these,
require create/close/delete/runtime methods, cold restart, then repeat. Runtime info
proves executing code identity/capability registration, not actual native create
or delete success.

## Real footprint create/read/delete validation

`lib_footprint_delete` calls only public
`eda.lib_Footprint.delete(footprintUuid,libraryUuid)` in that exact order. The
installed public declaration at api-types.d.ts:2579 agrees. Both daemon and
extension reject missing/empty/whitespace identifiers and require byte-exact
`confirmFootprintUuid === footprintUuid`. There is no normalization, guessed
library, copy fallback or deletion retry; native boolean/error outcomes remain
unchanged.

Deletion is irreversible and has no automatic backup/undo. Explicit task
authorization is still required. For a disposable test asset, first save the
actual returned asset UUID, the explicit lookup namespace separately from the
metadata owner, `lib_footprint_get` metadata and source from
`lib_footprint_open_in_editor` + `document_get_source`. Readback the created asset,
close ONLY its observed tab using the guarded close route below, delete ONLY
that exact test UUID with repeated confirmation, then independently
verify its absence. Never use a referenced production footprint as a probe.
An empty created footprint and successful deletion do not validate hardware.

### Project namespace and metadata owner are different

For the inspected installed UI3.2.164/API0.3.4, the full actual fixture project
UUID worked as the create/get/open lookup namespace. Public footprint metadata
returns `owner.uuid` as `libraryUuid` (and classification.libraryUuid); it does
not echo the lookup namespace. A different metadata owner is therefore not
proof that the created asset is wrong. Preserve exact asset/name and the known
lookup namespace separately; never substitute an account owner as the namespace.

Aliases are method-specific and case-sensitive. `getInfo` recognizes lower-case
`project`; `u9.delete` recognizes capitalized **`Project`**. For a project-owned
asset, root freshly verified the same exact current fixture immediately before
deleting the single confirmed asset with `libraryUuid:"Project"`. That alias
sets the project/reference-check branch; a literal full project UUID does not
set the same flag in this installed delete wrapper. Do not generalize aliases
to other methods/backends or use them without re-pinning current project context.
The bridge forwards the explicit namespace unchanged; it has no owner/alias
fallback and performs no deletion retry.

Primary source: installed ui.js SHA256
`3bd435bd8482aa8de8b12fc6a98c094d82405484f465d4c8b3912339550164b7`,
zero-based decoded-character offsets: `u9.delete` at 17295308, `getInfo` at 17297459,
`get` at 17297604, `V3` at 10012432 and `nf` at 15167735. `nf` resolves record path, project_uuid,
then owner; project deletion checks canvas instances, linked devices and special
footprints. These are inspected implementation facts for this exact version,
not a replacement for the public SDK or an authorization to delete other assets.

### A true delete result is not an absence/commit barrier

The installed `dS` helper (ui.js at 15254770) starts `Ke.deleteFootprint` inside a
`forEach` without awaiting its returned Promise, while the project backend
delete method (at 6240485) itself awaits `FOOTPRINT.DEL`. Native true can therefore
precede completion; an immediate get can race the backend. In the actual owned
test the immediate get was non-null. The unawaited ordering explains why that
postcondition is unsafe, but no trace establishes the exact timing of that first
response. Never retry a destructive delete or create merely to obtain a green
helper result. Keep the owned asset, backup and partial receipt, then obtain
independent read-only absence evidence after completion.

Missing project get is also not guaranteed to return null/undefined. The actual
backend get (ui.js at 6238371) throws code `GET_FOOTPRINT` with message
`Footprint details data does not exist` when `FOOTPRINT.GET` supplies no record;
V3/u9.get do not convert it to null. An opaque error, timeout, permission failure
or `[object Object]` is not absence proof. No general error-to-absence waiver
was added. The inspected get path performs a fresh backend RPC; this does not
rule out caching elsewhere in the application.

### Measured disposable fixture acceptance on 2026-11-05

Root performed all native/UI operations; this documentation review only read
receipts and installed primary source. The isolated fixture was
`D:/codex/test/easyeda-plugin-validation/20261105/Cameron-MCP-Validation-20261105.eprj2`,
exact project UUID
`bcddcc0ef0b53afdcee3858762f8b4850b7950c4aea24d907418554dc7b97ee1`.
The one asset was `388988e399107f11`, named
`CAMERON_MCP_PROBE_20261105T083621Z_844d371a06714991`.

- Initial helper created once and read metadata, then stopped on its incorrect
  owner/namespace equality assertion. It did not open/delete the asset.
- A guarded resume performed create0/open1/close1/delete1, backed up 26120 source
  bytes with SHA256 `268daeee6c8d2e734613a427ba715aafbe4d4cbd300febd12015492db12382bb`,
  closed only the returned tab with exact confirmation/acknowledgement, and
  proved the original tab set unchanged. Delete using `Project` returned true.
  Its immediate non-null get correctly left `absentConfirmed:false` and a STOP
  receipt. Neither helper is retrospectively marked PASS.
- Root closed the fixture/application and inspected SQLite using mode=ro:
  quick_check=ok, exact expected project UUID/name, owned asset component count 0
  and owned document count 0. Earlier unsaved-file absence was not used.
- Root cold reopened that same fixture. The runtime-only receipt for instance
  `fc72d66c` verifies 1.5.18, UUID `c875c7010e3047cab0e33fcf3fa6451f`, source-input
  buildTag `sha256:322912246c956ca3450417f0b9a4aef0fb97c36abfbfef8d657c59af49f89df6`
  and 207 actual methods. Root additionally observed the refreshed Footprints →
  Project → All list empty/No Data/total 0. That GUI observation and closed-file
  absence complement the runtime-only receipt; the latter alone proves no
  asset absence. The historical extension was normally uninstalled, and only
  Cameron EasyEDA MCP remained installed. No database cleanup was performed.

The original STOP receipts remain at
`D:/codex/temp/hdas-plugin-runtime-repair-20261105/native-checks/runs/roundtrip-first-20261105-1636/FINAL.json`
(SHA256 `03d7654968af5b4ec8aaa4957ed706b8637d5e8c5f09fc2477e22af1b3775c6e`)
and `runs/resume-owned-388988e399107f11-01/FINAL.json`
(SHA256 `3cba89fbc148c9dca04a7dabc6b1f00a15069fbf492de9d48056d0fc7a824ee0`).
Cold runtime-only receipt is `runs/runtime-cold-20261105-1647/FINAL.json`
(SHA256 `a583d50d5b32535b5e53fed2ce849370d48039381df9476378a80c77b3d52d39`).
These composite observations establish this one disposable cleanup and runtime
installation, not universal SDK reliability, arbitrary library deletion safety,
or HDAS circuitry/PCB/assembly/budget qualification. Root measured the HDAS file
unchanged and owns the separate final composite receipt. No additional asset
creation/deletion was performed to change the failed helper outcomes.

## Closing the one disposable probe tab

Version1.5.18 adds normal `editor_close_document` / `editor.closeDocument` using
only public `eda.dmt_EditorControl.closeDocument(tabId)`. Installed
api-types.d.ts:1019 and API implementation at character470867 confirm the one
argument and boolean return. **The installed SDK explicitly documents direct
loss of all unsaved data when closing. A prompt is not guaranteed.**

Both daemon and extension reject missing/blank IDs, require byte-exact
`confirmTabId === tabId`, and require `acknowledgeDiscardUnsaved:true`. `.trim()`
is used only to identify blank input, never to normalize the forwarded ID. The
acknowledgement is a caller guard, not an SDK discard flag or permission to close
unrelated documents. No automatic save, force/discard override, close-all,
document switching, retry or deletion is performed by this tool. Native false
and errors remain unchanged.

For the authorized disposable native library probe only: save metadata, actual
source and observed library/asset/tab identifiers first; close that one returned
tab with both confirmations; independently read open tabs to verify absence;
then separately delete the exact probe asset and verify library absence. Save
intended changes explicitly before closing. Never target an HDAS design tab for
this cleanup; the repeated confirmation cannot prove ownership or saved state.

Known `sys_WebSocket.register` missing-external-permission errors produce one
notice per UUID until a successful connection resets it. Normal reconnect retries
remain active; other connection errors do not generate permission toasts. The
extension never changes permissions itself.

Source tests mock the public SDK; the exact native fixture evidence above is a
separate acceptance layer. This post-install documentation update changes no
handler, package, installed profile or native asset. The reviewed1.5.18 package
remains SHA256 `bb08c8a4d4eaf6057074ceaab0a9adc35c6dd0bc6cb2963b38736eaf8651ae1c`.
HDAS schematic/PCB/source graph and hardware qualification remain outside it.

## 2026-12-10 install notes (1.7.0 / 1.7.1, EasyEDA Pro 3.2.166)

- Importing a newer `.eext` over the installed one works once per EasyEDA session.
  A second import in the same session (1.7.0 -> 1.7.1) silently did nothing three
  times: no toast, Extension Manager still showed 1.7.0, the bridge dropped and came
  back as 1.7.0. After a full EasyEDA exit and restart the same file imported at once.
  Rule: cold-restart EasyEDA before every import after the first one in a session.
- Every successful import leaves the extension **disabled**, with a security notice.
  Enable it (Installed -> details -> 已禁用), then check Configuration: 允许外部交互 on,
  自动更新 off. Then compare `extension_runtime_info` buildTag with the package.
- Upgrade order still holds: daemon first (`bridge_restart` loads the rebuilt dist),
  then the `.eext`. A 1.7.x daemon accepted the 1.5.19 extension live.
- `project_open` / `editor_open_document{projectUuid}` returned
  "Failed to open EasyEDA project" for local projects (native `openProject` returns
  false). Open local projects from the Start Page recent list instead.
