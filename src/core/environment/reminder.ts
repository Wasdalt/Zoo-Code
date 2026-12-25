import { TodoItem, TodoStatus } from "@roo-code/types"

/**
 * Deterministic subagent-router threshold: once this many todos are still
 * open (pending or in_progress), the reminder nudges the model to delegate
 * the independent tracks via `run_subagents` instead of leaving the choice
 * entirely to prompt wording.
 */
export const SUBAGENT_ROUTER_TODO_THRESHOLD = 3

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
		return escalation.length
			? `${escalation.join("\n")}You have not created a todo list yet. Create one with \`update_todo_list\` if your task is complicated or involves multiple steps.`
			: "You have not created a todo list yet. Create one with `update_todo_list` if your task is complicated or involves multiple steps."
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

	if (options?.hasRunSubagents && countOpenTodos(todoList) >= SUBAGENT_ROUTER_TODO_THRESHOLD) {
		lines.push(
			`ROUTER: ${countOpenTodos(todoList)} todos are still open (>= ${SUBAGENT_ROUTER_TODO_THRESHOLD}). ` +
				"If the remaining items split into independent tracks (different subsystems/modules/files, or independent sections of one file), delegate them now with `run_subagents` (1 task per track) instead of doing them one-by-one. " +
				"Keep tightly-coupled sequential steps in the main thread.",
			"",
		)
	}

	return lines.join("\n")
}
