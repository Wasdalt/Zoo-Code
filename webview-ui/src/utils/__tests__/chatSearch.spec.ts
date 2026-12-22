import type { ClineMessage } from "@roo-code/types"
import { extractMessageSearchText, findChatFeedMatches } from "../chatSearch"

describe("chatSearch", () => {
	it("extracts text, reasoning, and tool payload fields from a message", () => {
		const msg: ClineMessage = {
			ts: 100,
			type: "say",
			say: "tool",
			reasoning: "Inspecting workspace file",
			text: JSON.stringify({
				tool: "readFile",
				path: "src/core/ChatView.tsx",
				reason: "Check search bar rendering",
			}),
		}

		const extracted = extractMessageSearchText(msg)
		expect(extracted).toContain("inspecting workspace file")
		expect(extracted).toContain("src/core/chatview.tsx")
		expect(extracted).toContain("check search bar rendering")
	})

	it("finds matches across regular messages, step groups, and todo checklists", () => {
		const feed = [
			{ ts: 1, type: "say", say: "text", text: "Hello world" } as ClineMessage,
			{
				kind: "step_group",
				ts: 2,
				messages: [{ ts: 2, type: "ask", ask: "command", text: "pnpm test-target" } as ClineMessage],
			},
			{
				kind: "todo_checklist",
				key: "todo-1",
				todos: [{ id: "1", content: "Deploy target release", status: "pending" }],
			},
			{ kind: "file_changes", ts: 0 },
		]

		const matches = findChatFeedMatches(feed, "TARGET")
		expect(matches).toEqual([{ feedIndex: 1, stepGroupTs: 2 }, { feedIndex: 2 }])
		expect(findChatFeedMatches(feed, "   ")).toEqual([])
	})
})
