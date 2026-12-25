import { TodoItem, TodoStatus } from "@roo-code/types"

/**
 * Deterministic subagent-router threshold: once this many todos are still
 * open (pending or in_progress), the reminder nudges the model to delegate
 * the independent tracks via `run_subagents` instead of leaving the choice
 * entirely to prompt wording.
 */
export const SUBAGENT_ROUTER_TODO_THRESHOLD = 3

/**
 * Secondary deterministic router trigger: once this many tool calls have run
 * in the task without a single `run_subagents` call, nudge delegation even
 * when the model never created a todo list (so the todo-based trigger above
 * can never fire). Measured on real tasks: a 161-call task ended with zero
 * delegations and zero todo updates.
 */
export const SUBAGENT_ROUTER_TOOL_CALLS_THRESHOLD = 20

export function countOpenTodos(todoList?: TodoItem[]): number {
	if (!todoList) {
		return 0
	}
	return todoList.filter((item) => item.status === "pending" || item.status === "in_progress").length
}

export interface ReminderSectionOptions {
	/** Consecutive tool mistakes in the current task; drives escalation guidance. */
	consecutiveMistakeCount?: number
	/** Whether `run_subagents` is attached/available for this request. */
	hasRunSubagents?: boolean
	/** Total tool calls so far in this task (all tools). Drives the step-based router. */
	totalToolCalls?: number
	/** How many times `run_subagents` was already called in this task. */
	runSubagentsCallCount?: number
}

function subagentRouterLines(
	todoList: TodoItem[] | undefined,
	options?: ReminderSectionOptions,
): string[] {
	if (!options?.hasRunSubagents || (options.runSubagentsCallCount ?? 0) > 0) {
		return []
	}
	const openTodos = countOpenTodos(todoList)
	const toolCalls = options.totalToolCalls ?? 0
	if (openTodos >= SUBAGENT_ROUTER_TODO_THRESHOLD) {
		return [
			`ROUTER: ${openTodos} todos are still open (>= ${SUBAGENT_ROUTER_TODO_THRESHOLD}). ` +
				"If the remaining items split into independent tracks (different subsystems/modules/files, or independent sections of one file), delegate them now with `run_subagents` (1 task per track) instead of doing them one-by-one. " +
				"For research tracks prefer `access: read_only` with `workspace: inherit` — cheapest, no worktree copy; use `access: write` in a worktree only for disjoint modules. " +
				"Keep tightly-coupled sequential steps in the main thread.",
			"",
		]
	}
	if (toolCalls >= SUBAGENT_ROUTER_TOOL_CALLS_THRESHOLD) {
		return [
			`ROUTER: ${toolCalls} tool calls so far (>= ${SUBAGENT_ROUTER_TOOL_CALLS_THRESHOLD}) with no delegation yet. ` +
				"If the remaining work splits into independent tracks (different subsystems/modules/files, or independent sections of one file), delegate them now with `run_subagents` (1 task per track) instead of doing them one-by-one. " +
				"For research tracks prefer `access: read_only` with `workspace: inherit` — cheapest, no worktree copy; use `access: write` in a worktree only for disjoint modules. " +
				"Keep tightly-coupled sequential steps in the main thread.",
			"",
		]
	}
	return []
}

/**
 * Format the reminders section as a markdown block in English, with basic instructions.
 */
function mistakeEscalationLines(options?: ReminderSectionOptions): string[] {
	const count = options?.consecutiveMistakeCount ?? 0
	if (count < 2) return []
	return [
		`ERROR ESCALATION: ${count} consecutive tool mistakes. Stop repeating the same failing approach. Diagnose the root cause from the latest error output, change strategy (different tool, subagent via \`run_subagents\` for an independent track, or a corrected command), and if the same error class repeats a third time, stop and report to the user with the exact error instead of retrying silently.`,
		"",
	]
}

export function formatReminderSection(todoList?: TodoItem[], options?: ReminderSectionOptions): string {
	if (!todoList || todoList.length === 0) {
		const escalation = mistakeEscalationLines(options)
		const router = subagentRouterLines(todoList, options)
		const prefix = [...escalation, ...router].join("\n")
		const base =
			"You have not created a todo list yet. Create one with `update_todo_list` if your task is complicated or involves multiple steps."
		return prefix ? `${prefix}${base}` : base
	}
	const statusMap: Record<TodoStatus, string> = {
		pending: "Pending",
		in_progress: "In Progress",
		completed: "Completed",
	}
	const lines: string[] = [
		"====",
		"",
		"REMINDERS",
		"",
		"Below is your current list of reminders for this task. Keep them updated as you progress.",
		"",
	]

	lines.push("| # | Content | Status |")
	lines.push("|---|---------|--------|")
	todoList.forEach((item, idx) => {
		const escapedContent = item.content.replace(/\\/g, "\\\\").replace(/\|/g, "\\|")
		lines.push(`| ${idx + 1} | ${escapedContent} | ${statusMap[item.status] || item.status} |`)
	})
	lines.push("")

	lines.push(
		"",
		"IMPORTANT: When task status changes, share a brief 1-2 sentence status update and call the `update_todo_list` tool to update your progress.",
		"",
	)

	lines.push(...mistakeEscalationLines(options))

	lines.push(...subagentRouterLines(todoList, options))

	return lines.join("\n")
}
