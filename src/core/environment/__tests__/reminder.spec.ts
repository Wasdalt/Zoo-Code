import { describe, expect, it } from "vitest"
import type { TodoItem } from "@roo-code/types"
import { countOpenTodos, formatReminderSection, SUBAGENT_ROUTER_TODO_THRESHOLD } from "../reminder"

function todos(...statuses: TodoItem["status"][]): TodoItem[] {
	return statuses.map((status, i) => ({ id: `${i + 1}`, content: `Task ${i + 1}`, status }))
}

describe("subagent router (reminder)", () => {
	it("counts only pending/in_progress todos as open", () => {
		expect(countOpenTodos(todos("pending", "in_progress", "completed"))).toBe(2)
		expect(countOpenTodos(undefined)).toBe(0)
		expect(countOpenTodos([])).toBe(0)
	})

	it(`nudges to run_subagents at >= ${SUBAGENT_ROUTER_TODO_THRESHOLD} open todos when available`, () => {
		const open = todos(...Array(SUBAGENT_ROUTER_TODO_THRESHOLD).fill("pending"))
		const section = formatReminderSection(open, { hasRunSubagents: true })
		expect(section).toContain("ROUTER:")
		expect(section).toContain("run_subagents")
	})

	it("does not nudge below the threshold", () => {
		const open = todos("pending", "in_progress")
		expect(formatReminderSection(open, { hasRunSubagents: true })).not.toContain("ROUTER:")
	})

	it("does not nudge when run_subagents is unavailable", () => {
		const open = todos(...Array(SUBAGENT_ROUTER_TODO_THRESHOLD).fill("pending"))
		expect(formatReminderSection(open, { hasRunSubagents: false })).not.toContain("ROUTER:")
		expect(formatReminderSection(open)).not.toContain("ROUTER:")
	})
})
