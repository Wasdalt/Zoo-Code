import type { ClineMessage, HistoryItem } from "@roo-code/types"

import { cleanupAfterTruncation } from "../condense"
import type { ApiMessage } from "./apiMessages"

const FORK_TITLE_MAX_LENGTH = 72

export interface BuildForkedTaskDataOptions {
	sourceHistoryItem: HistoryItem
	uiMessages: ClineMessage[]
	apiMessages: ApiMessage[]
	newTaskId: string
	taskNumber: number
	upToTs?: number
	now?: number
	forkTitlePrefix?: string
}

export interface ForkedTaskData {
	historyItem: HistoryItem
	uiMessages: ClineMessage[]
	apiMessages: ApiMessage[]
	title: string | undefined
}

/**
 * Formats a clean title for a forked task without stacking duplicate "Fork:" prefixes.
 */
export function formatForkTitle(
	sourceHistoryItem: Pick<HistoryItem, "title" | "autoTitle" | "task">,
	forkTitlePrefix = "Fork",
): string | undefined {
	const prefix = forkTitlePrefix.trim() || "Fork"
	const rawBase = (sourceHistoryItem.title || sourceHistoryItem.autoTitle || sourceHistoryItem.task || "")
		.trim()
		.replace(/\s+/g, " ")
	if (!rawBase) {
		return prefix
	}

	const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
	const normalizedBase = rawBase.replace(new RegExp(`^(?:${escapedPrefix}|Fork|Форк)\\s*:\\s*`, "i"), "").trim()
	const base = normalizedBase || rawBase
	const truncated =
		base.length > FORK_TITLE_MAX_LENGTH ? `${base.slice(0, FORK_TITLE_MAX_LENGTH - 1).trimEnd()}…` : base
	return `${prefix}: ${truncated}`
}

function isNextTurnBoundaryMessage(message: ClineMessage): boolean {
	if (message.type !== "say") {
		return false
	}
	return (
		message.say === "api_req_started" ||
		message.say === "user_feedback" ||
		message.say === "condense_context" ||
		message.say === "sliding_window_truncation"
	)
}

function stripTrailingResumeAsks(messages: ClineMessage[]): void {
	while (messages.length > 0) {
		const last = messages[messages.length - 1]
		if (last.ask === "resume_task" || last.ask === "resume_completed_task") {
			messages.pop()
		} else {
			break
		}
	}
}

function stripTrailingTransientMessagesForFullFork(messages: ClineMessage[]): void {
	stripTrailingResumeAsks(messages)

	while (messages.length > 0) {
		const last = messages[messages.length - 1]
		if (
			(last.type === "say" && last.say === "reasoning" && last.partial === true) ||
			(last.type === "say" && (last.say === "api_req_retry_delayed" || last.say === "api_req_rate_limit_wait"))
		) {
			messages.pop()
			continue
		}
		if (last.type === "say" && last.say === "api_req_started") {
			try {
				const parsed = JSON.parse(last.text || "{}") as { cost?: unknown; cancelReason?: unknown }
				if (parsed.cost === undefined && parsed.cancelReason === undefined) {
					messages.pop()
					continue
				}
			} catch {
				// Leave malformed entries untouched
			}
		}
		break
	}
}

/**
 * Builds independent, protocol-consistent UI and API conversation snapshots for a forked task.
 *
 * When `upToTs` is provided, keeps UI messages through that message (and its paired
 * `ask: "completion_result"` when present), preserves the assistant API message produced in the
 * same turn (whose timestamp is recorded after streaming completes), and cleans up any orphaned
 * condense/truncation metadata from removed later turns.
 */
