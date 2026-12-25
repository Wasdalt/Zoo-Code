import { Anthropic } from "@anthropic-ai/sdk"
import crypto from "crypto"

import { TelemetryService } from "@roo-code/telemetry"

import { ApiHandler, ApiHandlerCreateMessageMetadata } from "../../api"
import {
	MAX_CONDENSE_THRESHOLD,
	MIN_CONDENSE_THRESHOLD,
	buildTaskStateCapsule,
	summarizeConversation,
	SummarizeResponse,
} from "../condense"
import { ApiMessage } from "../task-persistence/apiMessages"
import { ANTHROPIC_DEFAULT_MAX_TOKENS } from "@roo-code/types"
import { RooIgnoreController } from "../ignore/RooIgnoreController"

/**
 * Context Management
 *
 * This module provides Context Management for conversations, combining:
 * - Intelligent condensation of prior messages when approaching configured thresholds
 * - Sliding window truncation as a fallback when necessary
 *
 * Behavior and exports are preserved exactly from the previous sliding-window implementation.
 */

/**
 * Default percentage of the context window to use as a buffer when deciding when to truncate.
 * Used by Context Management to determine when to trigger condensation or (fallback) sliding window truncation.
 */
export const TOKEN_BUFFER_PERCENTAGE = 0.1

/**
 * Counts tokens for user content using the provider's token counting implementation.
 *
 * @param {Array<Anthropic.Messages.ContentBlockParam>} content - The content to count tokens for
 * @param {ApiHandler} apiHandler - The API handler to use for token counting
 * @returns {Promise<number>} A promise resolving to the token count
 */
export async function estimateTokenCount(
	content: Array<Anthropic.Messages.ContentBlockParam>,
	apiHandler: ApiHandler,
): Promise<number> {
	if (!content || content.length === 0) return 0
	return apiHandler.countTokens(content)
}

/**
 * Computes the percentage of the context budget consumed by the prior context.
 *
 * Default: divide by the full context window. Opt-in (vscode-lm) divides by available input
 * (window minus reserved output); an unknown/unlimited reserve (maxTokens -1) falls back to the
 * full window. Shared by `willManageContext` and `manageContext` so the two stay in lockstep.
 */
function computeContextPercent({
	prevContextTokens,
	contextWindow,
	maxTokens,
	useAvailableInputForContextPercent,
}: {
	prevContextTokens: number
	contextWindow: number
	maxTokens?: number | null
	useAvailableInputForContextPercent?: boolean
	/**
	 * Forces condensation or truncation even if estimated usage is below the configured threshold
	 * (e.g. when the API returned a real context-window-exceeded error despite inflated metadata).
	 */
	forceReduce?: boolean
}): number {
	if (!useAvailableInputForContextPercent) {
		return (100 * prevContextTokens) / contextWindow
	}
	const reservedForOutput = maxTokens && maxTokens > 0 ? maxTokens : 0
	const availableInputTokens = contextWindow - reservedForOutput
	return availableInputTokens > 0 ? (100 * prevContextTokens) / availableInputTokens : 100
}

/**
 * Result of truncation operation, includes the truncation ID for UI events.
 */
export type TruncationResult = {
	messages: ApiMessage[]
	truncationId: string
	messagesRemoved: number
}

/**
 * Truncates a conversation by tagging messages as hidden instead of removing them.
 *
 * The first message is always retained, and a specified fraction (rounded to an even number)
 * of messages from the beginning (excluding the first) is tagged with truncationParent.
 * A truncation marker is inserted to track where truncation occurred.
 *
 * This implements non-destructive sliding window truncation, allowing messages to be
 * restored if the user rewinds past the truncation point.
 *
 * @param {ApiMessage[]} messages - The conversation messages.
 * @param {number} fracToRemove - The fraction (between 0 and 1) of messages (excluding the first) to hide.
 * @param {string} taskId - The task ID for the conversation, used for telemetry
 * @param {object} [options] - Optional token-target mode: hide messages from the start
 *   (skipping the first visible one) until the kept visible weight drops to
 *   `targetKeptWeightFraction` of its current value. Message-count mode above is
 *   kept when this is not provided.
 * @returns {TruncationResult} Object containing the tagged messages, truncation ID, and count of messages removed.
 */
