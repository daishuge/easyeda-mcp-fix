# Schematic read-state regression, 2026-10-09

Status: source fix verified locally; not built, installed, or activated. No live EasyEDA API, GUI, document change, or process restart was performed by this worker.

## Evidence and diagnosis

The parent observed EasyEDA Pro 3.2.166 with installed extension 1.5.13. A refreshed H1 connectivity query returned empty components/nets and pin queries omitted `net`, while native PADS export contained eleven correct H1-to-U1 connections.

The captured JLCEDA response is `D:/codex/temp/stm32-core-netlist-probe.json`. I parsed its nested `content[0].text` offline with the existing parser: five entries were returned, including `gge2` / `H1` with all eleven nets. H1 pins 1–7 map to U1 pins 1–7; H1 pins 8–11 map to U1 pins 10–13. Thus JSON shape/parsing is not the cause.

The captured component `_availableFields` omitted `uniqueId`. Both failing handlers used `comp.uniqueId` directly: connectivity skipped every component without that field; pin enrichment returned the original pins early. The installed `@jlceda/pro-api-types` SDK exposes `getState_UniqueId()` and `getState_PrimitiveId()`. Getter-backed mock objects reproduce both failures with the original handlers and pass with the patch. Pin number/name access now uses the corresponding public state getters too. Plain-object responses remain supported.

The parent also observed duplicate right-side panels and a subsequent native GUI wire named `$1Nundefined`. Source inspection proves:

- Every request carrying `document` previously called `openDocument` even when its target was already active.
- Connectivity's project-page walk reopened that page and reopened it again on restoration, adding two unnecessary opens on a single-page design.
- Netlist generation ran concurrently with a page walk, allowing native export computation to overlap editor transitions.
- The request path contains no per-request extension bootstrap, `eval`, or script injection; it dispatches to the existing handler. This does not establish how EasyEDA internally executes its API callbacks.

The patch removes unnecessary opens, serialises netlist generation before page transitions, and verifies the actual active document after a necessary switch. The native causes of duplicated panels and `$1Nundefined` remain **unproven**. `openDocument` and/or `getNetlistFile` may have additional internal side effects. Local tests cannot certify that the current native runtime is safe or repair a counter already corrupted in memory.

## Changed files

- `src/extension/document-target.ts`: extracted document selector; no-op for the exact active document, exact suffixed library-tab matching, post-switch identity verification.
- `src/extension/ws-client.ts`: uses that selector in the existing serialised request pipeline.
- `src/extension/handlers/sch-page-walk.ts`: opens/restores only a different page; retains wrong-page checks and failure restoration.
- `src/extension/handlers/sch-primitive-state.ts`: public getter reads with plain-object fallback.
- `src/extension/handlers/sch-document.ts`: getter-backed component identities; finish native netlist export before walking pages.
- `src/extension/handlers/sch-netlist-utils.ts`: getter-backed pin names/numbers.
- `src/extension/handlers/sch-component.ts`: getter-backed identities for template lookup and pin enrichment; all-page reads finish export before walking.
- `tests/sch-read-state.test.ts`: eleven behaviour regressions.
- `package.json`: only appends the new regression file to the existing `test` command; preserves the pre-existing version and other test entries.

The repository was already dirty on entry. All five modified existing extension source files were clean against HEAD `75facf6bd3fe03b3dcd0278aa2a965e0ba186d34` before this work, so that commit preserves their exact baseline. Before-patch Git blob hashes:

| Source | Git blob |
|---|---|
| `ws-client.ts` | `56ddf9837724d0e92ab445fecfc992b0564e3394` |
| `sch-page-walk.ts` | `9a3125489edc192516c7fe70c2ca9e458acdec8c` |
| `sch-document.ts` | `d8d01035de9bbe08b0c58b7f35d0f64fe081a35c` |
| `sch-component.ts` | `6ddd8795056f4daf8b64c1d9db4c797bcc4b7280` |
| `sch-netlist-utils.ts` | `b3815c57850a15d9ba08caa7feb5fa85f77ad7dc` |

`package.json` was already modified; its pre-worker Git blob was `e0db4ed3f2844ebd84c6c2ed8f62e087d8777715`. Reverting this worker's script change means removing only `tests/sch-read-state.test.ts` from that command, not replacing the whole file from HEAD. Pre-existing daemon, library, manufacture, protocol, packaging, and test changes were preserved.

## Verification

Initial tests failed on all four original reproduction cases: two redundant page opens, empty H1, absent BFS neighbours, and missing pin net enrichment. A separate ordering test also failed before native export was serialised.

After the fix, the following command passed **51 tests, zero failures/skips**:

`node --require ts-node/register --test tests/sch-read-state.test.ts tests/sch-netlist-parse.test.ts tests/project-open.test.ts tests/stale-metadata-guards.test.ts tests/plugin-runtime-guards.test.ts tests/sch-wire-persistence.test.ts`

The eleven new cases cover the full H1 eleven-net mapping, unnamed-net BFS, pin enrichment, plain-object fallback, repeated current-document reads, necessary and failed switches, library tabs with identical item UUIDs, restoration after a page-read failure, and export/page-walk sequencing in both consumers.

`npm run typecheck` passed both the MCP and extension TypeScript configurations. Scoped `git diff --check` passed. The captured live netlist was also independently parsed offline and the eleven exact U1/H1 mappings were read back. The full suite and build were not run; no generated/runtime artifacts were replaced.

## Later activation and native verification

1. Preserve the latest known-good design through the current authorised GUI workflow before any runtime change. Do not use the questionable live read path merely to collect another probe on the working board.
2. Review the existing dirty changes together with this patch. Source/package version is currently 1.5.14; the parent's measured installed version is 1.5.13. Ensure the new extension version differs from the installed version. Same-version imports are documented as ignored.
3. Run `npm run build` only during the later activation step. It replaces `dist/` and produces `build/dist/easyeda-agent-mcp-server_v<version>.eext`. Install the new `.eext` via the normal extension workflow. A bridge-only restart does not reload the installed extension.
4. Verify the actual loaded version and target identity after activation. First replay on a disposable project, comparing a direct GUI baseline, repeated already-active-page reads, and a later GUI wire operation. Verify panel count, sequential native IDs, netlist/pin results, and saved source; do not use the working STM32 design as the first corruption experiment.
5. If same-page requests still duplicate panels or break native counters despite zero redundant opens, investigate EasyEDA's native API implementation separately. Keep the distinction between this local fix and a proven runtime recovery.

Relevant live source authority: installed SDK `node_modules/@jlceda/pro-api-types/index.d.ts`, `src/extension/ws-client.ts`, `src/extension/handlers/sch-page-walk.ts`, and the repository installation notes in `README.md`. No upstream/native runtime diagnosis is claimed without the later controlled replay.
