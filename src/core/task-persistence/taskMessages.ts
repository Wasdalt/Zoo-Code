import * as fs from "fs/promises"
import * as path from "path"

import type { ClineMessage } from "@roo-code/types"

import { safeWriteJson, type SafeWriteJsonTraceStage } from "../../utils/safeWriteJson"
import { GlobalFileNames } from "../../shared/globalFileNames"
import { getTaskDirectoryPath } from "../../utils/storage"
import { ensureMessageIdentifiers, mergeClineMessageSnapshots } from "./mergeMessageSnapshots"
import { formatErrorDetail, getErrorCode, readFileWithMissingRetry } from "./readFileWithMissingRetry"
import { tracePersistenceEvent, type PersistenceTraceStage } from "./persistenceTrace"

const uiMessagesTraceStages: Record<SafeWriteJsonTraceStage, PersistenceTraceStage> = {
	recover: "ui-messages-recovery",
	"write-start": "ui-messages-write-start",
	"backup-rename": "ui-messages-backup-rename",
	"replacement-rename": "ui-messages-replacement-rename",
	"write-complete": "ui-messages-write-complete",
}


// --- Incremental UI-message journal (large histories only) ---
// For long streaming tasks the full ui_messages.json (multi-MB) was rewritten
// on nearly every step. Above JOURNAL_THRESHOLD_MESSAGES, saveTaskMessages
// keeps ui_messages.json as a checkpoint and appends only changed/new
// messages (by messageId) to a JSONL journal; readTaskMessages replays the
// journal over the checkpoint with the same merge used by full writes.
// A torn final journal line (crash mid-append) is ignored on read. Rollback /
// overwrite saves (merge=false) and small histories keep the old full-write
// behaviour and clear any journal.
const JOURNAL_THRESHOLD_MESSAGES = 200
const JOURNAL_MAX_DELTAS = 200
const JOURNAL_CHECKPOINT_BYTES = 512 * 1024

type JournalCacheEntry = {
	checkpointMtimeMs: number
	checkpointSize: number
	messages: ClineMessage[]
	deltaCount: number
}

const journalCache = new Map<string, JournalCacheEntry>()
const journalLocks = new Map<string, Promise<void>>()

async function withJournalLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
	const key = path.resolve(filePath)
	const previous = journalLocks.get(key) ?? Promise.resolve()
	let release!: () => void
	const current = new Promise<void>((resolve) => {
		release = resolve
	})
	const chain = previous.then(() => current)
	journalLocks.set(key, chain)
	await previous.catch(() => {})
	try {
		return await fn()
	} finally {
		release()
		if (journalLocks.get(key) === chain) journalLocks.delete(key)
	}
}

function journalMessageKey(msg: ClineMessage): string {
	const rec = msg as unknown as Record<string, unknown>
	if (typeof rec.messageId === "string" && rec.messageId) return rec.messageId
	return `ts:${String(rec.ts ?? "")}`
}

function changedMessages(before: ClineMessage[], after: ClineMessage[]): ClineMessage[] {
	const beforeByKey = new Map<string, string>()
	for (const msg of before) beforeByKey.set(journalMessageKey(msg), JSON.stringify(msg))
	return after.filter((msg) => beforeByKey.get(journalMessageKey(msg)) !== JSON.stringify(msg))
}

async function readJournalBatches(journalPath: string): Promise<ClineMessage[][]> {
	let content: string
	try {
		content = await fs.readFile(journalPath, "utf8")
	} catch {
		return []
	}
	const batches: ClineMessage[][] = []
	for (const line of content.split("\n")) {
		const trimmed = line.trim()
		if (!trimmed) continue
		try {
			const parsed = JSON.parse(trimmed)
			if (Array.isArray(parsed)) batches.push(parsed as ClineMessage[])
		} catch {
			// Torn final append (crash mid-write): ignore it and anything after.
			break
		}
	}
	return batches
}

async function applyJournalBatches(messages: ClineMessage[], batches: ClineMessage[][]): Promise<ClineMessage[]> {
	let merged = messages
	for (const batch of batches) {
		merged = mergeClineMessageSnapshots(merged, batch) as ClineMessage[]
	}
	return merged
}

async function statOrNull(filePath: string): Promise<{ mtimeMs: number; size: number } | null> {
	try {
		const stat = await fs.stat(filePath)
		return { mtimeMs: stat.mtimeMs, size: stat.size }
	} catch {
		return null
	}
}

async function loadJournalState(
	filePath: string,
	journalPath: string,
): Promise<JournalCacheEntry | null> {
	const key = path.resolve(filePath)
	const stat = await statOrNull(filePath)
	if (!stat) {
		journalCache.delete(key)
		return null
	}
	const cached = journalCache.get(key)
	if (cached && cached.checkpointMtimeMs === stat.mtimeMs && cached.checkpointSize === stat.size) {
		return cached
	}
	let parsed: unknown
	try {
		parsed = JSON.parse(await fs.readFile(filePath, "utf8"))
	} catch {
		return null
	}
	if (!Array.isArray(parsed)) return null
	const batches = await readJournalBatches(journalPath)
	const messages = await applyJournalBatches(parsed as ClineMessage[], batches)
	const entry: JournalCacheEntry = {
		checkpointMtimeMs: stat.mtimeMs,
		checkpointSize: stat.size,
		messages,
		deltaCount: batches.reduce((sum, batch) => sum + batch.length, 0),
	}
	journalCache.set(key, entry)
	return entry
}

async function refreshJournalCacheAfterCheckpoint(
	filePath: string,
	messages: ClineMessage[],
): Promise<void> {
	const stat = await statOrNull(filePath)
	journalCache.set(path.resolve(filePath), {
		checkpointMtimeMs: stat?.mtimeMs ?? -1,
		checkpointSize: stat?.size ?? -1,
		messages,
		deltaCount: 0,
	})
}