function apiMessageText(msg: ApiMessage): string {
	const content: unknown = msg.content
	if (typeof content === "string") return content
	if (Array.isArray(content)) {
		return content
			.map((block) => {
				if (block && typeof block === "object" && (block as { type?: unknown }).type === "text") {
					const text = (block as { text?: unknown }).text
					return typeof text === "string" ? text : ""
				}
				return ""
			})
			.join("\n")
	}
	return ""
}

const MAX_PRESERVED_CONSTRAINT_CHARS = 600
const MAX_PRESERVED_CONSTRAINTS_TOTAL_CHARS = 1800

export type TruncateConversationOptions = {
	/** Fraction of the current visible weight to keep (0..1). */
	targetKeptWeightFraction?: number
}

/** Cheap content-size proxy for a message (chars), used only on the truncation path. */
export function apiMessageWeight(msg: ApiMessage): number {
	const content: unknown = msg.content
	if (typeof content === "string") return Math.max(1, content.length)
	if (Array.isArray(content)) {
		let total = 0
		for (const block of content as unknown as Array<Record<string, unknown>>) {
			if (typeof block?.text === "string") total += block.text.length
			else if (block?.type === "tool_use") total += JSON.stringify(block.input ?? "").length
			else if (block?.type === "tool_result") {
				const resultContent = block.content
				if (typeof resultContent === "string") total += resultContent.length
				else if (Array.isArray(resultContent)) {
					for (const part of resultContent as unknown as Array<Record<string, unknown>>) {
						if (typeof part?.text === "string") total += part.text.length
					}
				}
			} else {
				total += JSON.stringify(block ?? "").length
			}
		}
		return Math.max(1, total)
	}
	try {
		return Math.max(1, JSON.stringify(content ?? "").length)
	} catch {
		return 1
	}
}