export function buildForkedTaskData({
	sourceHistoryItem,
	uiMessages,
	apiMessages,
	newTaskId,
	taskNumber,
	upToTs,
	now = Date.now(),
	forkTitlePrefix = "Fork",
}: BuildForkedTaskDataOptions): ForkedTaskData {
	const clonedUi = structuredClone(uiMessages)
	const clonedApi = structuredClone(apiMessages)

	let slicedUi: ClineMessage[]
	let removedUi: ClineMessage[] = []
	let nextTurnBoundaryTs: number | undefined

	if (upToTs !== undefined) {
		const targetIndex = clonedUi.findIndex((msg) => msg.ts === upToTs)
		if (targetIndex === -1) {
			throw new Error(`Message with timestamp ${upToTs} not found in conversation`)
		}

		let cutoffIndex = targetIndex
		const targetMessage = clonedUi[targetIndex]
		if (
			targetMessage?.type === "say" &&
			targetMessage.say === "completion_result" &&
			clonedUi[targetIndex + 1]?.type === "ask" &&
			clonedUi[targetIndex + 1]?.ask === "completion_result"
		) {
			cutoffIndex = targetIndex + 1
		}

		slicedUi = clonedUi.slice(0, cutoffIndex + 1)
		removedUi = clonedUi.slice(cutoffIndex + 1)
		stripTrailingResumeAsks(slicedUi)

		if (slicedUi.length > 0 && slicedUi[slicedUi.length - 1].partial) {
			slicedUi[slicedUi.length - 1] = { ...slicedUi[slicedUi.length - 1], partial: false }
		}

		const nextBoundary = removedUi.find((msg) => typeof msg.ts === "number" && isNextTurnBoundaryMessage(msg))
		nextTurnBoundaryTs = nextBoundary?.ts
	} else {
		slicedUi = clonedUi
		stripTrailingTransientMessagesForFullFork(slicedUi)
	}

	const removedCondenseIds = new Set<string>()
	const removedTruncationIds = new Set<string>()
	for (const msg of removedUi) {
		if (msg.say === "condense_context" && msg.contextCondense?.condenseId) {
			removedCondenseIds.add(msg.contextCondense.condenseId)
		}
		if (msg.say === "sliding_window_truncation" && msg.contextTruncation?.truncationId) {
			removedTruncationIds.add(msg.contextTruncation.truncationId)
		}
	}

	let slicedApi =
		nextTurnBoundaryTs !== undefined
			? clonedApi.filter((msg) => typeof msg.ts !== "number" || msg.ts < nextTurnBoundaryTs!)
			: clonedApi

	if (removedCondenseIds.size > 0) {
		slicedApi = slicedApi.filter(
			(msg) => !(msg.isSummary && msg.condenseId && removedCondenseIds.has(msg.condenseId)),
		)
	}
	if (removedTruncationIds.size > 0) {
		slicedApi = slicedApi.filter(
			(msg) => !(msg.isTruncationMarker && msg.truncationId && removedTruncationIds.has(msg.truncationId)),
		)
	}
	if (removedUi.length > 0) {
		slicedApi = cleanupAfterTruncation(slicedApi)
	}

	const lastRelevantUi = [...slicedUi]
		.reverse()
		.find((msg) => !(msg.ask === "resume_task" || msg.ask === "resume_completed_task"))
	const isCompleted =
		upToTs !== undefined
			? lastRelevantUi?.ask === "completion_result" || lastRelevantUi?.say === "completion_result"
			: sourceHistoryItem.status === "completed" || lastRelevantUi?.ask === "completion_result"

	const title = formatForkTitle(sourceHistoryItem, forkTitlePrefix)
	const historyItem: HistoryItem = {
		id: newTaskId,
		forkedFromTaskId: sourceHistoryItem.id,
		...(upToTs !== undefined ? { forkSourceTs: upToTs } : {}),
		number: taskNumber,
		ts: lastRelevantUi?.ts ?? now,
		task: sourceHistoryItem.task || slicedUi[0]?.text?.trim() || "",
		...(title ? { title } : {}),
		tokensIn: sourceHistoryItem.tokensIn,
		tokensOut: sourceHistoryItem.tokensOut,
		...(sourceHistoryItem.cacheWrites !== undefined ? { cacheWrites: sourceHistoryItem.cacheWrites } : {}),
		...(sourceHistoryItem.cacheReads !== undefined ? { cacheReads: sourceHistoryItem.cacheReads } : {}),
		totalCost: sourceHistoryItem.totalCost,
		...(sourceHistoryItem.workspace ? { workspace: sourceHistoryItem.workspace } : {}),
		...(sourceHistoryItem.mode ? { mode: sourceHistoryItem.mode } : {}),
		...(sourceHistoryItem.apiConfigName ? { apiConfigName: sourceHistoryItem.apiConfigName } : {}),
		status: isCompleted ? "completed" : "interrupted",
		...(sourceHistoryItem.attachedMcpToolNames
			? { attachedMcpToolNames: [...sourceHistoryItem.attachedMcpToolNames] }
			: {}),
		...(sourceHistoryItem.mcpToolSelectionEpoch !== undefined
			? { mcpToolSelectionEpoch: sourceHistoryItem.mcpToolSelectionEpoch }
			: {}),
		...(sourceHistoryItem.mcpToolSelectionMessageIndex !== undefined
			? { mcpToolSelectionMessageIndex: sourceHistoryItem.mcpToolSelectionMessageIndex }
			: {}),
		...(sourceHistoryItem.mcpToolSelectionCursorEpoch !== undefined
			? { mcpToolSelectionCursorEpoch: sourceHistoryItem.mcpToolSelectionCursorEpoch }
			: {}),
	}

	return {
		historyItem,
		uiMessages: slicedUi,
		apiMessages: slicedApi,
		title,
	}
}
