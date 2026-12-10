# Cameron EasyEDA MCP

Maintained local extension fork: UUID `c875c7010e3047cab0e33fcf3fa6451f`, version
1.7.1 (our 1.5.19 fork merged with upstream `sheares/easyeda-mcp-fix` 1.6.9). This distinct identity isolates normal installation from malformed
storage left under the historical upstream UUID; it does not edit or repair that database.

Bug-fix fork of the EasyEDA Pro MCP bridge. Resolves silent BOM wipes, dead
copper to SMD pads, five-minute netlist hangs, stale library overrides and
extension/daemon version drift, hardened on real projects.

Base: [`javawizard/easyeda-agent-mcp-server`](https://github.com/javawizard/easyeda-agent-mcp-server)
(itself a fork of [`QuincySx/easyeda-agent-mcp-server`](https://github.com/QuincySx/easyeda-agent-mcp-server)).

## Why this fork exists

The upstream `easyeda-agent-mcp-server` extension bridges Claude Code (and
other MCP clients) to EasyEDA Pro, exposing the internal `eda.*` API as ~98
MCP tools. Excellent design in the small, but during Splitflap Controller
Board 3 bring-up (June 2026) and later vibe-micro development exposed bugs that turned
day-to-day workflows into data-loss risks:

- A single `sch_modify_component` call on any parameter (just `x`, say)
  silently wiped `supplierId` and blanked every field of `otherProperty`.
  Twenty-four components lost their BOM lines in one batch before the
  pattern was noticed. The schematic looked correct in the canvas.
- The Board 3 PCB layout passed clearance DRC, and the canvas rendered
  cleanly, but every API-drawn track was electrically dead to its SMD
  pads. Only a No-Connection check surfaced it.
- Every read that needed pin-to-net data hung about five minutes, then
  rejected with nothing. Neither cache nor higher timeouts helped.

Each turned out to have a specific root cause, not just a slow API, so the
fixes below are deterministic rather than workarounds. The original six were
live-verified against Splitflap Board 3 taken to fab; the v1.5.2-v1.5.3 runtime
fixes were verified in EasyEDA Pro 3.2.166 against vibe-micro P1.

## What's fixed

| # | Symptom on upstream | Root cause | Fix in this fork |
|---|---|---|---|
| 1 | `sch_modify_component` on any parameter silently overwrites `supplierId` with the raw symbol filename and blanks `otherProperty` (Value, LCSC part, tolerance, voltage, datasheet). BOM broken. | Modify re-serialises the component from the symbol, losing metadata. | Snapshot the component via `sch_PrimitiveComponent.get` before write, merge `supplierId`, `otherProperty`, `manufacturer`, `manufacturerId`, `supplier`, `uniqueId` around the caller's property (`preserveMetadataOnModify`, `sch-component.ts`). |
| 2 | `sch_get_all_components allSchematicPages:true` still returns only the active page. | The flag is forwarded to `eda.sch_PrimitiveComponent.getAll`, which ignores it. | Fan out per-page via `dmt_Schematic.getAllSchematicPagesInfo` + `openDocument`. Landing page verified, original active page restored in `finally`, unhandled-rejection safe. |
| 3 | `sch_get_netlist` and every read that needs pin-to-net (connectivity queries, `={...}` template resolution) hangs ~5 min then rejects empty. | Calls `@deprecated eda.sch_Netlist.getNetlist(JLCEDA)`. The deprecated path triggers a blocking JLC reconciliation that never resolves headlessly, even though DRC and File → Export Netlist finish in ~1 s on the same project. | Route through `sch_ManufactureData.getNetlistFile('netlist', JLCEDA_PRO)` (measured 766 ms vs 300 000 ms failure). New parser for the v2.0.0 `{version, components:{uid:{props, pinInfoMap}}}` shape; legacy flat shape kept for the deprecated fallback. Unconnected pins are omitted so they cannot read as a shared net. |
| 4 | API-drawn tracks and arcs are electrically dead to their SMD pads. Clearance DRC passes; only a No-Connection check surfaces it. | EasyEDA stores the `layer` param verbatim (`"TopLayer"`); native SMD pads use numeric `layerId:1`; EasyEDA's connectivity test uses loose `==` so `"TopLayer" == 1` is false. | Central `layer` name → numeric `EPCB_LayerId` conversion on every `pcb.*` write path (`ws-client.ts` dispatch). Names or numbers both accepted. Unknown names throw. Covers line, arc, polyline, pour, fill, region, pad and `pcb_move_component`'s target-layer flip. |
| 5 | `pcb_create_polyline_track` rejects every call as `Invalid polygon data`. Multi-corner routes have to be built from N individual `pcb_create_track` segments. | Handler passes a raw array where `pcb_PrimitivePolyline.create` expects an `IPCB_Polygon`; the fork's own tool documentation had the L-mode source order wrong (leading `L` token). | Handler wraps input via `pcb_MathPolygon.createPolygon`. Ergonomic `[{x, y}, ...]` point arrays now work. Source order corrected to `x1 y1 L x2 y2 ...` per `TPCB_PolygonSourceArray` JSDoc; pour/fill/region tool descriptions fixed too. |
| 6 | Schematic-editing library computes pin world coordinates wrongly for mirrored components (`flip=1`). Downstream `addNetport` / `addSeriesResistor` / `addPowerSymbol` write at those wrong coordinates. | `schematic-reader.ts` pin resolution never consulted `comp.flip`. | Mirror about local Y before rotate (matching the verified `geometry.ts` convention), plus pin-angle flip (`θ → 180 − θ`, normalised to `[0, 360)`). Regression coverage in `tests/schematic-reader-flip.test.ts`. |
| 7 | `sch_create_net_flag` / `sch_create_net_port` fails before placement with `获取器件详情失败`. | The extension pushed hard-coded library UUIDs on every call; those UUIDs had gone stale. | Use EasyEDA's current default device when no override is requested. An explicit stale override now degrades to the default and returns a warning instead of aborting placement. |
| 8 | A newly created schematic component looks normal but is absent from connectivity, DRC and BOM. | EasyEDA may return it with an empty `uniqueId`, which the netlist engine silently ignores. | Allocate the next document-local `ggeN` ID immediately after creation through the metadata-preserving modify path. |
| 9 | Optional library lookups that find nothing fail MCP response validation instead of returning “not found”. | `JSON.stringify(undefined)` produces `undefined`, leaving a text content block without its required `text` field. | The extension transmits an explicit `null`; the daemon also normalises every handler result at the MCP boundary as defence in depth. |
| 10 | Source changes appear rebuilt, but EasyEDA keeps executing an old extension bundle. | Restarting the bridge daemon reloads only daemon code; the installed `.eext` is stored separately in EasyEDA's IndexedDB. An index version alone does not prove the executing entry bytes. | `extension_runtime_info` reads embedded UUID/version/buildTag and the actual handler registry from the executing extension; compare against the package receipt after normal installation and cold restart. |
| 11 | Importing an extension update can abort with browser `InvalidAccessError` for close code `0`. | EasyEDA 3.2.166 forwards an omitted close code as numeric zero, which the browser WebSocket API rejects. | Every extension shutdown/reconnect path now sends normal close code `1000` and a non-empty reason. |
| 12 | Bridge tests fail whenever the real daemon is running on Windows. | Tests set a temporary state directory, but the Windows transport still used the single production named pipe. | `EDA_BRIDGE_SOCKET_PATH` allows a unique per-test pipe; POSIX-only socket-file inode tests are skipped on Windows. |
| 13 | Changing only a schematic part's designator can silently change its rotation (observed `270 → 90`); `sch_modify_component` misleadingly accepts net ports and then fails inside the SDK. | `PrimitiveComponent.modify()` reserializes omitted placement fields, while EasyEDA only permits this modify API for `componentType=part`. | Snapshot and merge placement/display fields in both daemon and extension. The daemon guard protects live sessions during `.eext` version skew. Net ports/flags now fail early with a delete-and-recreate recovery path. |
| 14 | EasyEDA Pro 3.2.166 standalone rejects legacy `.epro` imports for both new and existing projects, despite accepting the archive at the API boundary. | The runtime's current importer expects `.epro2` for the proven existing-project path; failing calls previously surfaced only a generic import error. | Keep attempting `.epro` unchanged for forward compatibility, but when that exact runtime call fails, append an actionable `.epro2` recovery path. `.epro2` failures and local file errors remain untouched. |
| 15 | `sch_modify_wire` reports success and its wrapper readback looks changed, but save/reopen restores the old path. | The SDK wrapper flattened child `LINE` records into `line`, while `modify()` failed to persist split/grown/shrunk runtime children. | Rewrite the owning runtime `WIRE`/`LINE` source transactionally, preserve style and blank `NET` metadata, verify geometry/NET/style from immediate source readback, and restore the exact preimage if verification fails. |
| 16 | Source-level `POUR` records load and save, but their copper fill can remain stale or empty, so connectivity and DRC disagree with the declared plane. | EasyEDA stores the editable pour boundary and the generated `POURED` fill as separate runtime primitives; loading source does not force a native rebuild. | `pcb_rebuild_pours` finds the target document's pours, calls the native rebuild path, and reports requested/rebuilt/empty/failed counts. The vibe-micro T11 acceptance rebuilt four of four pours with zero empty or failed fills. |
| 17 | The Windows bridge daemon disappears roughly five seconds after a client connects, or a second launch silently replaces the production named pipe. | Windows named pipes do not have stable POSIX inode semantics, and binding a new pipe name does not provide the Unix-domain-socket singleton guarantee. | Skip inode monitoring for named pipes and use a PID/liveness singleton gate before binding on Windows. The full bridge suite now passes with the production daemon running: 140 tests, 138 pass, 0 fail, two POSIX-only skips. |
| 18 | Extension Manager shows 1.5.16 while the runtime still reports 1.5.13 and lacks new handlers. | Measured historical package/file rows lacked the `uuid` index field. Native uninstall queries that field and misses the orphan rows; native import writes the new version index before `add` encounters the old package key. | Use a clearly identified local fork UUID through the normal installer, keep the historical extension inactive, and verify executing identity/build/capabilities. No private database writer or broad cache purge is used. |
| 19 | Any local process that binds port 16168 during a reconnect gap can pose as the daemon, and the extension used to hand it the raw token. | The C4 challenge was one-way: the extension proved itself, the daemon never did. | Mutual hmac-v1 (upstream D1, 1.6.0-1.6.2): per-connection nonces, HMAC answers in both directions, the raw token never crosses the wire. The extension refuses every request until the daemon's `auth.ok` verifies (15 s window; a late valid `auth.ok` still upgrades the verdict). The token path is shape-validated before the extension reads it. |
| 20 | EasyEDA Pro 3.2.206 refuses every request after a 15 s silence. | Its sandbox has `crypto.getRandomValues` but no `crypto.subtle`, so the HMAC answer threw and was never sent. | Pure SHA-256/HMAC fallback when `crypto.subtle` is missing (upstream 1.6.7); `crypto.subtle` is still used where it exists, so 3.2.166 is unaffected. A failure to build the answer is logged and answered as an unreadable token instead of timing out. |
| 21 | A request could run against the wrong PCB when a document switch silently failed; a wedged call could block the tab or answer a request the daemon had already timed out. | `openDocument` can fail without throwing; a force-released queue slot's late task still ran. | Our exact-identity `switchToDocument` plus upstream's per-request active-document check (Q1); abandoned force-released slots stop all further `eda.*` calls and responses; nonce-prefixed request ids across daemon restarts; in-place `bridge.log` rotation. |
| 22 | Three-layer version drift was invisible. | No layer reported its version. | `server_info` reports `daemonVersion`, each instance's `extensionUuid`, `extensionVersion` and EasyEDA `editorVersion`, plus `versionMismatch`; the daemon logs a warning on mismatch. `extension_runtime_info` still gives the authoritative buildTag. |
| 23 | Default Gerber/ODB++ exports left out PLANE inner layers and used-but-hidden layers. | The fork's default set matched visible runtime types only. | Union of both fixes: runtime and document type spellings, PLANE, hidden-but-used layers, and the outline by id 11 or by name (`fab-layers.ts`). |
| 24 | Region `ruleType`, via `viaType` and fill `fillMode` names were stored verbatim (regions saved an empty rule); fill/region replies echoed values EasyEDA did not keep. | Same dead-string bug as #4, for other enums; the SDK reply is the request, not the stored primitive. | Names convert to the numeric enum (unknown layer or enum names are plain errors); fill and region results are read back from the board with a `notApplied` list. |
| 25 | A malformed rule configuration could corrupt EasyEDA's rule-config preference and hang Design Rules in every project. | `saveRuleConfiguration` accepts hand-built objects and fails half-way. | Structural guard on `save` and `overwrite_current` (empty categories/groups and rule sets without `editName` refused, `{config,name}` unwrapped); a failed write checks the stored list and returns repair steps. |
| 26 | Bulk supplier swaps silently missed templated fields and had no backup; a forced netlist refresh could return the pre-edit fetch. | Matching used raw `={...}` values; the in-flight netlist promise was shared regardless of edits. | Swaps match resolved values (raw values are still what is written), snapshot the document or project first, and keep our different-Value guard. Netlist fetches carry a generation counter. Connectivity pin sweeps run at most 12 at a time. |
| 27 | `sch_create_component` with `rotation: 270` reports 270 but the part is stored at 90 on EasyEDA Pro 3.2.166. | The create call echoes the request; the post-create `uniqueId` write then re-wrote the wrong snapshot rotation. | The `uniqueId` write carries the requested x/y/rotation/mirror, the part is read back after create, one corrective modify is attempted, and any remaining mismatch is returned as a warning. Live-verified 2026-12-10 on 3.2.166 (v1.7.1). |

The original six were live-verified on Splitflap Controller Board 3: DRC returns zero,
connectivity queries return real nets in under a second, and the numeric
layer id is round-tripped through `pcb_get_primitives_by_id`. The v1.5.2-v1.5.5
runtime was separately proven by `server_info`, real create/delete GND flag
probes on vibe-micro P1, a designator-only rotation-preservation probe, native
four-pour rebuild, and saved-source readback with no probe residue.

## Not fixed (yet)

Deliberate limits, kept honest:

- **Sheet-locked modify.** `sch_modify_component`'s `document` param does
  not reassign a primitive across schematic pages; empirically confirmed
  by trying it and catching the underlying `undefined.getState_ComponentType`.
  Cross-page moves still require manual UI Cut, switch page, Paste.

## Security audit

[`AUDIT.md`](docs/dev-notes/AUDIT.md) documents the whole codebase across the three layers
(MCP server, bridge daemon, EDA Pro extension) with severity ratings.
Seven criticals were identified; all seven are resolved on this branch.

C4 (WebSocket authentication) is a mutual HMAC challenge-response
(hmac-v1, upstream 1.6.0): the daemon writes a per-run random token (mode
0600, inside its 0700 state dir, `~/.easyeda-mcp/ws-token`) and challenges
every connection with a fresh nonce. The extension reads the token itself
(path shape validated), answers with an HMAC over the nonces, and the
daemon proves its own token knowledge back with a domain-separated HMAC
the extension verifies. The raw token never crosses the wire. A wrong
answer always closes the socket. No new secret or state file is involved:
it is the same `ws-token` file the 1.5.x daemon already wrote.

When the extension can read the token, it refuses every request from a
daemon that has not proven itself (failed `auth.ok`, none within 15 s, or a
peer without hmac-v1), with a clear error per call and one toast. A
connection that cannot read the token (browser web app, or the external
interaction permission off) has nothing to check and is still accepted on
Origin trust. Set `EDA_WS_AUTH=require` in the daemon's environment to
refuse those too.

Upgrade order for 1.5.x to 1.7.0: the 1.7.0 daemon still accepts the
legacy raw-token answer of a 1.5.x extension, but a 1.7.0 extension refuses
all requests from a 1.5.x daemon. Rebuild, stop the old daemon (or call
`bridge_restart` from a client running the new build), then import the
1.7.0 `.eext`, and confirm with `server_info` (`versionMismatch:false`) and
`extension_runtime_info`.

Upstream's QA reports, audit and handover notes live in
[`docs/dev-notes/`](docs/dev-notes/); the newcomer
[student guide](docs/student-guide.md) and [`CLAUDE.md`](CLAUDE.md) are
upstream's and describe the upstream package name and UUID, not this fork's.

### Environment variables

All knobs are daemon/server side; the extension has no environment access.

| Variable | Default | Purpose |
|---|---|---|
| `EDA_BRIDGE_STATE_DIR` | `~/.easyeda-mcp` | State dir (socket, pid file, ws-token, bridge.log) |
| `EDA_BRIDGE_SOCKET_PATH` | unset | Exact socket path or pipe name; overrides everything (per-test isolation). On Windows the default state dir keeps the pre-1.7 pipe `\\.\pipe\easyeda-bridge`; any other state dir gets `\\.\pipe\easyeda-mcp-bridge-<hash of the dir>` |
| `EDA_WS_PORT` | `16168` | Daemon WS port. The extension always dials 16168, so changing this strands it: test use only |
| `EDA_WS_AUTH` | unset | `require` refuses WS connections that do not prove token knowledge |
| `EDA_WS_ALLOW_ALL_ORIGINS` | unset | `1` disables the WS Origin allowlist. Debugging only; the daemon logs a warning and `server_info` reports it |
| `EDA_BRIDGE_IDLE_EXIT_SEC` | `5` | Daemon exits this many seconds after the last MCP client disconnects |
| `EDA_REQUEST_TIMEOUT_MS` | `45000` | Per-RPC extension timeout; the MCP proxy's call timeout derives from it. `EASYEDA_REQUEST_TIMEOUT_MS` is an accepted alias |
| `EDA_BACKUP_DIR` | `~/.easyeda-mcp-backup` | Git-tracked backup repo for destructive operations |

### pcb-lint

[`skills/pcb-lint/`](skills/pcb-lint/) (from upstream) is a Claude Code skill
that runs schematic and PCB design-hygiene checks through this bridge and
writes a scored report. See its [README](skills/pcb-lint/README.md).

## Install

```bash
git clone https://github.com/sheares/easyeda-mcp-fix.git
cd easyeda-mcp-fix
npm install
npm test              # serial by default; see the focused memory-limited command below
npm run build         # produces build/dist/cameron-easyeda-mcp_v1.7.1.eext
npm run smoke         # after a build: starts the bundled server and a temp-dir bridge
```

Then in EasyEDA Pro:

1. Disable or uninstall the historical `EasyEDA Agent` UUID
   `0d3d35b927d9451ba42c527576079161` through the normal Extension Manager.
   Do not edit IndexedDB or installed application files.
2. Open **Advanced → Extension Manager → Import**, select the reviewed local
   `.eext` from `build/dist/`, and confirm **Cameron EasyEDA MCP** has the exact
   new UUID/version above. Keep only the intended local fork active.
3. Enable **Allow interactive with external** for this trusted local fork.
   The installed desktop SDK requires it for `sys_WebSocket.register`; without
   it the bridge cannot connect. Header-menu visibility is optional. Leave
   marketplace **Auto update** off for this maintained local package.
4. Read `extension_runtime_info` through a fresh normal MCP client. Require the
   expected UUID/version and package-receipt buildTag, plus
   `lib.footprint.create`, `lib.footprint.delete`, `editor.closeDocument`, `extension.runtimeInfo`
   and `pcb.pour.rebuild` in `supportedMethods`. An old extension must return `Unknown method`.
5. After protecting open project work, cold restart EasyEDA and repeat the same
   runtime check. A successful build or version label alone is not acceptance.

Point your MCP client (Claude Code or otherwise) at the
Node entry `dist/mcp-server/index.js`. The bridge
daemon is spawned automatically on first tool call and listens on
`127.0.0.1:16168`.

The inspected native importer does not have a same-version no-op gate: it
unloads/deletes the previous UUID then adds the index/package/files. Malformed
orphan rows can make that non-atomic sequence fail partway through. Normal
numeric version comparison does not explain a 1.5.16→1.5.13 downgrade; no such
auto-update cause is assumed. `bridge_restart` reloads only
`dist/bridge-daemon`; it never reloads the installed `.eext` bundle. See
[the measured storage failure and local-fork procedure](docs/local-fork-runtime-repair-20261105.md).
Version1.5.19 permits the five existing public pad operations in PCB and footprint editors; see [the exact gate, mask parameters and persistence checks](docs/footprint-pad-public-sdk-20261105.md).

For memory-limited hosts, run tests serially with a bounded Node heap:

```powershell
$env:NODE_OPTIONS = '--max-old-space-size=384'
node --require ts-node/register --test --test-concurrency=1 tests/plugin-runtime-guards.test.ts tests/lib-footprint-create.test.ts tests/sch-drc-details.test.ts tests/local-fork-runtime.test.ts tests/editor-close-document.test.ts
```

For disposable library probe cleanup, save actual metadata/source first, close
only its observed tab with `editor_close_document` (exact `confirmTabId` and
`acknowledgeDiscardUnsaved:true`), then separately delete the exact confirmed
asset UUID and verify absence. **The public close SDK directly discards unsaved
data.** The tool does not save, close all tabs, or supply force/discard overrides;
never use an HDAS design tab as a cleanup probe.

The 2026-11-05 native fixture test verified installation after cold restart and
completed one disposable create/read/source-backup/close/delete cleanup using
independent absence evidence. Project lookup namespaces differ from metadata
owners, delete uses the case-sensitive `Project` alias in this installed SDK,
and true deletion can precede backend completion. The original helper STOP
receipts remain unchanged; [the measured SDK behavior and acceptance limits](docs/local-fork-runtime-repair-20261105.md#project-namespace-and-metadata-owner-are-different)
document the full evidence and why a generic get error is not absence proof.

## Provenance

- Base: `javawizard/easyeda-agent-mcp-server` at commit `3b8f2e5` (the
  extended fork with per-request `document` param dispatch already
  threaded through `ws-client.ts`).
- Original: `QuincySx/easyeda-agent-mcp-server`.
- MIT licence, inherited. See [`LICENSE`](LICENSE).

---

## What's inside

```
src/
  mcp-server/    the MCP server (TypeScript, stdio transport)
  bridge-daemon/ the WebSocket bridge between MCP server and extension
  extension/     the EasyEDA Pro extension (.eext), incl. bug-fix handlers
  lib/           schematic editing library (start at src/lib/README.md)
docs/            .esch / .epcb / .epro file format reference
examples/        working examples using the editing library
tests/           node --test suites (ts-node) + smoke-bundle.js
skills/pcb-lint/ Claude Code board-check skill (upstream)
docs/dev-notes/  upstream audit, QA reports and handover notes
```

## Two distinct pieces

### 1. The MCP server + extension

A pair of programs connected over WebSocket:

- The **MCP server** runs as a stdio process spawned by an MCP client. It
  exposes EasyEDA operations as MCP tools.
- The **`.eext` extension** runs inside EasyEDA Pro (browser or desktop).
  It connects to the MCP server's WebSocket and dispatches API calls to
  EasyEDA Pro's internal `eda.*` namespace.

The server exposes ~98 tools covering schematic primitives, PCB
primitives, libraries, manufacture exports, DRC and document I/O.
Multiple EasyEDA Pro instances can share one daemon; every tool takes an
optional `instance_id` and `document` param for cross-tab routing.

Two tool families are worth calling out for high-throughput workflows:

- **`document_get_source` / `document_set_source`** read and write the
  entire document as a string in EasyEDA's internal NDJSON format.
- **`document_save_to_file` / `document_load_from_file`** do the same via
  local files (avoids MCP payload size limits).
- **`project_export_file` / `project_import_file`** read and write
  entire `.epro` / `.epro2` projects as ZIP archives. Some standalone
  runtimes reject legacy `.epro` imports; the import error then explains the
  `.epro2` existing-project recovery path without pre-emptively blocking
  `.epro` on runtimes that still accept it.
- **`project_open`** opens a project by UUID through EasyEDA's project-level
  API, which is useful for replacing a stale editor view after an import.
  `editor_open_document` also accepts an optional `projectUuid` to open the
  project first when an MCP client still has an older cached tool list.
- **`sch_export_bom`** returns the schematic-side BOM as parsed rows
  (the source of truth for supplier metadata), handy for verifying BOM
  integrity after batch edits.
- **`sch_swap_supplier_part`** does a filter-and-replace on supplier
  metadata across matched components in one call, reusing the bug-1
  metadata guard so nothing else is wiped; supports `dryRun` for a
  preview before the real swap.

### 2. The schematic editing library

`src/lib/` is an in-tree TypeScript library for editing EasyEDA Pro
schematics by manipulating the raw NDJSON format directly. It exists
because EasyEDA's per-operation API is too slow for bulk edits; the
library lets you pull the document source, modify it locally, and push it
back in a single round trip.

Its Zod schemas ARE wired into the MCP tools: `document_set_source` and
`document_load_from_file` uploads are validated against them (strict by
default), and `document_validate` exposes the check directly (see
`src/bridge-daemon/tools/schema-tools.ts`). The writer API itself is not
exposed as MCP tools (intentional); the intended workflow:

```
1. project_export_file → /tmp/myproject.epro
2. unzip /tmp/myproject.epro -d /tmp/myproject/
3. ts-node a script that uses loadSchematic + SchematicWriter
4. document_load_from_file → push the result back into EasyEDA
```

Read `src/lib/README.md` for the API tour and gotchas.
Run `examples/add-fpga-config-resistors.ts` to see it in action.

## Building

```bash
npm install
npm run typecheck    # type-check both server and extension
npm run compile      # build to dist/
npm run build        # build + package extension into .eext file
npm test             # run the full test suite
npm start            # run the MCP server (usually launched by an MCP client)
```

## File format reference

[`docs/schematic-format.md`](docs/schematic-format.md) documents the
`.esch` schematic format: coordinate system (math coordinates: `+X`
right, `+Y` up, CCW rotation), element line formats (`COMPONENT`,
`ATTR`, `WIRE`, `PIN`, `FONTSTYLE`, `HEAD`), the netport recipe, and
the gotchas discovered the hard way (junction wires required at
component-to-component connections, every component needs a non-empty
`Unique ID`, some components resolve their symbol via `project.json`
rather than a `Symbol` ATTR).
