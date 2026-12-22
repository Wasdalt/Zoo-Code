import type OpenAI from "openai"

const RENAME_SYMBOL_DESCRIPTION = `Rename a symbol across all referencing files in the workspace using the active IDE language server (LSP). Much faster and safer than editing references file by file.`

export default {
	type: "function",
	function: {
		name: "rename_symbol",
		description: RENAME_SYMBOL_DESCRIPTION,
		strict: true,
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description: "File path containing the symbol declaration or reference",
				},
				line: {
					type: "integer",
					description: "1-based line number of the symbol",
				},
				character: {
					type: ["integer", "null"],
					description: "Optional 1-based column position on the line (defaults to 1 or pass exact column)",
				},
				new_name: {
					type: "string",
					description: "New identifier name for the symbol",
				},
			},
			required: ["path", "line", "character", "new_name"],
			additionalProperties: false,
		},
	},
} satisfies OpenAI.Chat.ChatCompletionTool