export function truncateConversation(
	messages: ApiMessage[],
	fracToRemove: number,
	taskId: string,
	options?: TruncateConversationOptions,
): TruncationResult {
	TelemetryService.instance.captureSlidingWindowTruncation(taskId)

	const truncationId = crypto.randomUUID()

	// Filter to only visible messages, mirroring the sink's fresh-start slice
	// (getEffectiveApiHistory): when a summary exists, the API receives only the
	// messages from the latest summary onward, so candidates start there, at the
	// summary itself. The summary is the first candidate and the skip-first rule
	// below keeps it untagged — excluding it split tool_use/tool_result pairs
	// (PR 2647 review round 4). With no summary, every non-truncated, non-marker
	// message stays a candidate, orphaned condenseParent tags included.
	// We need to track original indices to correctly tag messages in the full array
	let lastSummaryIndex = -1
	// Stryker disable next-line EqualityOperator: equivalent mutant, the unscanned index 0 matters only when it holds the latest summary, and the clamp below then yields the same boundary 0 (boundary is the sole consumer)
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i].isSummary) {
			lastSummaryIndex = i
			break
		}
	}
	// Stryker disable next-line ConditionalExpression: equivalent mutant, without a summary the fallback gives boundary -1, and the sole consumer (index >= boundary) treats -1 and 0 alike for non-negative indices
	const boundary = lastSummaryIndex === -1 ? 0 : lastSummaryIndex
	const visibleIndices: number[] = []
	messages.forEach((msg, index) => {
		if (index >= boundary && !msg.truncationParent && !msg.isTruncationMarker) {
			visibleIndices.push(index)
		}
	})

	// Calculate how many visible messages to truncate (excluding first visible message).
	// Legacy mode removes a fraction of the message *count*; that saws badly when
	// message sizes vary (one huge tool_result vs many tiny turns): removing half
	// the messages can remove almost no tokens, so the next turn truncates again.
	// Token-target mode instead walks from the start until the kept visible
	// weight reaches the requested fraction of its current value.
	const visibleCount = visibleIndices.length
	const rawMessagesToRemove = Math.floor((visibleCount - 1) * fracToRemove)
	let messagesToRemove = rawMessagesToRemove - (rawMessagesToRemove % 2)

	if (options?.targetKeptWeightFraction !== undefined && visibleCount >= 10) {
		const keptFraction = Math.min(0.95, Math.max(0.1, options.targetKeptWeightFraction))
		const weights = visibleIndices.map((index) => apiMessageWeight(messages[index]))
		const totalWeight = weights.reduce((sum, weight) => sum + weight, 0)
		// Only engage token targeting on large histories with substantial weight;
		// small/short histories keep the exact legacy count-based behaviour.
		if (totalWeight >= 50000) {
			// Position 0 is always kept (skip-first). Keep at least the last two
			// visible messages (recent tool pair) as the live tail.
			const maxRemovableRaw = Math.max(0, visibleCount - 3)
			const maxRemovable = maxRemovableRaw - (maxRemovableRaw % 2)
			let removedWeight = 0
			let countByWeight = 0
			for (let i = 1; i < weights.length && countByWeight < maxRemovable; i++) {
				if (totalWeight - removedWeight <= totalWeight * keptFraction) break
				removedWeight += weights[i]
				countByWeight++
			}
			// Round up to an even count (tool_use/tool_result pairs).
			const evenTarget = countByWeight % 2 === 0 ? countByWeight : countByWeight + 1
			// Never remove fewer than the legacy count-based step; token targeting
			// only ever *expands* the step when a few huge messages sit in the kept
			// half (the sawtooth case), capped so the recent tail stays visible.
			const cap = Math.max(messagesToRemove, Math.min(maxRemovable, Math.max(evenTarget, messagesToRemove)))
			messagesToRemove = Math.min(Math.max(evenTarget, messagesToRemove), cap)
			if (messagesToRemove > 0 && messagesToRemove % 2 !== 0) messagesToRemove--
		}
	}

	if (messagesToRemove <= 0) {
		// Nothing to truncate
		return {
			messages,
			truncationId,
			messagesRemoved: 0,
		}
	}

	// Get the indices of visible messages to truncate (skip first visible, take next N)
	const indicesToTruncate = new Set(visibleIndices.slice(1, messagesToRemove + 1))

	// Tag messages that are being "truncated" (hidden from API calls)
	const taggedMessages = messages.map((msg, index) => {
		if (indicesToTruncate.has(index)) {
			return { ...msg, truncationParent: truncationId }
		}
		return msg
	})

	// If all visible messages except the first are truncated, insert marker at the end
	const firstKeptVisibleIndex = visibleIndices[messagesToRemove + 1] ?? taggedMessages.length

	// Insert truncation marker at the actual boundary (between last truncated and first kept)
	const firstKeptTs = messages[firstKeptVisibleIndex]?.ts ?? Date.now()
	// Sliding-window truncation must not silently drop the user's standing
	// instructions ("do not commit", "do not create helper scripts", ...).
	// Carry the most recent user constraints from the hidden region into the
	// marker so they survive in context after earlier turns are hidden.
	const hiddenConstraints: string[] = []
	let hiddenConstraintsChars = 0
	for (const index of [...indicesToTruncate].sort((a, b) => b - a)) {
		if (hiddenConstraints.length >= 3 || hiddenConstraintsChars >= MAX_PRESERVED_CONSTRAINTS_TOTAL_CHARS) break
		const msg = messages[index]
		if (!msg || msg.role !== "user" || msg.isTruncationMarker) continue
		const text = apiMessageText(msg).trim()
		if (!text) continue
		const snippet = text.length > MAX_PRESERVED_CONSTRAINT_CHARS ? `${text.slice(0, MAX_PRESERVED_CONSTRAINT_CHARS)}…` : text
		hiddenConstraints.unshift(snippet)
		hiddenConstraintsChars += snippet.length
	}

	const stateCapsule = buildTaskStateCapsule(messages)
	const truncationMarker: ApiMessage = {
		role: "user",
		content: [
			`[Sliding window truncation: ${messagesToRemove} messages hidden to reduce context]`,
			...(hiddenConstraints.length
				? [
						`User constraints from hidden messages (still in effect):\n${hiddenConstraints
							.map((c) => `- ${c}`)
							.join("\n")}`,
					]
				: []),
			...(stateCapsule ? [stateCapsule] : []),
		].join("\n\n"),
		ts: firstKeptTs - 1,
		isTruncationMarker: true,
		truncationId,
	}

	// Insert marker at the boundary position
	// Find where to insert: right before the first kept visible message
	const insertPosition = firstKeptVisibleIndex
	const result = [
		...taggedMessages.slice(0, insertPosition),
		truncationMarker,
		...taggedMessages.slice(insertPosition),
	]

	return {
		messages: result,
		truncationId,
		messagesRemoved: messagesToRemove,
	}
}

