/**
 * Tool registry: collects all tool modules into a single dispatchable surface.
 *
 * On daemon startup, every tool's zod input shape is converted once to JSON
 * Schema for transport over NDJSON to MCP-server clients. Clients re-hydrate
 * via zod's fromJSONSchema and register the tools with the MCP SDK.
 *
 * Wire-format settings match what the MCP SDK uses internally so the schemas
 * Claude sees are identical regardless of whether tools are local or proxied:
 *   - target: 'draft-7'    (MCP convention)
 *   - io: 'input'          (we're describing what the caller sends)
 *   - unrepresentable: 'any' (don't throw on things JSON Schema can't express)
 */
import { z, toJSONSchema } from 'zod';
import type { ToolDef, ToolContext } from './types';
import type { CallToolResult, ToolDescriptor } from './protocol';

import { builtinTools } from './tools/builtin-tools';
import { readTools } from './tools/read-tools';
import { writeTools } from './tools/write-tools';
import { analysisTools } from './tools/analysis-tools';
import { schReadTools } from './tools/sch-read-tools';
import { schWriteTools } from './tools/sch-write-tools';
import { libTools } from './tools/lib-tools';
import { manufactureTools } from './tools/manufacture-tools';
import { pcbDrcTools } from './tools/pcb-drc-tools';
import { pcbLayerTools } from './tools/pcb-layer-tools';
import { editorTools } from './tools/editor-tools';
import { fileManagerTools } from './tools/file-manager-tools';
import { schemaTools } from './tools/schema-tools';

/**
 * Keep every handler response valid at the MCP boundary.
 *
 * Several EasyEDA APIs legitimately return undefined when an optional object
 * does not exist. JSON.stringify(undefined) is also undefined, so handlers
 * that wrapped it in a text block produced `{ type: "text" }` on the wire.
 * The MCP SDK rejects that whole tool response because text is mandatory.
 * Normalise the value here so one host API cannot poison the protocol.
 */
function normalizeResult(result: CallToolResult): CallToolResult {
	if (!result || !Array.isArray(result.content)) {
		throw new Error('Tool handler returned an invalid MCP result: content must be an array.');
	}
	return {
		...result,
		content: result.content.map((block) => {
			if (block && block.type === 'text' && typeof (block as any).text !== 'string') {
				return { ...block, text: (block as any).text == null ? 'null' : String((block as any).text) };
			}
			return block;
		}),
	};
}

interface RegistryEntry {
	def: ToolDef;
	descriptor: ToolDescriptor;
}

export class ToolRegistry {
	private entries = new Map<string, RegistryEntry>();

	constructor(ctx: ToolContext) {
		const modules: Array<(c: ToolContext) => ToolDef[]> = [
			builtinTools,
			readTools,
			writeTools,
			analysisTools,
			schReadTools,
			schWriteTools,
			libTools,
			manufactureTools,
			pcbDrcTools,
			pcbLayerTools,
			editorTools,
			fileManagerTools,
			schemaTools,
		];

		for (const mod of modules) {
			for (const def of mod(ctx)) {
				if (this.entries.has(def.name)) {
					throw new Error(`Duplicate tool name: ${def.name}`);
				}
				this.entries.set(def.name, {
					def,
					descriptor: this.makeDescriptor(def),
				});
			}
		}
	}

	private makeDescriptor(def: ToolDef): ToolDescriptor {
		const schemaObject = z.object(def.inputShape);
		const jsonSchema = toJSONSchema(schemaObject, {
			target: 'draft-7',
			io: 'input',
			unrepresentable: 'any',
		}) as Record<string, unknown>;
		return {
			name: def.name,
			description: def.description,
			inputSchema: jsonSchema,
		};
	}

	listDescriptors(): ToolDescriptor[] {
		return Array.from(this.entries.values(), (e) => e.descriptor);
	}

	async dispatch(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
		const entry = this.entries.get(name);
		if (!entry) {
			throw new Error(`Unknown tool: ${name}`);
		}
		return normalizeResult(await entry.def.handler(args));
	}
}
