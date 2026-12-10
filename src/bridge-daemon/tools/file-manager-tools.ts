import { z } from 'zod';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type { ToolDef, ToolContext } from '../types';
import { withInstanceParam, withDocumentParam } from './query-params';
import { backupDocument, backupProject, formatBackupSummary, type BackupResult } from '../backup';
import { validateByDocType, type DocumentContext } from './schema-tools';
import type { ValidationReport } from '../../lib/schema';
import * as ANN from './annotations';

/**
 * Fast-batch-edit workflow (when surfaced to agents):
 *
 *   1. Export one document or the whole project to a local file.
 *   2. Edit the raw NDJSON / .epro contents directly on disk — far faster than many
 *      small per-primitive MCP calls.
 *   3. Re-upload the modified file with document_load_from_file / project_import_file.
 *
 * Every destructive upload (document_set_source, document_load_from_file, and
 * project_import_file with existingProjectUuid) is automatically backed up to a
 * local git-tracked repo first. The response includes `backup.sha` so you can
 * reference the pre-edit state if something goes wrong. Backup repo defaults to
 * ~/.easyeda-mcp-backup (override with the EDA_BACKUP_DIR env var).
 *
 * Validation: document_set_source and document_load_from_file accept an optional
 * `validate` parameter ('off' | 'warn' | 'strict', default 'strict'). Validation
 * runs for schematic and PCB documents (documentType 1 and 3); other types skip
 * with a status. EasyEDA Pro 3 {header}||{body} sources get a structural check. In 'strict' (default), any validation issue aborts the upload. In
 * 'warn', only schema-invalid known-tag lines and JSON parse errors abort
 * (these are almost always writer bugs); unknown-tag shapes pass through with a
 * log to the discovery file. Validation happens before backup; if validation
 * aborts, no backup is taken and EasyEDA is untouched.
 *
 * Download-side validation: document_get_source, document_save_to_file, and
 * document_validate run in 'warn' mode on the EasyEDA output. Rationale: what
 * EasyEDA emits is by definition correct; a mismatch means our schema is
 * missing coverage, not that the data is bad. Unknowns feed the discovery log;
 * invalids surface in the response so we can fix the schema.
 */

const WORKFLOW_HINT = `\n\nFAST-BATCH WORKFLOW: for making many changes at once, it is much faster to export \
the document or project (document_save_to_file / project_export_file), edit the raw \
source on disk, then re-upload (document_load_from_file / project_import_file) than \
to issue many small per-primitive MCP calls. Formats differ: on EasyEDA Pro 3, \
document_save_to_file returns {header}||{body} lines, while the .epro from \
project_export_file holds newline-delimited JSON arrays, which is what the src/lib \
editing library reads. Every destructive upload is \
auto-backed-up to a local git repo first — the response includes a backup SHA you can \
use to find the prior state if the edit goes wrong. Upload tools accept validate='off'\
|'warn'|'strict' (default 'strict') which runs the Zod schema on the new source — see\
 document_validate for standalone validation.`;

const ValidateMode = z.enum(['off', 'warn', 'strict']);
type ValidateMode = z.infer<typeof ValidateMode>;
const UPLOAD_VALIDATE_DEFAULT: ValidateMode = 'strict';

function legacyEproImportError(error: unknown, existingProjectUuid?: string): Error {
	const originalMessage = error instanceof Error ? error.message : String(error);
	const recovery = existingProjectUuid
		? 'Prepare or export the archive as .epro2, then retry project_import_file with the same existingProjectUuid.'
		: 'Create an empty target project, prepare or export the archive as .epro2, then retry project_import_file with that project\'s existingProjectUuid.';
	const message = `${originalMessage}\n\nLegacy .epro import was rejected by this EasyEDA Pro runtime. `
		+ 'Some standalone runtimes (confirmed in EasyEDA Pro 3.2.166) reject legacy .epro archives '
		+ `while accepting .epro2 for existing-project imports. ${recovery}`;
	const wrapped = new Error(message, { cause: error });
	if (error instanceof Error) wrapped.name = error.name;
	return wrapped;
}