/**
 * Options for checking if context management will likely run.
 * A subset of ContextManagementOptions with only the fields needed for threshold calculation.
 */
export type WillManageContextOptions = {
	totalTokens: number
	contextWindow: number
	maxTokens?: number | null
	autoCondenseContext: boolean
	autoCondenseContextPercent: number
	profileThresholds: Record<string, number>
	currentProfileId: string
	lastMessageTokens: number
	/**
	 * Opt-in (vscode-lm): measure the condense percentage against available input space
	 * (contextWindow - reserved output) instead of the full window. Others leave it undefined.
	 */
	useAvailableInputForContextPercent?: boolean
	/**
	 * Forces condensation or truncation even if estimated usage is below the configured threshold
	 * (e.g. when the API returned a real context-window-exceeded error despite inflated metadata).
	 */
	forceReduce?: boolean
}

/**
 * Checks whether context management (condensation or truncation) will likely run based on current token usage.
 *
 * This is useful for showing UI indicators before `manageContext` is actually called,
 * without duplicating the threshold calculation logic.
 *
 * @param {WillManageContextOptions} options - The options for threshold calculation
 * @returns {boolean} True if context management will likely run, false otherwise
 */
export function willManageContext({
	totalTokens,
	contextWindow,
	maxTokens,
	autoCondenseContext,
	autoCondenseContextPercent,
	profileThresholds,
	currentProfileId,
	lastMessageTokens,
	useAvailableInputForContextPercent,
}: WillManageContextOptions): boolean {
	if (!autoCondenseContext) {
		// When auto-condense is disabled, only truncation can occur
		// vscode-lm reports maxTokens: -1 (unlimited); a negative reserve must not distort the window math.
		const reservedTokens = maxTokens && maxTokens > 0 ? maxTokens : ANTHROPIC_DEFAULT_MAX_TOKENS
		const prevContextTokens = totalTokens + lastMessageTokens
		const allowedTokens = contextWindow * (1 - TOKEN_BUFFER_PERCENTAGE) - reservedTokens
		return prevContextTokens > allowedTokens
	}

	// vscode-lm reports maxTokens: -1 (unlimited); a negative reserve must not distort the window math.
	const reservedTokens = maxTokens && maxTokens > 0 ? maxTokens : ANTHROPIC_DEFAULT_MAX_TOKENS
	const prevContextTokens = totalTokens + lastMessageTokens
	const allowedTokens = contextWindow * (1 - TOKEN_BUFFER_PERCENTAGE) - reservedTokens

	// Determine the effective threshold to use
	let effectiveThreshold = autoCondenseContextPercent
	const profileThreshold = profileThresholds[currentProfileId]
	if (profileThreshold !== undefined) {
		if (profileThreshold === -1) {
			effectiveThreshold = autoCondenseContextPercent
		} else if (profileThreshold >= MIN_CONDENSE_THRESHOLD && profileThreshold <= MAX_CONDENSE_THRESHOLD) {
			effectiveThreshold = profileThreshold
		}
		// Invalid values fall back to global setting (effectiveThreshold already set)
	}

	const contextPercent = computeContextPercent({
		prevContextTokens,
		contextWindow,
		maxTokens,
		useAvailableInputForContextPercent,
	})
	return contextPercent >= effectiveThreshold || prevContextTokens > allowedTokens
}