async function appendJournalBatch(journalPath: string, batch: ClineMessage[]): Promise<void> {
	await fs.mkdir(path.dirname(journalPath), { recursive: true })
	const handle = await fs.open(journalPath, "a")
	try {
		await handle.write(`${JSON.stringify(batch)}\n`)
		await handle.sync()
	} finally {
		await handle.close()
	}
}

async function truncateJournalFile(journalPath: string): Promise<void> {
	await fs.mkdir(path.dirname(journalPath), { recursive: true })
	await fs.writeFile(journalPath, "", "utf8")
}

async function removeJournalFile(journalPath: string): Promise<void> {
	try {
		await fs.unlink(journalPath)
	} catch {
		// No journal (the common small-task path) — nothing to clear.
	}
}

export type TaskMessagesReadErrorKind = "not_found" | "invalid" | "io_error"

export class TaskMessagesReadError extends Error {
	constructor(
		public readonly kind: TaskMessagesReadErrorKind,
		message: string,
		public readonly originalError?: unknown,
	) {
		super(message)
		this.name = "TaskMessagesReadError"
	}
}

export type ReadTaskMessagesOptions = {
	taskId: string
	globalStoragePath: string
}

export async function readTaskMessages({
	taskId,
	globalStoragePath,
}: ReadTaskMessagesOptions): Promise<ClineMessage[]> {
	const taskDir = await getTaskDirectoryPath(globalStoragePath, taskId)
	const filePath = path.join(taskDir, GlobalFileNames.uiMessages)

	let fileContent: string
	try {
		fileContent = await readFileWithMissingRetry(filePath)
	} catch (error) {
		const kind = getErrorCode(error) === "ENOENT" ? "not_found" : "io_error"
		throw new TaskMessagesReadError(
			kind,
			`Failed to read task messages for ${taskId} at ${filePath}${formatErrorDetail(error)}`,
			error,
		)
	}

	let parsedData: unknown
	try {
		parsedData = JSON.parse(fileContent)
	} catch (error) {
		throw new TaskMessagesReadError(
			"invalid",
			`Failed to parse task messages for ${taskId} at ${filePath}${formatErrorDetail(error)}`,
			error,
		)
	}

	if (!Array.isArray(parsedData)) {
		throw new TaskMessagesReadError(
			"invalid",
			`Task messages for ${taskId} at ${filePath} must be an array, got ${typeof parsedData}`,
		)
	}

	const journalPath = path.join(taskDir, GlobalFileNames.uiMessagesJournal)
	// Stat first: most tasks have no journal, and this avoids a pointless
	// (and, in tests, mock-counted) read attempt on every load.
	if ((await statOrNull(journalPath)) === null) return parsedData
	const batches = await readJournalBatches(journalPath)
	if (batches.length === 0) return parsedData
	return applyJournalBatches(parsedData as ClineMessage[], batches)
}

export type SaveTaskMessagesOptions = {
	messages: ClineMessage[]
	taskId: string
	globalStoragePath: string
	merge?: boolean
}

export async function saveTaskMessages({
	messages,
	taskId,
	globalStoragePath,
	merge = false,
}: SaveTaskMessagesOptions): Promise<ClineMessage[]> {
	ensureMessageIdentifiers(messages)
	const taskDir = await getTaskDirectoryPath(globalStoragePath, taskId)
	const filePath = path.join(taskDir, GlobalFileNames.uiMessages)
	const journalPath = path.join(taskDir, GlobalFileNames.uiMessagesJournal)
	const trace = (event: SafeWriteJsonTraceStage | { stage: SafeWriteJsonTraceStage; detail?: string }) =>
		tracePersistenceEvent(
			uiMessagesTraceStages[(event as { stage: SafeWriteJsonTraceStage }).stage],
			{
				taskId,
				filePath,
				detail: (event as { detail?: string }).detail,
			},
		)

	if (!merge || messages.length < JOURNAL_THRESHOLD_MESSAGES) {
		let savedMessages = messages
		await safeWriteJson(filePath, messages, {
			...(merge && {
				merge: (existing, incoming) => {
					savedMessages = mergeClineMessageSnapshots(existing, incoming) as ClineMessage[]
					return savedMessages
				},
			}),
			trace,
		})
		// Full write supersedes any journal: stale deltas must never replay
		// over a checkpoint that already contains their effect (or replaces it).
		await removeJournalFile(journalPath)
		journalCache.delete(path.resolve(filePath))
		return savedMessages
	}

	return withJournalLock(filePath, async () => {
		const cached = await loadJournalState(filePath, journalPath)
		if (!cached) {
			await safeWriteJson(filePath, messages, { trace })
			await truncateJournalFile(journalPath)
			await refreshJournalCacheAfterCheckpoint(filePath, messages)
			return messages
		}
		const merged = mergeClineMessageSnapshots(cached.messages, messages) as ClineMessage[]
		const changed = changedMessages(cached.messages, merged)
		if (changed.length === 0) {
			cached.messages = merged
			return merged
		}
		const changedBytes = changed.reduce((sum, msg) => sum + JSON.stringify(msg).length, 0)
		if (cached.deltaCount + changed.length >= JOURNAL_MAX_DELTAS || changedBytes >= JOURNAL_CHECKPOINT_BYTES) {
			await safeWriteJson(filePath, merged, { trace })
			await truncateJournalFile(journalPath)
			await refreshJournalCacheAfterCheckpoint(filePath, merged)
			return merged
		}
		await appendJournalBatch(journalPath, changed)
		cached.messages = merged
		cached.deltaCount += changed.length
		return merged
	})
}