/** Returns an abort reason string if validation should block the upload, else null. */
function abortReason(mode: ValidateMode, report: ValidationReport): string | null {
	if (mode === 'off' || report.skipped) return null;
	if (report.invalidCount > 0) {
		return `validation aborted: ${report.invalidCount} invalid line(s). First: ${
			report.samples.invalid[0]?.reason ?? '(no detail)'
		}`;
	}
	if (mode === 'strict' && report.unknownTagCount > 0) {
		const tags = [...new Set(report.samples.unknownTags.map((u) => u.tag))].join(', ');
		return `validation aborted (strict): ${report.unknownTagCount} unknown-tag line(s). Tags: ${tags}`;
	}
	return null;
}

/**
 * Fetch the current document's identity context via getDocumentSource so we
 * can drive doc-type gating. Returns the source alongside context.
 */
async function fetchCurrentSourceAndContext(
	ctx: ToolContext,
	params: { instance_id?: string; document: string },
): Promise<{ source: string; context: DocumentContext }> {
	const result = await ctx.sendToExtension('fileManager.getDocumentSource', params) as {
		source: string;
		context?: DocumentContext;
	};
	return { source: result.source, context: result.context ?? {} };
}

export function fileManagerTools(ctx: ToolContext): ToolDef[] {
	return [
		{
			name: 'pcb_create_document',
			annotations: ANN.WRITE_CREATE,
			description: `Create an empty PCB document in the currently open EasyEDA project.
Omit boardName to create a detached staging PCB. This is useful for verifying
schematic-to-PCB import without mutating an existing board. Returns the PCB UUID.`,
			inputShape: withInstanceParam({
				boardName: z.string().min(1).optional().describe('Optional board name to attach the PCB to'),
				pcbName: z.string().min(1).optional().describe('Optional PCB document name'),
			}),
			handler: async ({ instance_id, ...rest }) => {
				const result = await ctx.sendToExtension('pcb.createDocument', { instance_id, ...rest });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},
		{
			name: 'pcb_delete_document',
			annotations: ANN.DESTRUCTIVE,
			description: 'Delete a PCB document by UUID. Intended for cleaning up detached staging PCBs created by pcb_create_document.',
			inputShape: withInstanceParam({
				pcbUuid: z.string().min(1).describe('PCB document UUID to delete'),
			}),
			handler: async ({ instance_id, ...rest }) => {
				const result = await ctx.sendToExtension('pcb.deleteDocument', { instance_id, ...rest });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},
		{
			name: 'schematic_delete_document',
			annotations: ANN.DESTRUCTIVE,
			description: `Permanently delete one detached EasyEDA schematic document by UUID.
Both UUID fields must match exactly. Use this only after project_get_structure confirms
the schematic is detached and is an unwanted duplicate.`,
			inputShape: withInstanceParam({
				schematicUuid: z.string().min(1).describe('Exact detached schematic UUID to delete'),
				confirmSchematicUuid: z.string().min(1).describe('Repeat the exact schematic UUID as confirmation'),
			}),
			handler: async ({ instance_id, schematicUuid, confirmSchematicUuid }) => {
				if (schematicUuid !== confirmSchematicUuid) {
					throw new Error('Schematic deletion confirmation must exactly match schematicUuid');
				}
				const result = await ctx.sendToExtension('schematic.deleteDocument', {
					instance_id,
					schematicUuid,
					confirmSchematicUuid,
				});
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},
		{
			name: 'project_delete_board',
			annotations: ANN.DESTRUCTIVE,
			description: `Permanently delete one EasyEDA board association by exact board name.
EasyEDA Pro may leave the board's schematic and PCB as detached documents; always re-read
project_get_structure and explicitly remove only confirmed duplicates. Both name fields must match exactly.`,
			inputShape: withInstanceParam({
				boardName: z.string().min(1).describe('Exact EasyEDA board name to delete'),
				confirmBoardName: z.string().min(1).describe('Repeat the exact board name as a destructive-action confirmation'),
			}),
			handler: async ({ instance_id, boardName, confirmBoardName }) => {
				if (boardName !== confirmBoardName) {
					throw new Error('Board deletion confirmation must exactly match boardName');
				}
				const result = await ctx.sendToExtension('project.deleteBoard', {
					instance_id,
					boardName,
					confirmBoardName,
				});
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},
		{
			name: 'project_delete_detached_schematic',
			annotations: ANN.DESTRUCTIVE,
			description: `Delete one confirmed detached schematic and its explicitly listed pages.
Use project_get_structure first. The schematic UUID and ordered page UUID list must each
be repeated exactly; this tool is intended only for cleanup of a known duplicate.`,
			inputShape: withInstanceParam({
				schematicUuid: z.string().min(1).describe('Exact detached schematic UUID'),
				confirmSchematicUuid: z.string().min(1).describe('Repeat the exact schematic UUID'),
				pageUuids: z.array(z.string().min(1)).describe('Exact schematic page UUIDs to delete first'),
				confirmPageUuids: z.array(z.string().min(1)).describe('Repeat pageUuids in the same order'),
			}),
			handler: async ({ instance_id, ...rest }) => {
				const params = rest as {
					schematicUuid: string;
					confirmSchematicUuid: string;
					pageUuids: string[];
					confirmPageUuids: string[];
				};
				if (params.schematicUuid !== params.confirmSchematicUuid) {
					throw new Error('Detached schematic deletion confirmation must exactly match schematicUuid');
				}
				if (JSON.stringify(params.pageUuids) !== JSON.stringify(params.confirmPageUuids)) {
					throw new Error('Detached schematic page confirmations must exactly match pageUuids in the same order');
				}
				const result = await ctx.sendToExtension('project.deleteDetachedSchematic', { instance_id, ...params });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},
		{
			name: 'project_delete_detached_pcb',
			annotations: ANN.DESTRUCTIVE,
			description: `Delete one confirmed detached PCB document by UUID.
Use project_get_structure first. Both UUID fields must match exactly; this tool is
intended only for cleanup of a known duplicate.`,
			inputShape: withInstanceParam({
				pcbUuid: z.string().min(1).describe('Exact detached PCB UUID'),
				confirmPcbUuid: z.string().min(1).describe('Repeat the exact PCB UUID'),
			}),
			handler: async ({ instance_id, pcbUuid, confirmPcbUuid }) => {
				if (pcbUuid !== confirmPcbUuid) {
					throw new Error('Detached PCB deletion confirmation must exactly match pcbUuid');
				}
				const result = await ctx.sendToExtension('project.deleteDetachedPcb', {
					instance_id,
					pcbUuid,
					confirmPcbUuid,
				});
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},
		{
			name: 'project_create',
			annotations: ANN.WRITE_CREATE,
			description: `Create an empty EasyEDA Pro project and return its UUID.
Use this when a safe staging target is required before importing a project archive.
The project name must contain only letters, digits, and hyphens and must be unique.`,
			inputShape: withInstanceParam({
				projectFriendlyName: z.string().min(1).describe('User-facing project name'),
				projectName: z.string().regex(/^[A-Za-z0-9-]+$/).optional().describe(
					'Unique internal project name; letters, digits, and hyphens only',
				),
				teamUuid: z.string().optional().describe('Optional team UUID; omit for personal workspace'),
				folderUuid: z.string().optional().describe('Optional destination folder UUID'),
				description: z.string().optional().describe('Optional project description'),
			}),
			handler: async ({ instance_id, ...rest }) => {
				const result = await ctx.sendToExtension('project.create', { instance_id, ...rest });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},
		{
			name: 'document_get_source',
			annotations: ANN.READ_ONLY,
			description: `Get the raw source code of the currently active document (schematic page, PCB, or panel).
Returns the document as a string in EasyEDA's internal format (on EasyEDA Pro 3, one {header}||{body} line per record).
Use editor_open_document to switch to the desired document first, then call this tool.
The source can be modified and written back with document_set_source.

For schematic and PCB documents, the source is also run through the schema validator
as a side effect — any unknown tags get logged to ~/.easyeda-schema-discovery.jsonl
so we can grow the schema. The response itself is unchanged. Use document_validate
for a structured validation report.${WORKFLOW_HINT}`,
			inputShape: withDocumentParam({}),
			handler: async ({ instance_id, ...rest }) => {
				const result = await ctx.sendToExtension('fileManager.getDocumentSource', { instance_id, ...rest }) as {
					source: string;
					context?: DocumentContext;
				};
				// Schema-discovery side effect: silently run warn-mode validation on the downloaded
				// source. Unknowns and invalids feed the discovery log; response is unchanged so
				// agents keep getting raw text they can copy-modify-push-back.
				const docCtx = result.context ?? {};
				validateByDocType(result.source, docCtx.documentType, {
					projectUuid: docCtx.projectUuid,
					documentUuid: docCtx.documentUuid,
				}).catch((err) => console.error('[schema] silent validation failed:', err));
				return { content: [{ type: 'text', text: result.source }] };
			},
		},
		{
			name: 'document_set_source',
			annotations: ANN.DESTRUCTIVE,
			description: `Replace the source code of the currently active document.
Accepts the full document source as a string (same format returned by document_get_source).
Returns { success, backup: { sha, path }, validation: {...} } on success, or throws if
validation aborts the upload or the pre-edit backup could not be written.
WARNING: This replaces the entire document. Always get the current source first, modify it,
then set it back. A backup of the prior state is taken automatically before the replacement
(after validation passes) and committed to a local git-tracked repo — the returned
backup.sha references the pre-edit state. Validation runs for schematic and PCB documents
(documentType 1 and 3); other types skip with a status.${WORKFLOW_HINT}`,
			inputShape: withDocumentParam({
				source: z.string().describe('The complete document source code to set'),
				validate: ValidateMode.optional().describe(
					"Schema validation mode for schematic uploads: 'off' skips entirely, 'warn' aborts only on malformed known tags or JSON parse errors, 'strict' (default) also aborts on any unknown-tag line.",
				),
			}),
			handler: async ({ source, instance_id, document, validate }) => {
				const mode = validate ?? UPLOAD_VALIDATE_DEFAULT;

				// One fetch serves both the doc-type gate and the backup below
				// (D3): without threading it through, the full document crossed
				// the WS three times per upload (context, backup, write).
				const current = await fetchCurrentSourceAndContext(ctx, { instance_id, document });
				const { context } = current;

				const validation = mode === 'off'
					? { docType: 'other' as const, skipped: { reason: 'validate=off' }, lineCount: 0, knownCount: 0, unknownTagCount: 0, invalidCount: 0, blankCount: 0, samples: { unknownTags: [], invalid: [] } }
					: await validateByDocType(source, context.documentType, {
						projectUuid: context.projectUuid,
						documentUuid: context.documentUuid,
					});

				const abort = abortReason(mode, validation);
				if (abort) {
					throw new Error(`${abort}\n\nFull validation report:\n${JSON.stringify(validation, null, 2)}`);
				}

				const backup = await backupDocument(ctx, { instance_id, document, toolName: 'document_set_source', prefetched: current });
				const result = await ctx.sendToExtension('fileManager.setDocumentSource', { source, instance_id, document }) as Record<string, unknown>;
				return { content: [{ type: 'text', text: JSON.stringify({ ...result, backup, validation, note: formatBackupSummary(backup) }, null, 2) }] };
			},
		},
		{
			name: 'document_save_to_file',
			annotations: ANN.WRITE_LOCAL_FILE,
			description: `Save the source code of the currently active document to a local file.
Fetches the document source from EasyEDA and writes it directly to disk.
The file will contain the document in EasyEDA's internal format (on EasyEDA Pro 3, one {header}||{body} line per record; the src/lib editing library cannot read this, so use project_export_file for library edits).
Use document_load_from_file to push a modified file back.

For schematic and PCB documents, the source is also run through the schema validator in
warn mode — the returned JSON includes a validation report, and any unknown tags
are logged to ~/.easyeda-schema-discovery.jsonl. Since this is a download
(EasyEDA's output), a schema mismatch means our schema is missing coverage, not
that the data is bad.${WORKFLOW_HINT}`,
			inputShape: withDocumentParam({
				filePath: z.string().describe('Absolute path to write the document source to'),
			}),
			handler: async ({ filePath, instance_id, ...rest }) => {
				const result = await ctx.sendToExtension('fileManager.getDocumentSource', { instance_id, ...rest }) as {
					source: string;
					context?: DocumentContext;
				};
				await mkdir(dirname(filePath), { recursive: true });
				await writeFile(filePath, result.source, 'utf8');
				const docCtx = result.context ?? {};
				const validation = await validateByDocType(result.source, docCtx.documentType, {
					projectUuid: docCtx.projectUuid,
					documentUuid: docCtx.documentUuid,
				});
				return { content: [{ type: 'text', text: JSON.stringify({ saved: filePath, size: result.source.length, validation }, null, 2) }] };
			},
		},
		{
			name: 'document_load_from_file',
			annotations: ANN.DESTRUCTIVE,
			description: `Load document source from a local file and push it into the currently active document.
Reads the file from disk and calls setDocumentSource to replace the document contents.
The file must contain valid EasyEDA document source (same format as document_get_source / document_save_to_file).
WARNING: This replaces the entire document. A backup of the prior state is taken automatically
(after validation passes) and committed to a local git-tracked repo — the returned backup.sha
references the pre-edit state. Validation runs for schematic and PCB documents (documentType 1
and 3); other types skip with a status.${WORKFLOW_HINT}`,
			inputShape: withDocumentParam({
				filePath: z.string().describe('Absolute path to read the document source from'),
				validate: ValidateMode.optional().describe(
					"Schema validation mode for schematic uploads: 'off' skips entirely, 'warn' aborts only on malformed known tags or JSON parse errors, 'strict' (default) also aborts on any unknown-tag line.",
				),
			}),
			handler: async ({ filePath, instance_id, document, validate }) => {
				const mode = validate ?? UPLOAD_VALIDATE_DEFAULT;
				const source = await readFile(filePath, 'utf8');

				// One fetch serves both the doc-type gate and the backup (D3).
				const current = await fetchCurrentSourceAndContext(ctx, { instance_id, document });
				const { context } = current;

				const validation = mode === 'off'
					? { docType: 'other' as const, skipped: { reason: 'validate=off' }, lineCount: 0, knownCount: 0, unknownTagCount: 0, invalidCount: 0, blankCount: 0, samples: { unknownTags: [], invalid: [] } }
					: await validateByDocType(source, context.documentType, {
						projectUuid: context.projectUuid,
						documentUuid: context.documentUuid,
					});

				const abort = abortReason(mode, validation);
				if (abort) {
					throw new Error(`${abort}\n\nFull validation report:\n${JSON.stringify(validation, null, 2)}`);
				}

				const backup = await backupDocument(ctx, { instance_id, document, toolName: 'document_load_from_file', prefetched: current });
				const result = await ctx.sendToExtension('fileManager.setDocumentSource', { source, instance_id, document }) as Record<string, unknown>;
				return { content: [{ type: 'text', text: JSON.stringify({ ...result, loaded: filePath, size: source.length, backup, validation, note: formatBackupSummary(backup) }, null, 2) }] };
			},
		},
		{
			name: 'project_export_file',
			annotations: ANN.WRITE_LOCAL_FILE,
			description: `Export the entire current project as a .epro file (ZIP archive) saved directly to a local path.
The .epro file contains: project.json (manifest with board/schematic/PCB associations),
SHEET/ (schematics), PCB/ (layouts), SYMBOL/ (component symbols), FOOTPRINT/ (footprints),
INSTANCE/ (per-instance attribute overrides), and more.
All internal files are human-readable newline-delimited JSON arrays.${WORKFLOW_HINT}`,
			inputShape: withInstanceParam({
				filePath: z.string().describe('Absolute path to save the .epro file to'),
				fileType: z.enum(['epro', 'epro2']).optional().describe('File format (default: epro)'),
			}),
			handler: async ({ filePath, instance_id, ...rest }) => {
				const result = await ctx.sendToExtension('fileManager.getProjectFile', { instance_id, ...rest }) as { fileName: string; data: string; size: number };
				const raw = Buffer.from(result.data, 'base64');
				await mkdir(dirname(filePath), { recursive: true });
				await writeFile(filePath, raw);
				return { content: [{ type: 'text', text: JSON.stringify({ saved: filePath, size: raw.length, originalName: result.fileName }) }] };
			},
		},
		{
			name: 'project_import_file',
			annotations: ANN.DESTRUCTIVE,
			description: `Import a project file (.epro or .epro2) from a local path into EasyEDA Pro.
Can import into an existing project or create a new project.
WARNING: an existing-project import merges documents; it does not overwrite existing
boards, schematics, PCBs, or panels. Importing a project into itself can create renamed
duplicates such as Board1_1. Use an empty staging project for a clean import, or explicit
per-document/library updates for a narrow existing-project change.
A new project is saved to the same team/workspace as the project open in the target
window (on the desktop client, the local projects folder); open any project there first.
Supports EasyEDA Pro, Altium, KiCad, EAGLE, PADS, and LTspice formats.
When importing into an existing project (existingProjectUuid set), a backup of the prior
project state is taken automatically and committed to a local git-tracked repo — the
returned backup.sha references the pre-import state.
The supplied archive is always attempted unchanged. If the runtime rejects a legacy .epro,
the error includes the proven .epro2 recovery path. In affected standalone runtimes,
.epro2 is reliable through an existing-project import; create an empty target project first
and pass existingProjectUuid when the intended operation was a new-project import.${WORKFLOW_HINT}`,
			inputShape: withInstanceParam({
				filePath: z.string().describe('Absolute path to the .epro or .epro2 file to import'),
				fileType: z.enum([
					'EasyEDA Pro', 'JLCEDA', 'JLCEDA Pro', 'EasyEDA',
					'Altium Designer', 'Protel', 'OrCAD', 'EAGLE', 'KiCad', 'PADS', 'LTspice', 'Allegro',
				]).optional().describe('Source format (default: EasyEDA Pro)'),
				existingProjectUuid: z.string().optional().describe(
					'UUID of a target project to merge into. Does not replace existing documents; use an empty staging project for a clean import. If omitted, creates a new project.',
				),
				newProjectName: z.string().optional().describe(
					'Display name for a new project. If omitted, EasyEDA takes it from the file.',
				),
				newProjectOwnerTeamUuid: z.string().optional().describe(
					'Team uuid to own a new project. If omitted, the open project\'s team is used.',
				),
			}),
			handler: async ({ filePath, instance_id, existingProjectUuid, ...rest }) => {
				const raw = await readFile(filePath);
				const data = raw.toString('base64');
				// MCP callers on Windows pass native paths. Splitting only on '/'
				// forwarded the entire `C:\\...\\board.epro` path as the browser File
				// name, which EasyEDA rejects. Normalize separators before basename so
				// the bridge behaves identically for Windows and POSIX callers.
				const fileName = basename(filePath.replaceAll('\\', '/')) || 'import.epro';

				let backup: BackupResult | undefined;
				if (existingProjectUuid) {
					backup = await backupProject(ctx, {
						instance_id,
						projectUuid: existingProjectUuid,
						toolName: 'project_import_file',
					});
				}

				let result: unknown;
				try {
					result = await ctx.sendToExtension('fileManager.importProjectByProjectFile', {
						data, fileName, instance_id, existingProjectUuid, ...rest,
					});
				} catch (error) {
					// Do not reject or rewrite legacy archives pre-emptively: a future
					// runtime may accept them again. Add the compatibility hint only
					// after the EasyEDA import RPC itself rejects this exact .epro call.
					if (!/\.epro$/i.test(fileName)) throw error;
					throw legacyEproImportError(error, existingProjectUuid);
				}
				const payload: Record<string, unknown> = { ...(result as object) };
				if (backup) {
					payload.backup = backup;
					payload.note = formatBackupSummary(backup);
				}
				return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
			},
		},
	];
}
