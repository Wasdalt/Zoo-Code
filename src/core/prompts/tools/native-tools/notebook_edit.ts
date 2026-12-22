import type OpenAI from "openai"

const NOTEBOOK_EDIT_DESCRIPTION = `Edit a Jupyter notebook (.ipynb) by replacing, inserting, or deleting a specific 0-based cell cleanly without corrupting notebook JSON metadata.`

export default {
	type: "function",
	function: {
		name: "notebook_edit",
		description: NOTEBOOK_EDIT_DESCRIPTION,
		strict: true,
		parameters: {
			type: "object",
			properties: {
				path: {
					type: "string",
					description: "Path to the .ipynb notebook file",
				},
				cell_index: {
					type: "integer",
					description: "0-based cell index to replace, insert at, or delete",
				},
				edit_mode: {
					type: "string",
					enum: ["replace", "insert", "delete"],
					description: "Cell edit operation: 'replace', 'insert', or 'delete'",
				},
				cell_type: {
					type: ["string", "null"],
					enum: ["code", "markdown", "raw", null],
					description:
						"Cell type ('code', 'markdown', 'raw'); required for insert, optional for replace, null for delete",
				},
				source: {
					type: ["string", "null"],
					description: "New cell source content (required for replace/insert, null for delete)",
				},
			},
			required: ["path", "cell_index", "edit_mode", "cell_type", "source"],
			additionalProperties: false,
		},
	},
} satisfies OpenAI.Chat.ChatCompletionTool
