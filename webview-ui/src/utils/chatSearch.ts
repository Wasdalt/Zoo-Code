import type { ClineMessage } from "@roo-code/types"
import { isStepGroupItem, isTodoChecklistItem } from "./stepGrouping"

export interface ChatSearchMatch {
	feedIndex: number
	stepGroupTs?: number
}

const TOOL_TEXT_KEYS = ["path", "command", "content", "diff", "reason", "pattern", "query", "url", "result", "error"]

/** Extract searchable plain text from a single ClineMessage, including structured tool payloads. */
export function extractMessageSearchText(message: ClineMessage): string {
	const parts: string[] = []
	if (message.reasoning) {
		parts.push(message.reasoning)
	}
	if (message.text) {
		parts.push(message.text)
		const trimmed = message.text.trim()
		if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
			try {
				const parsed = JSON.parse(trimmed) as Record<string, unknown>
				for (const key of TOOL_TEXT_KEYS) {
					const val = parsed[key]
					if (typeof val === "string" && val) {
						parts.push(val)
					}
				}
			} catch {
				// Ignore invalid JSON; raw text is already included above.
			}
		}
	}
	return parts.join("\n").toLowerCase()
}

/** Find matching feed item indices in a ChatView feed for a case-insensitive substring query. */
export function findChatFeedMatches(feedItems: unknown[], query: string): ChatSearchMatch[] {
	const needle = query.trim().toLowerCase()
	if (!needle) {
		return []
	}

	const matches: ChatSearchMatch[] = []
	for (let i = 0; i < feedItems.length; i++) {
		const raw = feedItems[i]
		if (!raw || typeof raw !== "object") {
			continue
		}
		if ("kind" in raw && (raw as { kind?: string }).kind === "file_changes") {
			continue
		}
		if (isTodoChecklistItem(raw as Parameters<typeof isTodoChecklistItem>[0])) {
			const todoItem = raw as { todos: Array<{ content?: string }> }
			const joined = todoItem.todos
				.map((t) => t.content ?? "")
				.join("\n")
				.toLowerCase()
			if (joined.includes(needle)) {
				matches.push({ feedIndex: i })
			}
			continue
		}
		if (isStepGroupItem(raw as Parameters<typeof isStepGroupItem>[0])) {
			const group = raw as { ts: number; messages: ClineMessage[] }
			const hit = group.messages.some((msg) => extractMessageSearchText(msg).includes(needle))
			if (hit) {
				matches.push({ feedIndex: i, stepGroupTs: group.ts })
			}
			continue
		}
		const message = raw as ClineMessage
		if (extractMessageSearchText(message).includes(needle)) {
			matches.push({ feedIndex: i })
		}
	}

	return matches
}