/**
 * Context Management: Conditionally manages the conversation context when approaching limits.
 *
 * Attempts intelligent condensation of prior messages when thresholds are reached.
 * Falls back to sliding window truncation if condensation is unavailable or fails.
 *
 * @param {ContextManagementOptions} options - The options for truncation/condensation
 * @returns {Promise<ApiMessage[]>} The original, condensed, or truncated conversation messages.
 */

export type ContextManagementOptions = {
	messages: ApiMessage[]
	totalTokens: number
	contextWindow: number
	maxTokens?: number | null
	apiHandler: ApiHandler
	autoCondenseContext: boolean
	autoCondenseContextPercent: number
	systemPrompt: string
	taskId: string
	customCondensingPrompt?: string
	profileThresholds: Record<string, number>
	currentProfileId: string
	/** Optional metadata to pass through to the condensing API call (tools, taskId, etc.) */
	metadata?: ApiHandlerCreateMessageMetadata
	/** Optional environment details string to include in the condensed summary */
	environmentDetails?: string
	/** Optional array of file paths read by Roo during the task (will be folded via tree-sitter) */
	filesReadByRoo?: string[]
	/** Optional current working directory for resolving file paths (required if filesReadByRoo is provided) */
	cwd?: string
	/** Optional controller for file access validation */
	rooIgnoreController?: RooIgnoreController
	/**
	 * Opt-in (vscode-lm): measure the condense percentage against available input space
	 * (contextWindow - reserved output) instead of the full window. Others leave it undefined.
	 */
	useAvailableInputForContextPercent?: boolean
	/**
	 * Forces condensation or truncation even if estimated usage is below the configured threshold
	 * (e.g. when the API returned a real context-window-exceeded error despite inflated metadata).
	 */
	forceReduce?: boolean
}

export type ContextCompactionReason = "summarize" | "summarize-retry" | "truncate-fallback" | "capsule-only" | "none"

export type ContextManagementResult = SummarizeResponse & {
	prevContextTokens: number
	compactionReason?: ContextCompactionReason
	truncationId?: string
	messagesRemoved?: number
	newContextTokensAfterTruncation?: number
}

/**
 * Conditionally manages conversation context (condense and fallback truncation).
 *
 * @param {ContextManagementOptions} options - The options for truncation/condensation
 * @returns {Promise<ApiMessage[]>} The original, condensed, or truncated conversation messages.
 */
