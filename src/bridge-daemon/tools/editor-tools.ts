import type { ToolDef, ToolContext } from '../types';
import { z } from 'zod';
import { withInstanceParam } from './query-params';
import * as ANN from './annotations';

export function editorTools(ctx: ToolContext): ToolDef[] {
	return [
		{
			name: 'project_get_structure',
			annotations: ANN.READ_ONLY,
			description: 'Get the current project structure: boards (with their schematics/PCBs), standalone schematics with pages, standalone PCBs, and panels. Also shows which document is currently focused.',
			inputShape: withInstanceParam({}),
			handler: async ({ instance_id }) => {
				const result = await ctx.sendToExtension('editor.project.getStructure', { instance_id });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'project_open',
			annotations: ANN.NAV,
			description: 'Open an EasyEDA Pro project by UUID using the project-level API. Use this after importing or modifying a project when the currently open editor still holds a stale in-memory copy.',
			inputShape: withInstanceParam({
				projectUuid: z.string().min(1).describe('The UUID of the EasyEDA project to open'),
			}),
			handler: async ({ projectUuid, instance_id }) => {
				const result = await ctx.sendToExtension('editor.project.open', { projectUuid, instance_id });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'editor_get_current_document',
			annotations: ANN.READ_ONLY,
			description: 'Get detailed info about the currently focused document. For schematic pages, includes parent schematic info. For PCBs, includes associated board info.',
			inputShape: withInstanceParam({}),
			handler: async ({ instance_id }) => {
				const result = await ctx.sendToExtension('editor.getCurrentDocument', { instance_id });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'editor_open_document',
			annotations: ANN.NAV,
			description: 'Open/navigate to a specific document by UUID. Works for schematic page UUIDs, PCB UUIDs, and panel UUIDs. Optionally provide projectUuid to open or reload that project first; this compatibility path is useful when project_open is not yet visible in a client\'s cached tool list.',
			inputShape: withInstanceParam({
				documentUuid: z.string().describe('The UUID of the document to open'),
				projectUuid: z.string().min(1).optional().describe('Optional project UUID to open before the document'),
			}),
			handler: async ({ documentUuid, projectUuid, instance_id }) => {
				const projectContext = projectUuid ? { projectUuid } : {};
				const result = await ctx.sendToExtension('editor.openDocument', {
					documentUuid,
					...projectContext,
					instance_id,
				});
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'editor_close_document',
			annotations: ANN.DESTRUCTIVE,
			description: 'WARNING: the public SDK directly discards unsaved document data. Close ONLY the exact observed tabId after saving intended edits or backing up a disposable probe. No automatic save, close-all, force or SDK discard override is supplied. Requires exact confirmTabId and acknowledgeDiscardUnsaved:true; that acknowledgement is a caller guard, not a native SDK option. Returns the native boolean unchanged. For library probe cleanup, save metadata/source first, close only its returned tab, then separately delete its exact confirmed asset UUID and verify absence.',
			inputShape: withInstanceParam({
				tabId: z.string().min(1).describe('Exact observed tab ID to close; do not infer from the active tab'),
				confirmTabId: z.string().min(1).describe('Repeat tabId byte-for-byte'),
				acknowledgeDiscardUnsaved: z.literal(true).describe('Required acknowledgement: native close directly loses any unsaved data'),
			}),
			handler: async (params) => {
				if (typeof params.tabId !== 'string' || !params.tabId.trim() || typeof params.confirmTabId !== 'string' || !params.confirmTabId.trim()) {
					throw new Error('tabId and confirmTabId must be explicit nonempty identifiers');
				}
				if (params.confirmTabId !== params.tabId) throw new Error('confirmTabId must exactly match tabId before closing');
				if (params.acknowledgeDiscardUnsaved !== true) throw new Error('acknowledgeDiscardUnsaved must be true before closing');
				const result = await ctx.sendToExtension('editor.closeDocument', params);
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		{
			name: 'editor_get_open_tabs',
			annotations: ANN.READ_ONLY,
			description: 'Get all currently open tabs in the editor, with the active tab marked. Also returns the split screen structure.',
			inputShape: withInstanceParam({}),
			handler: async ({ instance_id }) => {
				const result = await ctx.sendToExtension('editor.getOpenTabs', { instance_id });
				return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
			},
		},

		// Screenshot tool removed — see comment in editor.ts for why.
		// EasyEDA Pro's export/capture APIs don't work in the web app (2026-03-15).
	];
}
