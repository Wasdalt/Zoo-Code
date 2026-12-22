import type OpenAI from "openai"

const GIT_INSPECT_DESCRIPTION = `Read-only git repository inspection (no shell startup overhead): status, diff, log, show, or blame. Always safer and faster than running git via execute_command.`

export default {
	type: "function",
	function: {
		name: "git_inspect",
		description: GIT_INSPECT_DESCRIPTION,
		strict: true,
		parameters: {
			type: "object",
			properties: {
				action: {
					type: "string",
					enum: ["status", "diff", "log", "show", "blame"],
					description: "Read-only git subcommand to run",
				},
				path: {
					type: ["string", "null"],
					description: "Optional file or directory path (workspace-relative or absolute) to scope inspection",
				},
				ref: {
					type: ["string", "null"],
					description: "Optional commit, branch, or tag (e.g. HEAD, main, abc1234); null when unused",
				},
				base: {
					type: ["string", "null"],
					description:
						"Optional base ref for 'diff' (compares base..ref, or base vs working tree); null when unused",
				},
				limit: {
					type: ["integer", "null"],
					description: "Max commits for 'log' (1-50, default 15); null when unused",
				},
				lines: {
					type: ["string", "null"],
					description: "Optional 1-based line range 'start,end' for 'blame' (e.g. '10,60'); null when unused",
				},
			},
			required: ["action", "path", "ref", "base", "limit", "lines"],
			additionalProperties: false,
		},
	},
} satisfies OpenAI.Chat.ChatCompletionTool