export async function manageContext({
	messages,
	totalTokens,
	contextWindow,
	maxTokens,
	apiHandler,
	autoCondenseContext,
	autoCondenseContextPercent,
	systemPrompt,
	taskId,
	customCondensingPrompt,
	profileThresholds,
	currentProfileId,
	metadata,
	environmentDetails,
	filesReadByRoo,
	cwd,
	rooIgnoreController,
	useAvailableInputForContextPercent,
	forceReduce = false,
}: ContextManagementOptions): Promise<ContextManagementResult> {
	let error: string | undefined
	let errorDetails: string | undefined
	let cost = 0
	// Calculate the maximum tokens reserved for response
	// vscode-lm reports maxTokens: -1 (unlimited); a negative reserve must not distort the window math.
	const reservedTokens = maxTokens && maxTokens > 0 ? maxTokens : ANTHROPIC_DEFAULT_MAX_TOKENS

	// Estimate tokens for the last message (which is always a user message)
	const lastMessage = messages[messages.length - 1]
	const lastMessageContent = lastMessage.content
	const lastMessageTokens = Array.isArray(lastMessageContent)
		? await estimateTokenCount(lastMessageContent, apiHandler)
		: await estimateTokenCount([{ type: "text", text: lastMessageContent as string }], apiHandler)

	// Calculate total effective tokens (totalTokens never includes the last message)
	const prevContextTokens = totalTokens + lastMessageTokens

	// Calculate available tokens for conversation history
	// Truncate if we're within TOKEN_BUFFER_PERCENTAGE of the context window
	const allowedTokens = contextWindow * (1 - TOKEN_BUFFER_PERCENTAGE) - reservedTokens

	// Determine the effective threshold to use
	let effectiveThreshold = autoCondenseContextPercent
	const profileThreshold = profileThresholds[currentProfileId]
	if (profileThreshold !== undefined) {
		if (profileThreshold === -1) {
			// Special case: -1 means inherit from global setting
			effectiveThreshold = autoCondenseContextPercent
		} else if (profileThreshold >= MIN_CONDENSE_THRESHOLD && profileThreshold <= MAX_CONDENSE_THRESHOLD) {
			// Valid custom threshold
			effectiveThreshold = profileThreshold
		} else {
			// Invalid threshold value, fall back to global setting
			console.warn(
				`Invalid profile threshold ${profileThreshold} for profile "${currentProfileId}". Using global default of ${autoCondenseContextPercent}%`,
			)
			effectiveThreshold = autoCondenseContextPercent
		}
	}
	// If no specific threshold is found for the profile, fall back to global setting

	const contextPercent = computeContextPercent({
		prevContextTokens,
		contextWindow,
		maxTokens,
		useAvailableInputForContextPercent,
	})
	const needsCompaction = forceReduce || prevContextTokens > allowedTokens || contextPercent >= effectiveThreshold

	// Mandatory-summary override: on a *hard* overflow — the provider reported
	// context exceeded (forceReduce) or usage is far past the usable budget —
	// summarize even when the user disabled auto-condensation. Truncating at
	// that point sawtooths (the next turn re-truncates immediately), which is
	// exactly how long server tasks lost their working picture. Soft
	// overflows with auto-condense off keep the plain truncation behaviour.
	const hardOverflow = forceReduce || prevContextTokens > allowedTokens * 1.5
	const shouldSummarize = needsCompaction && messages.length > 2 && (autoCondenseContext || hardOverflow)

	if (needsCompaction) {
		console.info(
			`[manageContext] compaction needed: tokens=${prevContextTokens} allowed=${allowedTokens} ` +
				`percent=${contextPercent.toFixed(1)} threshold=${effectiveThreshold}% autoCondense=${autoCondenseContext} ` +
				`forceReduce=${forceReduce} messages=${messages.length}`,
		)
		if (!autoCondenseContext && !hardOverflow) {
			console.warn(
				"[manageContext] autoCondenseContext is disabled; sliding-window truncation will be used without a summary",
			)
		}
	}

	// Summary-first policy: when auto-condensation is enabled and compaction is
	// needed, try intelligent condensation first (with one retry on a smaller
	// tail). Bare sliding-window truncation is only the last fallback and
	// carries the deterministic state capsule in its marker.
	if (!autoCondenseContext && hardOverflow && messages.length > 2) {
		console.warn(
			`[manageContext] hard overflow (tokens=${prevContextTokens} allowed=${allowedTokens}); attempting mandatory summary despite autoCondenseContext=off`,
		)
	}
	if (shouldSummarize) {
		const summarizeArgs = {
			apiHandler,
			systemPrompt,
			taskId,
			isAutomaticTrigger: true,
			customCondensingPrompt,
			metadata,
			environmentDetails,
			filesReadByRoo,
			cwd,
			rooIgnoreController,
		}
		let result = await summarizeConversation({ messages, ...summarizeArgs })
		if (result.error) {
			error = result.error
			errorDetails = result.errorDetails
			cost = result.cost
			console.warn(`[manageContext] summarize failed (${result.error}), retrying with reduced history`)
			const retryMessages = messages.length > 6 ? messages.slice(-Math.ceil(messages.length / 2)) : messages
			result = await summarizeConversation({ messages: retryMessages, ...summarizeArgs })
		}
		if (!result.error) {
			return { ...result, prevContextTokens }
		}
		error = result.error
		errorDetails = result.errorDetails
		cost = result.cost
		console.warn(`[manageContext] summarize retry failed (${result.error}), falling back to truncation with state capsule`)
	}

	// Fall back to sliding window truncation if needed (with state capsule).
	// Target the kept weight well below the trigger so the next turn does not
	// immediately re-truncate (the old count-based 50% step sawtoothed on
	// histories dominated by a few huge tool results).
	if (forceReduce || prevContextTokens > allowedTokens) {
		const targetKeptTokens = Math.floor(allowedTokens * 0.7)
		const targetKeptWeightFraction =
			prevContextTokens > 0 ? Math.min(0.85, Math.max(0.2, targetKeptTokens / prevContextTokens)) : 0.5
		console.info(
			`[manageContext] truncation target: keptWeightFraction=${targetKeptWeightFraction.toFixed(2)} ` +
				`(prevTokens=${prevContextTokens} allowed=${allowedTokens})`,
		)
		const truncationResult = truncateConversation(messages, 0.5, taskId, { targetKeptWeightFraction })

		// Calculate new context tokens after truncation by counting the messages the
		// API still receives. The sink's fresh-start slice (getEffectiveApiHistory)
		// starts at the latest summary, so the count covers the summary plus the
		// messages after it; the summary is counted and never a truncation candidate.
		// With no summary, every non-truncated, non-marker message is counted,
		// orphaned condenseParent tags included (PR 2647 review thread).
		const truncatedMessages = truncationResult.messages
		let lastSummaryIndex = -1
		// Stryker disable next-line EqualityOperator: equivalent mutant, the unscanned index 0 matters only when it holds the latest summary, and the clamp below then yields the same boundary 0 (boundary is the sole consumer)
		for (let i = truncatedMessages.length - 1; i >= 0; i--) {
			if (truncatedMessages[i].isSummary) {
				lastSummaryIndex = i
				break
			}
		}
		// Stryker disable next-line ConditionalExpression: equivalent mutant, without a summary the fallback gives boundary -1, and the sole consumer (index >= boundary) treats -1 and 0 alike for non-negative indices
		const boundary = lastSummaryIndex === -1 ? 0 : lastSummaryIndex
		const effectiveMessages = truncatedMessages.filter(
			(msg, index) => index >= boundary && !msg.truncationParent && !msg.isTruncationMarker,
		)

		// Include system prompt tokens so this value matches what we send to the API.
		// Note: `prevContextTokens` is computed locally here (totalTokens + lastMessageTokens).
		let newContextTokensAfterTruncation = await estimateTokenCount(
			[{ type: "text", text: systemPrompt }],
			apiHandler,
		)

		for (const msg of effectiveMessages) {
			const content = msg.content
			if (Array.isArray(content)) {
				newContextTokensAfterTruncation += await estimateTokenCount(content, apiHandler)
			} else if (typeof content === "string") {
				newContextTokensAfterTruncation += await estimateTokenCount(
					[{ type: "text", text: content }],
					apiHandler,
				)
			}
		}

		console.warn(
			`[manageContext] truncation fallback: removed=${truncationResult.messagesRemoved} messages (summary not produced)`,
		)
		return {
			messages: truncationResult.messages,
			prevContextTokens,
			summary: "",
			cost,
			error,
			errorDetails,
			truncationId: truncationResult.truncationId,
			messagesRemoved: truncationResult.messagesRemoved,
			newContextTokensAfterTruncation,
		}
	}
	// No truncation or condensation needed
	return { messages, summary: "", cost, prevContextTokens, error, errorDetails }
}
