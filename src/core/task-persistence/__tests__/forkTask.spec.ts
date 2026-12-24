// npx vitest run core/task-persistence/__tests__/forkTask.spec.ts

import type { ClineMessage, HistoryItem } from "@roo-code/types"
import type { ApiMessage } from "../apiMessages"
import { buildForkedTaskData, formatForkTitle } from "../forkTask"

describe("formatForkTitle", () => {
	it("prefixes the task title and avoids stacking duplicate Fork prefixes", () => {
		expect(formatForkTitle({ title: "Fix auth", task: "long prompt" }, "Fork")).toBe("Fork: Fix auth")
		expect(formatForkTitle({ title: "Fork: Fix auth", task: "long prompt" }, "Fork")).toBe("Fork: Fix auth")
		expect(formatForkTitle({ title: "Форк: Починить тест", task: "long prompt" }, "Форк")).toBe(
			"Форк: Починить тест",
		)
	})

	it("truncates long base titles cleanly", () => {
		const longTask = "a".repeat(120)
		const result = formatForkTitle({ task: longTask }, "Fork")
		expect(result).toBe(`Fork: ${"a".repeat(71)}…`)
	})
})

describe("buildForkedTaskData", () => {
	const baseSource: HistoryItem = {
		id: "source-task",
		rootTaskId: "root-1",
		parentTaskId: "parent-1",
		childIds: ["child-1"],
		awaitingChildId: "child-1",
		number: 4,
		ts: 1000,
		task: "Inspect bug",
		title: "Bug Hunt",
		tokensIn: 1000,
		tokensOut: 200,
		totalCost: 0.05,
		workspace: "/repo",
		mode: "code",
		apiConfigName: "123",
		status: "completed",
	}

	it("clones the entire conversation independently and strips trailing transient messages", () => {
		const uiMessages: ClineMessage[] = [
			{ ts: 100, type: "say", say: "task", text: "Inspect bug" },
			{ ts: 200, type: "say", say: "api_req_started", text: JSON.stringify({ cost: 0.01 }) },
			{ ts: 300, type: "say", say: "completion_result", text: "All done" },
			{ ts: 400, type: "ask", ask: "completion_result", text: "" },
			{ ts: 500, type: "ask", ask: "resume_completed_task", text: "" },
		]
		const apiMessages: ApiMessage[] = [
			{ ts: 150, role: "user", content: [{ type: "text", text: "Inspect bug" }] },
			{ ts: 450, role: "assistant", content: [{ type: "text", text: "All done" }] },
		]

		const forked = buildForkedTaskData({
			sourceHistoryItem: baseSource,
			uiMessages,
			apiMessages,
			newTaskId: "fork-1",
			taskNumber: 5,
			forkTitlePrefix: "Fork",
		})

		expect(forked.historyItem).toMatchObject({
			id: "fork-1",
			forkedFromTaskId: "source-task",
			number: 5,
			title: "Fork: Bug Hunt",
			task: "Inspect bug",
			workspace: "/repo",
			mode: "code",
			apiConfigName: "123",
			status: "completed",
		})
		expect(forked.historyItem.forkSourceTs).toBeUndefined()
		expect(forked.historyItem.parentTaskId).toBeUndefined()
		expect(forked.historyItem.rootTaskId).toBeUndefined()
		expect(forked.historyItem.childIds).toBeUndefined()
		expect(forked.uiMessages.map((m) => m.ts)).toEqual([100, 200, 300, 400])
		expect(forked.apiMessages).toHaveLength(2)
	})

	it("preserves the same-turn assistant API message when forking at completion_result or mid-turn text", () => {
		const uiMessages: ClineMessage[] = [
			{ ts: 100, type: "say", say: "task", text: "Inspect bug" },
			{ ts: 200, type: "say", say: "api_req_started", text: JSON.stringify({ cost: 0.01 }) },
			{ ts: 300, type: "say", say: "text", text: "Step 1 findings", partial: false },
			{ ts: 350, type: "ask", ask: "command", text: "ls", isAnswered: true },
			{ ts: 380, type: "say", say: "command_output", text: "ok" },
			{ ts: 500, type: "say", say: "api_req_started", text: JSON.stringify({ cost: 0.02 }) },
			{
				ts: 550,
				type: "say",
				say: "condense_context",
				contextCondense: {
					condenseId: "cond-1",
					cost: 0,
					newContextTokens: 10,
					prevContextTokens: 50,
					summary: "summary",
				},
			},
			{ ts: 600, type: "say", say: "completion_result", text: "Final answer" },
			{ ts: 650, type: "ask", ask: "completion_result", text: "" },
		]
		// Notice turn 1's assistant API message was saved at ts=420 (after say.text ts=300, before next turn ts=500).
		const apiMessages: ApiMessage[] = [
			{ ts: 210, role: "user", content: [{ type: "text", text: "Inspect bug" }], condenseParent: "cond-1" },
			{
				ts: 420,
				role: "assistant",
				content: [{ type: "text", text: "Step 1 findings" }],
				condenseParent: "cond-1",
			},
			{ ts: 510, role: "user", content: [{ type: "text", text: "continue" }] },
			{
				ts: 560,
				role: "user",
				content: [{ type: "text", text: "summary" }],
				isSummary: true,
				condenseId: "cond-1",
			},
			{ ts: 700, role: "assistant", content: [{ type: "text", text: "Final answer" }] },
		]

		const midFork = buildForkedTaskData({
			sourceHistoryItem: baseSource,
			uiMessages,
			apiMessages,
			newTaskId: "fork-mid",
			taskNumber: 6,
			upToTs: 300,
		})

		expect(midFork.uiMessages.map((m) => m.ts)).toEqual([100, 200, 300])
		expect(midFork.apiMessages.map((m) => m.ts)).toEqual([210, 420])
		// Removed condense_context summary must also clear orphaned condenseParent tags.
		expect(midFork.apiMessages.every((m) => m.condenseParent === undefined)).toBe(true)
		expect(midFork.historyItem.status).toBe("interrupted")

		// Forking at completion_result (ts=600) keeps paired ask completion_result (ts=650) AND final API turn (ts=700).
		const endFork = buildForkedTaskData({
			sourceHistoryItem: baseSource,
			uiMessages,
			apiMessages,
			newTaskId: "fork-end",
			taskNumber: 7,
			upToTs: 600,
		})
		expect(endFork.uiMessages.map((m) => m.ts)).toEqual([100, 200, 300, 350, 380, 500, 550, 600, 650])
		expect(endFork.apiMessages.at(-1)?.ts).toBe(700)
		expect(endFork.historyItem.status).toBe("completed")
	})
})
