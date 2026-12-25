import * as os from "os"
import * as fs from "fs/promises"
import * as path from "path"
import * as crypto from "crypto"
import { execFile } from "child_process"
import { promisify } from "util"
import type OpenAI from "openai"
import type { Anthropic } from "@anthropic-ai/sdk"

import {
	getApiProtocol,
	getModelId,
	isRetiredProvider,
	type ModelInfo,
	type ProviderSettings,
	type ReasoningEffortExtended,
	type SubagentAccessMode,
	type SubagentItemState,
	type SubagentWorkspaceMode,
	type ToolName,
} from "@roo-code/types"
import { resolveAdaptiveReasoningEffort } from "../../api/transform/auto-reasoning"
import { worktreeService } from "@roo-code/core"
import { CodeIndexManagerRegistry } from "../../services/code-index/code-index-manager-registry"

import { buildApiHandler, type ApiHandler } from "../../api"
import type { ApiStreamChunk } from "../../api/transform/stream"
import { formatResponse } from "../prompts/responses"
import { getNativeTools } from "../prompts/tools/native-tools"
import { filterNativeToolsForMode } from "../prompts/tools/filter-tools-for-mode"
import { addCustomInstructions } from "../prompts/sections/custom-instructions"
import { getModeSelection } from "../../shared/modes"
import {
	DEFAULT_SUBAGENT_MAX_TURNS,
	MAX_PARALLEL_SUBAGENTS,
	MAX_SUBAGENT_TURNS,
} from "../prompts/tools/native-tools/run_subagents"
import { NativeToolCallParser } from "../assistant-message/NativeToolCallParser"
import { checkAutoApproval } from "../auto-approval"
import { RooIgnoreController } from "../ignore/RooIgnoreController"
import { RooProtectedController } from "../protect/RooProtectedController"
import { MultiSearchReplaceDiffStrategy } from "../diff/strategies/multi-search-replace"
import { DiffViewProvider } from "../../integrations/editor/DiffViewProvider"
import { listFilesTool } from "../tools/ListFilesTool"
import { readFileTool } from "../tools/ReadFileTool"
import { searchFilesTool } from "../tools/SearchFilesTool"
import { codebaseSearchTool } from "../tools/CodebaseSearchTool"
import { writeToFileTool } from "../tools/WriteToFileTool"
import { applyDiffTool } from "../tools/ApplyDiffTool"
import { editTool } from "../tools/EditTool"
import { editFileTool } from "../tools/EditFileTool"
import { searchReplaceTool } from "../tools/SearchReplaceTool"
import { applyPatchTool } from "../tools/ApplyPatchTool"
import { readCommandOutputTool } from "../tools/ReadCommandOutputTool"
import { fetchUrlTool } from "../tools/FetchUrlTool"
import { webSearchTool } from "../tools/WebSearchTool"
import { getDiagnosticsTool } from "../tools/GetDiagnosticsTool"
import { codeNavigationTool } from "../tools/CodeNavigationTool"
import type { ToolCallbacks } from "../tools/BaseTool"
import type { ToolResponse, ToolUse } from "../../shared/tools"
import { sanitizeToolUseId } from "../../utils/tool-id"
import { pruneOldToolResults } from "../context-management/pruneToolResults"
import type { ApiMessage } from "../task-persistence"
import {
	DEFAULT_STREAM_CHUNK_IDLE_TIMEOUT_MS,
	getApiRequestTimeout,
	getStreamChunkIdleTimeout,
} from "../../api/providers/utils/timeout-config"
import { createTimeoutError } from "../../api/providers/utils/abort-signal"
import { isNonRetryableApiError } from "../../api/providers/utils/error-handler"
import type { Task } from "../task/Task"

const execFileAsync = promisify(execFile)

const SUBAGENT_TIMEOUT_MS = 180_000
export const DEFAULT_SUBAGENT_TOKEN_BUDGET = 400_000
const SUBAGENT_MAX_TRANSIENT_RETRIES = 2
const SUBAGENT_RETRY_BASE_MS = 1_500
const SUBAGENT_RETRY_MAX_MS = 15_000
const COMMAND_TIMEOUT_MS = 30_000
const MAX_COMMAND_OUTPUT_BYTES = 64 * 1024

export const READ_ONLY_SUBAGENT_TOOLS = new Set<string>([
	"read_file",
	"search_files",
	"list_files",
	"codebase_search",
	"fetch_url",
	"web_search",
	"get_diagnostics",
	"code_navigation",
	"subagent_board",
	"attempt_completion",
])

export const WRITE_SUBAGENT_TOOLS = new Set<string>([
	...READ_ONLY_SUBAGENT_TOOLS,
	"write_to_file",
	"apply_diff",
	"edit",
	"edit_file",
	"search_replace",
	"apply_patch",
	"execute_command",
	"read_command_output",
])

const FORBIDDEN_SUBAGENT_TOOLS = new Set<string>([
	"run_subagents",
	"message_subagent",
	"manage_subagent_worktree",
	"new_task",
	"switch_mode",
	"ask_followup_question",
	"present_plan",
	"render_widget",
	"memory_save",
	"schedule",
	"debug_session",
	"browser_action",
	"update_todo_list",
])

const MAX_TOOL_RESULT_CHARS = 12_000
const MAX_SUBAGENT_CONVERSATION_CHARS = 120_000
const MAX_SUBAGENT_CUSTOM_INSTRUCTIONS_CHARS = 16_000

interface SubagentBoardNote {
	fromRole: string
	fromId: string
	note: string
	at: number
}

const MAX_BOARD_NOTES = 40

const SUBAGENT_BOARD_TOOL: OpenAI.Chat.ChatCompletionTool = {
	type: "function",
	function: {
		name: "subagent_board",
		description:
			"Share findings with or read notes posted by sibling subagents running in parallel in this batch (peer-to-peer coordination).",
		strict: true,
		parameters: {
			type: "object",
			properties: {
				action: {
					type: "string",
					enum: ["post", "read"],
					description:
						"'post' publishes a concise finding for siblings; 'read' fetches all notes posted so far",
				},
				note: {
					type: ["string", "null"],
					description: "Finding/message to broadcast when action='post'; pass null for action='read'",
				},
			},
			required: ["action", "note"],
			additionalProperties: false,
		},
	},
}

export interface SubagentTurnUsage {
	inputTokens: number
	outputTokens: number
	cacheWriteTokens: number
	cacheReadTokens: number
	totalCost?: number
}

function getTurnTotalTokens(usage: SubagentTurnUsage, apiProtocol: "anthropic" | "openai"): number {
	// Anthropic reports uncached input separately from cache_creation/cache_read;
	// OpenAI-compatible usage already includes cached tokens inside prompt_tokens.
	const totalInputTokens =
		apiProtocol === "anthropic"
			? usage.inputTokens + usage.cacheWriteTokens + usage.cacheReadTokens
			: Math.max(usage.inputTokens, usage.cacheWriteTokens + usage.cacheReadTokens)
	return totalInputTokens + usage.outputTokens
}

function estimateSubagentTurnTokens(
	systemPrompt: string,
	messages: Anthropic.MessageParam[],
	assistantText: string,
	reasoningText: string,
	toolCalls: ToolUse[],
): number {
	let chars = systemPrompt.length + assistantText.length + reasoningText.length
	try {
		chars += JSON.stringify(messages).length
		if (toolCalls.length > 0) {
			chars += JSON.stringify(toolCalls).length
		}
	} catch {
		// Fallback gracefully when test mocks contain non-serializable payloads.
	}
	return Math.max(1, Math.ceil(chars / 4))
}

interface SubagentSessionRecord {
	id: string
	parentTaskId: string
	role: string
	access: SubagentAccessMode
	workspace: SubagentWorkspaceMode
	effectiveMode: string
	systemPrompt: string
	sandbox: WorkspaceSandbox
	conversation: Anthropic.MessageParam[]
	stateEntry: SubagentItemState
	sharedBoard?: SubagentBoardNote[]
	tokensUsed: number
}

const subagentSessionsByParent = new Map<string, Map<string, SubagentSessionRecord>>()

function getOrCreateParentSessionMap(parentTaskId: string): Map<string, SubagentSessionRecord> {
	let map = subagentSessionsByParent.get(parentTaskId)
	if (!map) {
		map = new Map()
		subagentSessionsByParent.set(parentTaskId, map)
	}
	return map
}

export function clearSubagentSessionsForTask(parentTaskId: string): void {
	const sessions = subagentSessionsByParent.get(parentTaskId)
	subagentSessionsByParent.delete(parentTaskId)
	if (!sessions) {
		return
	}
	for (const record of sessions.values()) {
		const { sandbox, stateEntry } = record
		if (sandbox.isolated && sandbox.worktreePath && sandbox.gitRoot && !stateEntry.worktreeResolution) {
			void worktreeService.deleteWorktree(sandbox.gitRoot, sandbox.worktreePath, true).catch(() => {})
			if (sandbox.branch) {
				void execFileAsync("git", ["branch", "-D", sandbox.branch], { cwd: sandbox.gitRoot }).catch(() => {})
			}
		}
	}
}

export function hasSubagentSessionsForTask(parentTaskId: string): boolean {
	return (subagentSessionsByParent.get(parentTaskId)?.size ?? 0) > 0
}

export function getSubagentSessionState(parentTaskId: string, subagentId: string): SubagentItemState | undefined {
	return subagentSessionsByParent.get(parentTaskId)?.get(subagentId)?.stateEntry
}

export interface SubagentBrief {
	role: string
	prompt: string
	mode?: string | null
	access?: SubagentAccessMode | null
	workspace?: SubagentWorkspaceMode | null
}

interface WorkspaceSandbox {
	cwd: string
	gitRoot?: string
	worktreePath?: string
	branch?: string
	isolated: boolean
}

interface HeadlessToolHandler {
	handle: (task: Task, block: ToolUse<ToolName>, callbacks: ToolCallbacks) => Promise<void>
}

const HEADLESS_TOOLS_MAP: Record<string, HeadlessToolHandler> = {
	read_file: readFileTool as unknown as HeadlessToolHandler,
	list_files: listFilesTool as unknown as HeadlessToolHandler,
	search_files: searchFilesTool as unknown as HeadlessToolHandler,
	codebase_search: codebaseSearchTool as unknown as HeadlessToolHandler,
	write_to_file: writeToFileTool as unknown as HeadlessToolHandler,
	apply_diff: applyDiffTool as unknown as HeadlessToolHandler,
	edit: editTool as unknown as HeadlessToolHandler,
	edit_file: editFileTool as unknown as HeadlessToolHandler,
	search_replace: searchReplaceTool as unknown as HeadlessToolHandler,
	apply_patch: applyPatchTool as unknown as HeadlessToolHandler,
	read_command_output: readCommandOutputTool as unknown as HeadlessToolHandler,
	fetch_url: fetchUrlTool as unknown as HeadlessToolHandler,
	web_search: webSearchTool as unknown as HeadlessToolHandler,
	get_diagnostics: getDiagnosticsTool as unknown as HeadlessToolHandler,
	code_navigation: codeNavigationTool as unknown as HeadlessToolHandler,
}

export function normalizeSubagentAccess(access?: string | null): SubagentAccessMode {
	return access === "write" ? "write" : "read_only"
}

export function normalizeSubagentWorkspace(
	access: SubagentAccessMode,
	workspace?: string | null,
): SubagentWorkspaceMode {
	if (access === "read_only") {
		return "inherit"
	}
	return workspace === "inherit" ? "inherit" : "worktree"
}

export function isToolAllowedInSubagent(toolName: string, access: SubagentAccessMode): boolean {
	if (FORBIDDEN_SUBAGENT_TOOLS.has(toolName)) {
		return false
	}
	return access === "write" ? WRITE_SUBAGENT_TOOLS.has(toolName) : READ_ONLY_SUBAGENT_TOOLS.has(toolName)
}

function getShellSpec(command: string): { file: string; args: string[] } {
	if (process.platform === "win32") {
		return { file: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", command] }
	}
	return { file: process.env.SHELL || "/bin/bash", args: ["-c", command] }
}

async function getWorktreeChanges(worktreePath: string): Promise<string[]> {
	try {
		const { stdout } = await execFileAsync("git", ["status", "--porcelain"], { cwd: worktreePath })
		return stdout
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean)
	} catch {
		return []
	}
}

async function prepareSubagentWorkspace(
	parentCwd: string,
	subagentId: string,
	access: SubagentAccessMode,
	workspace: SubagentWorkspaceMode,
	requireIsolation = false,
): Promise<WorkspaceSandbox> {
	if (access !== "write" || workspace !== "worktree") {
		return { cwd: parentCwd, isolated: false }
	}

	const isGitRepo = await worktreeService.checkGitRepo(parentCwd)
	if (!isGitRepo) {
		if (requireIsolation) {
			throw new Error(
				"Cannot run write subagent in worktree isolation mode: workspace is not a git repository.",
			)
		}
		return { cwd: parentCwd, isolated: false }
	}

	const gitRoot = await worktreeService.getGitRootPath(parentCwd)
	if (!gitRoot) {
		if (requireIsolation) {
			throw new Error("Cannot run write subagent in worktree isolation mode: git root path not found.")
		}
		return { cwd: parentCwd, isolated: false }
	}

	const worktreePath = path.join(os.tmpdir(), "zoo-subagents", subagentId)
	const branch = `zoo/subagent-${subagentId}`
	const result = await worktreeService.createWorktree(gitRoot, {
		path: worktreePath,
		branch,
		createNewBranch: true,
	})

	if (!result.success) {
		throw new Error(
			`Failed to create isolated git worktree for write subagent: ${result.message || "unknown git worktree error"}`,
		)
	}

	const relSubdir = path.relative(gitRoot, parentCwd)
	const subagentCwd =
		relSubdir && !relSubdir.startsWith("..") && !path.isAbsolute(relSubdir)
			? path.join(worktreePath, relSubdir)
			: worktreePath

	return {
		cwd: subagentCwd,
		gitRoot,
		worktreePath,
		branch,
		isolated: true,
	}
}

async function finalizeSubagentWorkspace(sandbox: WorkspaceSandbox): Promise<string[]> {
	if (!sandbox.isolated || !sandbox.worktreePath || !sandbox.gitRoot) {
		return []
	}

	const changes = await getWorktreeChanges(sandbox.worktreePath)
	let commitCount = 0
	if (sandbox.branch) {
		try {
			const { stdout } = await execFileAsync("git", ["rev-list", "--count", `HEAD..${sandbox.branch}`], {
				cwd: sandbox.gitRoot,
			})
			commitCount = Number.parseInt(stdout.trim(), 10) || 0
		} catch {
			commitCount = 0
		}
	}

	if (changes.length === 0 && commitCount === 0) {
		await worktreeService.deleteWorktree(sandbox.gitRoot, sandbox.worktreePath, true).catch(() => {})
		if (sandbox.branch) {
			await execFileAsync("git", ["branch", "-D", sandbox.branch], { cwd: sandbox.gitRoot }).catch(() => {})
		}
		return []
	}

	if (changes.length > 0) {
		return changes
	}

	if (sandbox.branch) {
		try {
			const { stdout } = await execFileAsync("git", ["diff", "--name-status", `HEAD..${sandbox.branch}`], {
				cwd: sandbox.gitRoot,
			})
			return stdout
				.split("\n")
				.map((l) => l.trim())
				.filter(Boolean)
		} catch {
			return ["(committed branch changes)"]
		}
	}

	return []
}

export async function mergeSubagentWorktree(options: {
	parentTaskId: string
	subagentId: string
}): Promise<{ ok: boolean; message: string; state?: SubagentItemState }> {
	const record = subagentSessionsByParent.get(options.parentTaskId)?.get(options.subagentId)
	if (!record) {
		return { ok: false, message: `Subagent session '${options.subagentId}' not found.` }
	}
	const { sandbox, stateEntry } = record
	if (!sandbox.isolated || !sandbox.worktreePath || !sandbox.gitRoot || !sandbox.branch) {
		return { ok: false, message: `Subagent '${options.subagentId}' does not have an active isolated worktree.` }
	}
	if (stateEntry.worktreeResolution) {
		return {
			ok: false,
			message: `Subagent '${options.subagentId}' worktree was already ${stateEntry.worktreeResolution}.`,
		}
	}

	try {
		const dirty = await getWorktreeChanges(sandbox.worktreePath)
		if (dirty.length > 0) {
			await execFileAsync("git", ["add", "-A"], { cwd: sandbox.worktreePath })
			await execFileAsync(
				"git",
				[
					"-c",
					"user.name=Zoo Code",
					"-c",
					"user.email=zoo-code@local",
					"commit",
					"-m",
					`chore(subagent): apply ${record.role} (${record.id})`,
				],
				{
					cwd: sandbox.worktreePath,
				},
			)
		}

		const { stdout: aheadOut } = await execFileAsync("git", ["rev-list", "--count", `HEAD..${sandbox.branch}`], {
			cwd: sandbox.gitRoot,
		})
		const commitsAhead = Number.parseInt(aheadOut.trim(), 10) || 0

		if (commitsAhead > 0) {
			try {
				await execFileAsync("git", ["merge", "--no-edit", sandbox.branch], { cwd: sandbox.gitRoot })
			} catch (mergeError) {
				await execFileAsync("git", ["merge", "--abort"], { cwd: sandbox.gitRoot }).catch(() => {})
				const detail = mergeError instanceof Error ? mergeError.message : String(mergeError)
				return {
					ok: false,
					message: `Merge aborted cleanly due to conflicts or dirty workspace files: ${detail}`,
				}
			}
		}

		await worktreeService.deleteWorktree(sandbox.gitRoot, sandbox.worktreePath, true).catch(() => {})
		await execFileAsync("git", ["branch", "-D", sandbox.branch], { cwd: sandbox.gitRoot }).catch(() => {})

		sandbox.isolated = false
		sandbox.worktreePath = undefined
		sandbox.branch = undefined
		stateEntry.worktreeResolution = "merged"
		stateEntry.worktreePath = undefined
		stateEntry.branch = undefined

		return {
			ok: true,
			message:
				commitsAhead > 0
					? `Merged subagent '${record.role}' changes into main workspace and cleaned up worktree.`
					: `No net changes to merge; cleaned up worktree for '${record.role}'.`,
			state: { ...stateEntry },
		}
	} catch (error) {
		return {
			ok: false,
			message: `Failed to merge subagent worktree: ${error instanceof Error ? error.message : String(error)}`,
		}
	}
}

export async function discardSubagentWorktree(options: {
	parentTaskId: string
	subagentId: string
}): Promise<{ ok: boolean; message: string; state?: SubagentItemState }> {
	const record = subagentSessionsByParent.get(options.parentTaskId)?.get(options.subagentId)
	if (!record) {
		return { ok: false, message: `Subagent session '${options.subagentId}' not found.` }
	}
	const { sandbox, stateEntry } = record
	if (!sandbox.isolated || !sandbox.worktreePath || !sandbox.gitRoot) {
		return { ok: false, message: `Subagent '${options.subagentId}' does not have an active isolated worktree.` }
	}

	await worktreeService.deleteWorktree(sandbox.gitRoot, sandbox.worktreePath, true).catch(() => {})
	if (sandbox.branch) {
		await execFileAsync("git", ["branch", "-D", sandbox.branch], { cwd: sandbox.gitRoot }).catch(() => {})
	}

	sandbox.isolated = false
	sandbox.worktreePath = undefined
	sandbox.branch = undefined
	stateEntry.worktreeResolution = "discarded"
	stateEntry.worktreePath = undefined
	stateEntry.branch = undefined

	return {
		ok: true,
		message: `Discarded worktree changes for subagent '${record.role}'.`,
		state: { ...stateEntry },
	}
}

function buildSubagentSystemPrompt(
	role: string,
	cwd: string,
	access: SubagentAccessMode,
	isolated: boolean,
	hasSiblingBoard = false,
	customInstructionsSection?: string,
): string {
	const accessRule =
		access === "read_only"
			? "You have READ-ONLY access. Inspect and search files, but do NOT attempt edits or commands."
			: isolated
				? "You have WRITE access inside an isolated git worktree. Edits and permitted commands only affect your temporary branch."
				: "You have WRITE access inside the workspace. Keep changes strictly scoped to your assignment."

	return [
		`You are a focused background subagent assigned the role: "${role}".`,
		`Workspace directory: ${cwd}`,
		accessRule,
		"Rules:",
		"- Complete only the assigned task autonomously; do not ask the user questions and do not spawn subagents.",
		"- Respect .rooignore, protected files, and workspace boundaries.",
		...(hasSiblingBoard
			? [
					"- Parallel sibling subagents are running alongside you: use `subagent_board` to post key findings or read sibling discoveries.",
				]
			: []),
		"- When finished, call `attempt_completion` with a concise, factual summary including exact file paths and findings or changes.",
		...(customInstructionsSection?.trim() ? ["", customInstructionsSection.trim()] : []),
	].join("\n")
}

async function loadSubagentCustomInstructions(parentTask: Task, cwd: string, effectiveMode: string): Promise<string> {
	try {
		const provider = parentTask.providerRef.deref()
		const state = await provider?.getState()
		const promptComponent = state?.customModePrompts?.[effectiveMode]
		const { baseInstructions } = getModeSelection(effectiveMode, promptComponent, state?.customModes)
		const raw = await addCustomInstructions(baseInstructions, state?.customInstructions || "", cwd, effectiveMode, {
			language: state?.language,
			settings: {
				todoListEnabled: false,
				useAgentRules: true,
				enableSubfolderRules: state?.enableSubfolderRules ?? false,
				newTaskRequireTodos: false,
			},
		})
		const trimmed = raw.trim()
		if (!trimmed) {
			return ""
		}
		if (trimmed.length <= MAX_SUBAGENT_CUSTOM_INSTRUCTIONS_CHARS) {
			return trimmed
		}
		return `${trimmed.slice(0, MAX_SUBAGENT_CUSTOM_INSTRUCTIONS_CHARS)}\n\n...[custom instructions truncated]...`
	} catch {
		return ""
	}
}

async function executeHeadlessCommand(
	command: string,
	cwd: string,
	parentTask: Task,
	signal: AbortSignal,
): Promise<{ ok: boolean; output: string }> {
	const provider = parentTask.providerRef.deref()
	const state = await provider?.getState()

	let dcgDecision: { decision: "allow" } | { decision: "deny"; reason?: string; ruleId?: string } | undefined
	if (state?.destructiveCommandGuardEnabled && provider?.context?.globalStorageUri?.fsPath) {
		try {
			const { ensureDcgInstalled, runDcg } = await import("../../services/destructive-command-guard")
			const binaryPath = await ensureDcgInstalled(provider.context.globalStorageUri.fsPath)
			if (!binaryPath) {
				return { ok: false, output: "Subagent command blocked: destructive command guard unavailable." }
			}
			dcgDecision = await runDcg(binaryPath, command, cwd)
			if (dcgDecision.decision === "deny") {
				return {
					ok: false,
					output: `Subagent command blocked by destructive command guard: ${dcgDecision.reason ?? dcgDecision.ruleId ?? "denied"}`,
				}
			}
		} catch (error) {
			return {
				ok: false,
				output: `Subagent command blocked: destructive command guard check failed (${error instanceof Error ? error.message : String(error)}).`,
			}
		}
	}

	const approval = await checkAutoApproval({
		state,
		cwd,
		ask: "command",
		text: command,
		dcgDecision,
	})

	if (approval.decision !== "approve") {
		return {
			ok: false,
			output: `Subagent command blocked by permission policy (${approval.decision}): enable command execution / allowlist for '${command}' in auto-approval settings.`,
		}
	}

	const { file, args } = getShellSpec(command)
	try {
		const { stdout, stderr } = await execFileAsync(file, args, {
			cwd,
			timeout: COMMAND_TIMEOUT_MS,
			maxBuffer: MAX_COMMAND_OUTPUT_BYTES,
			signal,
		})
		const combined = [stdout?.trim(), stderr?.trim()].filter(Boolean).join("\n")
		return { ok: true, output: combined || "(Command exited with code 0 and no output)" }
	} catch (error: unknown) {
		const err = error as { message?: string; stdout?: string; stderr?: string; code?: number | string }
		const details = [err.stdout?.trim(), err.stderr?.trim(), err.message].filter(Boolean).join("\n")
		return {
			ok: false,
			output: `Command failed${err.code !== undefined ? ` (code ${err.code})` : ""}:\n${details}`,
		}
	}
}

function createSubagentTaskProxy(
	parentTask: Task,
	subagentId: string,
	subagentCwd: string,
	access: SubagentAccessMode,
	api: ApiHandler,
	apiConfiguration: ProviderSettings,
	ignoreController: RooIgnoreController,
	protectedController: RooProtectedController,
	onDeniedNote: (reason: string) => void,
): Task {
	const parentProvider = parentTask.providerRef.deref()

	const headlessProvider = parentProvider
		? new Proxy(parentProvider, {
				get(target, prop, receiver) {
					if (prop === "getState") {
						return async () => {
							const state = await target.getState()
							return {
								...state,
								cwd: subagentCwd,
								experiments: {
									...state?.experiments,
									preventFocusDisruption: true,
								},
							}
						}
					}
					return Reflect.get(target, prop, receiver)
				},
			})
		: undefined

	const proxy: Record<string, unknown> = {
		taskId: `${parentTask.taskId}:${subagentId}`,
		instanceId: subagentId,
		workspacePath: subagentCwd,
		cwd: subagentCwd,
		api,
		apiConfiguration,
		providerRef: headlessProvider ? new WeakRef(headlessProvider) : parentTask.providerRef,
		rooIgnoreController: ignoreController,
		rooProtectedController: protectedController,
		diffStrategy:
			(parentTask as unknown as { diffStrategy?: MultiSearchReplaceDiffStrategy }).diffStrategy ??
			new MultiSearchReplaceDiffStrategy(),
		fileContextTracker: {
			trackFileContext: async () => {},
			dispose: () => {},
		},
		consecutiveMistakeCount: 0,
		didToolFailInCurrentTurn: false,
		didRejectTool: false,
		didEditFile: false,
		userMessageContent: [],
		recordToolError: () => {},
		recordToolUsage: () => {},
		processQueuedMessages: () => {},
		userInputContent: parentTask.userInputContent.bind(parentTask),
		sayAndCreateMissingParamError: async (toolName: ToolName, paramName: string) =>
			formatResponse.toolError(`Missing required parameter '${paramName}' for tool '${toolName}'.`),
		say: async () => undefined,
		ask: async (askType: string, text?: string) => {
			if (askType !== "tool") {
				const reason = `Interactive ask '${askType}' is blocked in background subagents.`
				onDeniedNote(reason)
				return { response: "noButtonClicked" as const, text: reason }
			}

			let parsedTool:
				| {
						tool?: string
						path?: string
						batchFiles?: Array<{ path?: string }>
						batchDiffs?: Array<{ path?: string }>
						isOutsideWorkspace?: boolean
						isProtected?: boolean
				  }
				| undefined
			try {
				parsedTool = text ? JSON.parse(text) : undefined
			} catch {
				parsedTool = undefined
			}

			const toolKind = parsedTool?.tool ?? ""
			const isReadTool = [
				"readFile",
				"listFilesTopLevel",
				"listFilesRecursive",
				"searchFiles",
				"codebaseSearch",
				"fetchUrl",
				"webSearch",
				"getDiagnostics",
				"codeNavigation",
			].includes(toolKind)

			if (!isReadTool && access === "read_only") {
				const reason = `Read-only subagent cannot perform '${toolKind || "write"}' action.`
				onDeniedNote(reason)
				return { response: "noButtonClicked" as const, text: reason }
			}

			const isInsideSubagentSandbox = (candidate?: string): boolean => {
				if (!candidate || !candidate.trim()) return false
				const abs = path.resolve(subagentCwd, candidate.trim())
				const rel = path.relative(path.resolve(subagentCwd), abs)
				return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
			}

			const batchItems = [...(parsedTool?.batchFiles ?? []), ...(parsedTool?.batchDiffs ?? [])]
			const allInsideSandbox =
				batchItems.length > 0
					? batchItems.every((item) => isInsideSubagentSandbox(item.path))
					: isInsideSubagentSandbox(parsedTool?.path)

			const state = await parentProvider?.getState()
			if (parsedTool?.isOutsideWorkspace && !allInsideSandbox) {
				const allowedOutside = isReadTool
					? state?.alwaysAllowReadOnlyOutsideWorkspace === true
					: state?.alwaysAllowWriteOutsideWorkspace === true
				if (!allowedOutside) {
					const reason = `Subagent blocked from accessing path outside workspace.`
					onDeniedNote(reason)
					return { response: "noButtonClicked" as const, text: reason }
				}
			}

			if (parsedTool?.isProtected && state?.alwaysAllowWriteProtected !== true) {
				const reason = `Subagent blocked from editing protected file.`
				onDeniedNote(reason)
				return { response: "noButtonClicked" as const, text: reason }
			}

			return { response: "yesButtonClicked" as const }
		},
	}

	proxy.diffViewProvider = new DiffViewProvider(subagentCwd, proxy as unknown as Task)
	return proxy as unknown as Task
}

function buildFilteredSubagentTools(
	access: SubagentAccessMode,
	modeSlug: string,
	state: Awaited<ReturnType<NonNullable<ReturnType<Task["providerRef"]["deref"]>>["getState"]>> | undefined,
	modelInfo: ModelInfo | undefined,
	provider: ReturnType<Task["providerRef"]["deref"]>,
	parentCwd: string,
	hasSiblingBoard = false,
): OpenAI.Chat.ChatCompletionTool[] {
	const codeIndexManager = provider?.context
		? CodeIndexManagerRegistry.getOrCreate(provider.context, parentCwd)
		: undefined
	const allNativeTools = getNativeTools({ supportsImages: Boolean(modelInfo?.supportsImages), mcpLoad: false })
	const filtered = provider
		? filterNativeToolsForMode(
				allNativeTools,
				modeSlug,
				state?.customModes,
				state?.experiments,
				codeIndexManager,
				{
					todoListEnabled: false,
					browserToolEnabled: false,
					disabledTools: state?.disabledTools,
					modelInfo,
				},
				provider.getMcpHub(),
			)
		: allNativeTools

	const allowed = filtered.filter((tool) => {
		const name = (tool as OpenAI.Chat.ChatCompletionFunctionTool).function?.name
		return Boolean(name && isToolAllowedInSubagent(name, access))
	})

	// Ensure attempt_completion is always present for clean subagent termination
	if (!allowed.some((t) => (t as OpenAI.Chat.ChatCompletionFunctionTool).function?.name === "attempt_completion")) {
		const completionDef = allNativeTools.find(
			(t) => (t as OpenAI.Chat.ChatCompletionFunctionTool).function?.name === "attempt_completion",
		)
		if (completionDef) allowed.push(completionDef)
	}

	if (hasSiblingBoard) {
		allowed.push(SUBAGENT_BOARD_TOOL)
	}

	return allowed
}

async function resolveSubagentApiConfig(
	parentTask: Task,
	provider: ReturnType<Task["providerRef"]["deref"]>,
	providerState: Awaited<ReturnType<NonNullable<ReturnType<Task["providerRef"]["deref"]>>["getState"]>> | undefined,
): Promise<ProviderSettings | undefined> {
	const customProfileName = providerState?.subagentApiConfigName?.trim()
	if (customProfileName && provider?.providerSettingsManager) {
		try {
			const {
				name: _name,
				id: _id,
				...profileSettings
			} = await provider.providerSettingsManager.getProfile({
				name: customProfileName,
			})
			if (profileSettings && typeof profileSettings === "object" && "apiProvider" in profileSettings) {
				return profileSettings as ProviderSettings
			}
		} catch {
			// Fall back to parent configuration if named subagent profile is missing.
		}
	}
	return parentTask.apiConfiguration ?? providerState?.apiConfiguration
}

function truncateToolText(text: string): string {
	if (text.length <= MAX_TOOL_RESULT_CHARS) {
		return text
	}
	const head = text.slice(0, 8_000)
	const tail = text.slice(-2_000)
	return `${head}\n\n...[truncated ${text.length - 10_000} chars]...\n\n${tail}`
}

function formatToolResultForApi(
	result: ToolResponse,
): string | Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam> {
	if (typeof result === "string") {
		return truncateToolText(result)
	}
	if (Array.isArray(result)) {
		return result.map((block) =>
			block && typeof block === "object" && (block as { type?: string }).type === "text"
				? { ...block, text: truncateToolText(String((block as { text?: string }).text ?? "")) }
				: block,
		) as Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam>
	}
	return truncateToolText(String(result ?? ""))
}

function buildPrunedSubagentMessages(conversation: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
	return pruneOldToolResults(conversation as ApiMessage[], {
		keepRecent: 4,
		maxChars: 4_000,
		totalBudgetChars: 48_000,
	}) as Anthropic.MessageParam[]
}

function trimSubagentConversation(conversation: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
	const serializedSize = (msgs: Anthropic.MessageParam[]) => {
		try {
			return JSON.stringify(msgs).length
		} catch {
			return 0
		}
	}
	let pruned = buildPrunedSubagentMessages(conversation)
	if (conversation.length <= 7 || serializedSize(pruned) <= MAX_SUBAGENT_CONVERSATION_CHARS) {
		return pruned
	}
	// Keep the initial user assignment and drop the oldest assistant+tool_result pairs until pruned view fits budget.
	while (conversation.length > 7 && serializedSize(pruned) > MAX_SUBAGENT_CONVERSATION_CHARS) {
		conversation.splice(1, 2)
		pruned = buildPrunedSubagentMessages(conversation)
	}
	return pruned
}

function getSubagentStreamTimeouts(): { firstChunkMs: number; chunkIdleMs: number } {
	try {
		const firstChunkMs = getApiRequestTimeout()
		return { firstChunkMs, chunkIdleMs: getStreamChunkIdleTimeout(firstChunkMs) }
	} catch {
		return { firstChunkMs: SUBAGENT_TIMEOUT_MS, chunkIdleMs: DEFAULT_STREAM_CHUNK_IDLE_TIMEOUT_MS }
	}
}

function getRetryAfterDelayMs(error: unknown): number | undefined {
	if (!error || typeof error !== "object") {
		return undefined
	}
	const headers = (error as { headers?: { get?: (k: string) => string | null } & Record<string, unknown> }).headers
	if (!headers) {
		return undefined
	}
	const readHeader = (name: string): string | null | undefined =>
		typeof headers.get === "function" ? headers.get(name) : (headers[name] as string | undefined)
	const ms = Number(readHeader("retry-after-ms"))
	if (Number.isFinite(ms) && ms > 0) {
		return Math.min(Math.ceil(ms), SUBAGENT_RETRY_MAX_MS)
	}
	const secRaw = readHeader("retry-after")
	if (secRaw) {
		const sec = Number(secRaw)
		if (Number.isFinite(sec) && sec > 0) {
			return Math.min(Math.ceil(sec * 1000), SUBAGENT_RETRY_MAX_MS)
		}
	}
	return undefined
}

async function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
	if (ms <= 0 || signal.aborted) {
		return
	}
	await new Promise<void>((resolve) => {
		const onAbort = () => {
			clearTimeout(timer)
			resolve()
		}
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort)
			resolve()
		}, ms)
		signal.addEventListener("abort", onAbort, { once: true })
	})
}

async function consumeModelTurnOnce(
	api: ApiHandler,
	systemPrompt: string,
	messages: Anthropic.MessageParam[],
	tools: OpenAI.Chat.ChatCompletionTool[],
	taskId: string,
	mode: string,
	abortSignal: AbortSignal,
	reasoningEffort?: ReasoningEffortExtended,
): Promise<{
	assistantText: string
	reasoningText: string
	reasoningDetails?: unknown[]
	toolCalls: ToolUse[]
	usage: SubagentTurnUsage
}> {
	const { firstChunkMs, chunkIdleMs } = getSubagentStreamTimeouts()
	const stream = api.createMessage(systemPrompt, messages, {
		taskId,
		mode,
		tools,
		parallelToolCalls: true,
		abortSignal,
		timeoutMs: firstChunkMs,
		...(reasoningEffort ? { reasoningEffort } : {}),
	})

	const iterator = (stream as AsyncIterable<ApiStreamChunk>)[Symbol.asyncIterator]()
	const closeIterator = () => {
		try {
			void Promise.resolve(iterator.return?.(undefined)).catch(() => {})
		} catch {
			// Closing a stalled iterator must not mask the primary error.
		}
	}
	const nextChunk = (timeoutMs: number) => {
		const pending = iterator.next()
		void pending.catch(() => {})
		return new Promise<IteratorResult<ApiStreamChunk>>((resolve, reject) => {
			let settled = false
			const cleanup = () => {
				clearTimeout(timer)
				abortSignal.removeEventListener("abort", onAbort)
			}
			const finishResolve = (val: IteratorResult<ApiStreamChunk>) => {
				if (settled) return
				settled = true
				cleanup()
				resolve(val)
			}
			const finishReject = (err: unknown) => {
				if (settled) return
				settled = true
				cleanup()
				reject(err)
			}
			const onAbort = () => {
				queueMicrotask(() => finishReject(abortSignal.reason ?? new Error("Subagent aborted")))
			}
			const timer = setTimeout(() => {
				closeIterator()
				finishReject(createTimeoutError(api.getModel?.().id ?? "subagent"))
			}, timeoutMs)
			pending.then(finishResolve, finishReject)
			if (abortSignal.aborted) {
				onAbort()
			} else {
				abortSignal.addEventListener("abort", onAbort, { once: true })
			}
		})
	}

	const parserScope = NativeToolCallParser.createScope()
	const toolCalls: ToolUse[] = []
	const startedKeys = new Set<string>()
	let assistantText = ""
	let reasoningText = ""
	let hasEmittedChunk = false
	const turnUsage: SubagentTurnUsage = {
		inputTokens: 0,
		outputTokens: 0,
		cacheWriteTokens: 0,
		cacheReadTokens: 0,
	}

	const handleStreamEvent = (event: { type: string; id: string; name?: string; delta?: string }) => {
		if (event.type === "tool_call_start" && event.name) {
			const key = NativeToolCallParser.makeStreamingKey(event.id, event.name)
			if (!startedKeys.has(key)) {
				startedKeys.add(key)
				NativeToolCallParser.startStreamingToolCall(event.id, event.name, parserScope)
			}
		} else if (event.type === "tool_call_delta" && event.delta !== undefined) {
			const key = event.name
				? NativeToolCallParser.makeStreamingKey(event.id, event.name)
				: (() => {
						const entry = NativeToolCallParser.getStreamingToolCallById(event.id, parserScope)
						return entry ? NativeToolCallParser.makeStreamingKey(entry.id, entry.name) : undefined
					})()
			if (key) {
				NativeToolCallParser.processStreamingChunk(key, event.delta, parserScope)
			}
		} else if (event.type === "tool_call_end") {
			const key = event.name
				? NativeToolCallParser.makeStreamingKey(event.id, event.name)
				: (() => {
						const entry = NativeToolCallParser.getStreamingToolCallById(event.id, parserScope)
						return entry ? NativeToolCallParser.makeStreamingKey(entry.id, entry.name) : undefined
					})()
			if (key) {
				const finalized = NativeToolCallParser.finalizeStreamingToolCall(key, parserScope)
				if (finalized && finalized.type === "tool_use") {
					;(finalized as ToolUse & { id?: string }).id = event.id
					toolCalls.push(finalized as ToolUse)
				}
			}
		}
	}

	try {
		while (true) {
			const step = await nextChunk(hasEmittedChunk ? chunkIdleMs : firstChunkMs)
			if (step.done || abortSignal.aborted) {
				break
			}
			const chunk = step.value
			if (!chunk) continue
			hasEmittedChunk = true

			if (chunk.type === "reasoning") {
				reasoningText += chunk.text
			} else if (chunk.type === "text") {
				assistantText += chunk.text
			} else if (chunk.type === "usage") {
				// Adopt the latest positive value per field: prevents cumulative streaming
				// usage chunks from multiplying totals while preserving split start/delta
				// fields (Anthropic message_start inputTokens + message_delta outputTokens).
				if (Number.isFinite(chunk.inputTokens) && chunk.inputTokens > 0) {
					turnUsage.inputTokens = chunk.inputTokens
				}
				if (Number.isFinite(chunk.outputTokens) && chunk.outputTokens > 0) {
					turnUsage.outputTokens = chunk.outputTokens
				}
				if (
					typeof chunk.cacheWriteTokens === "number" &&
					Number.isFinite(chunk.cacheWriteTokens) &&
					chunk.cacheWriteTokens > 0
				) {
					turnUsage.cacheWriteTokens = chunk.cacheWriteTokens
				}
				if (
					typeof chunk.cacheReadTokens === "number" &&
					Number.isFinite(chunk.cacheReadTokens) &&
					chunk.cacheReadTokens > 0
				) {
					turnUsage.cacheReadTokens = chunk.cacheReadTokens
				}
				if (typeof chunk.totalCost === "number" && Number.isFinite(chunk.totalCost)) {
					turnUsage.totalCost = chunk.totalCost
				}
			} else if (chunk.type === "tool_call_partial") {
				const events = NativeToolCallParser.processRawChunk(
					{
						index: chunk.index,
						id: chunk.id,
						name: chunk.name,
						arguments: chunk.arguments,
					},
					parserScope,
				)
				for (const evt of events) handleStreamEvent(evt)
			} else if (chunk.type === "tool_call") {
				const key = NativeToolCallParser.makeStreamingKey(chunk.id, chunk.name)
				NativeToolCallParser.startStreamingToolCall(chunk.id, chunk.name, parserScope)
				NativeToolCallParser.processStreamingChunk(key, chunk.arguments, parserScope)
				const finalized = NativeToolCallParser.finalizeStreamingToolCall(key, parserScope)
				if (finalized && finalized.type === "tool_use") {
					;(finalized as ToolUse & { id?: string }).id = chunk.id
					toolCalls.push(finalized as ToolUse)
				}
			} else if (
				chunk.type === "tool_call_start" ||
				chunk.type === "tool_call_delta" ||
				chunk.type === "tool_call_end"
			) {
				handleStreamEvent(chunk)
			}
		}

		for (const evt of NativeToolCallParser.finalizeRawChunks(parserScope)) {
			handleStreamEvent(evt)
		}
	} catch (error) {
		closeIterator()
		if (hasEmittedChunk) {
			Object.assign(error instanceof Error ? error : {}, { __subagentHasEmittedChunk: true })
		}
		throw error
	} finally {
		NativeToolCallParser.clearRawChunkState(parserScope)
		NativeToolCallParser.clearAllStreamingToolCalls(parserScope)
	}

	const reasoningDetails = (
		api as ApiHandler & { getReasoningDetails?: () => unknown[] | undefined }
	).getReasoningDetails?.()

	return { assistantText, reasoningText, reasoningDetails, toolCalls, usage: turnUsage }
}

async function consumeModelTurn(
	api: ApiHandler,
	systemPrompt: string,
	messages: Anthropic.MessageParam[],
	tools: OpenAI.Chat.ChatCompletionTool[],
	taskId: string,
	mode: string,
	abortSignal: AbortSignal,
	reasoningEffort?: ReasoningEffortExtended,
): Promise<{
	assistantText: string
	reasoningText: string
	reasoningDetails?: unknown[]
	toolCalls: ToolUse[]
	usage: SubagentTurnUsage
}> {
	let lastError: unknown
	for (let attempt = 0; attempt <= SUBAGENT_MAX_TRANSIENT_RETRIES; attempt++) {
		try {
			return await consumeModelTurnOnce(
				api,
				systemPrompt,
				messages,
				tools,
				taskId,
				mode,
				abortSignal,
				reasoningEffort,
			)
		} catch (error) {
			lastError = error
			const hasEmitted = Boolean(
				error &&
				typeof error === "object" &&
				(error as { __subagentHasEmittedChunk?: boolean }).__subagentHasEmittedChunk,
			)
			if (
				attempt >= SUBAGENT_MAX_TRANSIENT_RETRIES ||
				abortSignal.aborted ||
				hasEmitted ||
				isNonRetryableApiError(error)
			) {
				throw error
			}
			const delayMs =
				getRetryAfterDelayMs(error) ??
				Math.min(SUBAGENT_RETRY_BASE_MS * Math.pow(2, attempt), SUBAGENT_RETRY_MAX_MS)
			await sleepWithAbort(delayMs, abortSignal)
			if (abortSignal.aborted) {
				throw error
			}
		}
	}
	throw lastError
}

async function runSubagentLoop(params: {
	record: SubagentSessionRecord
	parentTask: Task
	maxTurns: number
	maxTokenBudget?: number
	onProgress: () => void
}): Promise<SubagentItemState> {
	const { record, parentTask, maxTurns, maxTokenBudget, onProgress } = params
	const { stateEntry, sandbox, access, effectiveMode, systemPrompt, conversation } = record
	const effectiveTokenBudget =
		typeof maxTokenBudget === "number" && Number.isFinite(maxTokenBudget) && maxTokenBudget > 0
			? Math.floor(maxTokenBudget)
			: DEFAULT_SUBAGENT_TOKEN_BUDGET
	const tokenBudgetLimit = record.tokensUsed + effectiveTokenBudget
	let lastAssistantText = ""

	const subagentAbort = new AbortController()
	parentTask.registerSubagentAbortController(subagentAbort)

	const timeoutId = setTimeout(() => {
		subagentAbort.abort(new Error("Subagent execution timed out"))
	}, SUBAGENT_TIMEOUT_MS)

	let ignoreController: RooIgnoreController | undefined
	let api: ApiHandler | undefined

	try {
		if (parentTask.abort || parentTask.abandoned) {
			stateEntry.status = "cancelled"
			onProgress()
			return stateEntry
		}

		ignoreController = new RooIgnoreController(sandbox.cwd)
		await ignoreController.initialize().catch(() => {})
		const protectedController = new RooProtectedController(sandbox.cwd)

		const provider = parentTask.providerRef.deref()
		const providerState = await provider?.getState()
		const apiConfig = await resolveSubagentApiConfig(parentTask, provider, providerState)
		if (!apiConfig) {
			throw new Error("Missing API configuration for subagent execution.")
		}

		api = buildApiHandler(apiConfig)
		await (api as ApiHandler & { ensureModelFetched?: (signal?: AbortSignal) => Promise<void> })
			.ensureModelFetched?.(subagentAbort.signal)
			.catch(() => {})
		const model = api.getModel()
		const modelInfo = model.info
		const apiProtocol = getApiProtocol(
			apiConfig.apiProvider && !isRetiredProvider(apiConfig.apiProvider) ? apiConfig.apiProvider : undefined,
			model.id || getModelId(apiConfig),
		)
		const tools = buildFilteredSubagentTools(
			access,
			effectiveMode,
			providerState,
			modelInfo,
			provider,
			parentTask.cwd,
			Boolean(record.sharedBoard),
		)

		let deniedNote: string | undefined
		const proxyTask = createSubagentTaskProxy(
			parentTask,
			stateEntry.id,
			sandbox.cwd,
			access,
			api,
			apiConfig,
			ignoreController,
			protectedController,
			(reason) => {
				deniedNote = reason
			},
		)

		for (let turn = 1; turn <= maxTurns; turn++) {
			if (parentTask.abort || parentTask.abandoned || subagentAbort.signal.aborted) {
				stateEntry.status = parentTask.abort || parentTask.abandoned ? "cancelled" : "failed"
				stateEntry.error =
					stateEntry.status === "cancelled" ? "Cancelled by parent task" : "Subagent timed out or was aborted"
				break
			}

			stateEntry.turns += 1
			onProgress()
			const prunedConversation = trimSubagentConversation(conversation)

			const turnReasoningEffort = resolveAdaptiveReasoningEffort({
				apiConfiguration: apiConfig,
				modelInfo,
				mode: effectiveMode,
				messages: prunedConversation,
			})

			const { assistantText, reasoningText, reasoningDetails, toolCalls, usage } = await consumeModelTurn(
				api,
				systemPrompt,
				prunedConversation,
				tools,
				`${parentTask.taskId}:${stateEntry.id}`,
				effectiveMode,
				subagentAbort.signal,
				turnReasoningEffort,
			)
			const reportedTokens = getTurnTotalTokens(usage, apiProtocol)
			record.tokensUsed +=
				reportedTokens > 0
					? reportedTokens
					: estimateSubagentTurnTokens(systemPrompt, prunedConversation, assistantText, reasoningText, toolCalls)
			if (assistantText.trim()) {
				lastAssistantText = assistantText.trim()
			}

			if (subagentAbort.signal.aborted || parentTask.abort || parentTask.abandoned) {
				stateEntry.status = parentTask.abort || parentTask.abandoned ? "cancelled" : "failed"
				stateEntry.error = stateEntry.status === "cancelled" ? "Cancelled by parent task" : "Aborted"
				break
			}

			if (toolCalls.length === 0) {
				if (assistantText.trim()) {
					conversation.push({ role: "assistant", content: assistantText })
				}
				stateEntry.summary = assistantText.trim() || "(Completed without output)"
				stateEntry.status = "completed"
				break
			}

			const assistantContent: Array<
				| Anthropic.TextBlockParam
				| Anthropic.ToolUseBlockParam
				| { type: "reasoning"; text: string; summary: unknown[] }
			> = []
			if (reasoningText && modelInfo.preserveReasoning === true && !reasoningDetails) {
				assistantContent.push({ type: "reasoning", text: reasoningText, summary: [] })
			}
			if (assistantText.trim()) {
				assistantContent.push({ type: "text", text: assistantText })
			}
			for (const call of toolCalls) {
				// Assign once so tool_use.id and the subsequent tool_result.tool_use_id always match.
				const resolvedId = sanitizeToolUseId(call.id ?? crypto.randomUUID())
				;(call as ToolUse & { id?: string }).id = resolvedId
				assistantContent.push({
					type: "tool_use",
					id: resolvedId,
					name: call.originalName || call.name,
					input: (call.nativeArgs ?? call.params ?? {}) as Record<string, unknown>,
				})
			}
			const assistantMsg: Anthropic.MessageParam & { reasoning_details?: unknown[] } = {
				role: "assistant",
				content: assistantContent as Array<Anthropic.TextBlockParam | Anthropic.ToolUseBlockParam>,
				...(reasoningDetails ? { reasoning_details: reasoningDetails } : {}),
			}
			conversation.push(assistantMsg)

			const toolResults: Anthropic.ToolResultBlockParam[] = []
			let completedByTool = false

			const executeSingleHeadlessCall = async (call: ToolUse): Promise<Anthropic.ToolResultBlockParam> => {
				const toolId = sanitizeToolUseId(call.id ?? crypto.randomUUID())
				const toolName = call.name

				if (!isToolAllowedInSubagent(toolName, access)) {
					return {
						type: "tool_result",
						tool_use_id: toolId,
						content: formatResponse.toolError(
							`Tool '${toolName}' is not permitted in a ${access} subagent.`,
						) as string,
						is_error: true,
					}
				}

				const toolInstance = HEADLESS_TOOLS_MAP[toolName]
				if (!toolInstance) {
					return {
						type: "tool_result",
						tool_use_id: toolId,
						content: formatResponse.toolError(`Unsupported subagent tool '${toolName}'.`) as string,
						is_error: true,
					}
				}

				let capturedResult: ToolResponse = ""
				let toolFailed = false
				let localDeniedNote: string | undefined
				const callbacks: ToolCallbacks = {
					toolCallId: toolId,
					askApproval: async (type, partialMessage) => {
						deniedNote = undefined
						const res = await proxyTask.ask(type, partialMessage, false)
						localDeniedNote = deniedNote
						return res.response === "yesButtonClicked"
					},
					handleError: async (action, err) => {
						toolFailed = true
						capturedResult = formatResponse.toolError(
							`Error ${action}: ${err instanceof Error ? err.message : String(err)}`,
						)
					},
					pushToolResult: (content) => {
						capturedResult = content
					},
				}

				try {
					await toolInstance.handle(proxyTask, call as ToolUse<ToolName>, callbacks)
				} catch (err) {
					toolFailed = true
					capturedResult = formatResponse.toolError(
						`Tool execution failed: ${err instanceof Error ? err.message : String(err)}`,
					)
				}

				if (!capturedResult && localDeniedNote) {
					toolFailed = true
					capturedResult = formatResponse.toolError(localDeniedNote)
				}

				return {
					type: "tool_result",
					tool_use_id: toolId,
					content: formatToolResultForApi(capturedResult || "(no output)"),
					...(toolFailed ? { is_error: true } : {}),
				}
			}

			for (let callIdx = 0; callIdx < toolCalls.length; callIdx++) {
				// Run consecutive read-only tool calls concurrently when 2+ appear together.
				if (READ_ONLY_SUBAGENT_TOOLS.has(toolCalls[callIdx].name)) {
					let batchEnd = callIdx + 1
					while (batchEnd < toolCalls.length && READ_ONLY_SUBAGENT_TOOLS.has(toolCalls[batchEnd].name)) {
						batchEnd++
					}
					if (batchEnd - callIdx >= 2) {
						stateEntry.currentTool = toolCalls
							.slice(callIdx, batchEnd)
							.map((c) => c.name)
							.join(", ")
						onProgress()
						const batchResults = await Promise.all(
							toolCalls.slice(callIdx, batchEnd).map((c) => executeSingleHeadlessCall(c)),
						)
						toolResults.push(...batchResults)
						callIdx = batchEnd - 1
						continue
					}
				}

				const call = toolCalls[callIdx]
				const toolId = sanitizeToolUseId(call.id ?? crypto.randomUUID())
				const toolName = call.name
				stateEntry.currentTool = toolName
				onProgress()

				if (!isToolAllowedInSubagent(toolName, access)) {
					toolResults.push({
						type: "tool_result",
						tool_use_id: toolId,
						content: formatResponse.toolError(
							`Tool '${toolName}' is not permitted in a ${access} subagent.`,
						) as string,
						is_error: true,
					})
					continue
				}

				if ((toolName as string) === "subagent_board") {
					const board = record.sharedBoard
					if (!board) {
						toolResults.push({
							type: "tool_result",
							tool_use_id: toolId,
							content: "Shared sibling board is only active when multiple subagents run together.",
						})
						continue
					}
					const boardArgs = (call.nativeArgs ?? call.params ?? {}) as {
						action?: string
						note?: string | null
					}
					if (boardArgs.action === "post" && boardArgs.note?.trim()) {
						board.push({
							fromRole: record.role,
							fromId: record.id,
							note: boardArgs.note.trim().slice(0, 1500),
							at: Date.now(),
						})
						if (board.length > MAX_BOARD_NOTES) {
							board.splice(0, board.length - MAX_BOARD_NOTES)
						}
						toolResults.push({
							type: "tool_result",
							tool_use_id: toolId,
							content: `Posted note to sibling board (${board.length} total notes).`,
						})
					} else {
						const summary =
							board.length === 0
								? "Sibling board is currently empty."
								: board
										.map(
											(entry, idx) =>
												`${idx + 1}. [${entry.fromRole} (${entry.fromId})]: ${entry.note}`,
										)
										.join("\n")
						toolResults.push({
							type: "tool_result",
							tool_use_id: toolId,
							content: summary,
						})
					}
					continue
				}

				if (toolName === "attempt_completion") {
					const completionResult =
						(call.nativeArgs as { result?: string } | undefined)?.result ??
						call.params?.result ??
						assistantText
					stateEntry.summary = String(completionResult || "(Completed)").trim()
					stateEntry.status = "completed"
					completedByTool = true
					toolResults.push({ type: "tool_result", tool_use_id: toolId, content: "Subtask completed." })
					break
				}

				if (toolName === "execute_command") {
					const cmd =
						(call.nativeArgs as { command?: string } | undefined)?.command ?? call.params?.command ?? ""
					const customCwdRaw =
						(call.nativeArgs as { cwd?: string } | undefined)?.cwd ?? call.params?.cwd ?? ""
					const resolvedCmdCwd = customCwdRaw ? path.resolve(sandbox.cwd, customCwdRaw) : sandbox.cwd
					const relCheck = path.relative(sandbox.cwd, resolvedCmdCwd)
					if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
						toolResults.push({
							type: "tool_result",
							tool_use_id: toolId,
							content: formatResponse.toolError(
								"Command cwd escapes subagent workspace boundary.",
							) as string,
							is_error: true,
						})
						continue
					}
					const cmdRes = await executeHeadlessCommand(cmd, resolvedCmdCwd, parentTask, subagentAbort.signal)
					toolResults.push({
						type: "tool_result",
						tool_use_id: toolId,
						content: cmdRes.output,
						...(cmdRes.ok ? {} : { is_error: true }),
					})
					continue
				}

				toolResults.push(await executeSingleHeadlessCall(call))
			}

			stateEntry.currentTool = undefined
			conversation.push({ role: "user", content: toolResults })

			if (completedByTool) {
				break
			}

			if (record.tokensUsed >= tokenBudgetLimit) {
				stateEntry.summary = lastAssistantText
					? `${lastAssistantText}\n\n[Stopped: reached subagent token budget (${record.tokensUsed}/${tokenBudgetLimit} tokens) after ${stateEntry.turns} turn(s).]`
					: `Reached subagent token budget (${record.tokensUsed}/${tokenBudgetLimit} tokens) after ${stateEntry.turns} turn(s) before explicit completion.`
				stateEntry.status = "completed"
				break
			}
		}

		if (stateEntry.status === "running") {
			stateEntry.summary = `Reached max turns (${maxTurns}) before explicit completion.`
			stateEntry.status = "completed"
		}
	} catch (error) {
		if (parentTask.abort || parentTask.abandoned || subagentAbort.signal.aborted) {
			stateEntry.status = "cancelled"
			stateEntry.error = "Subagent cancelled"
		} else {
			stateEntry.status = "failed"
			stateEntry.error = error instanceof Error ? error.message : String(error)
		}
	} finally {
		clearTimeout(timeoutId)
		parentTask.unregisterSubagentAbortController(subagentAbort)
		ignoreController?.dispose()
		if (api && "dispose" in api && typeof (api as { dispose?: () => void }).dispose === "function") {
			try {
				;(api as { dispose: () => void }).dispose()
			} catch {
				// ignore disposal error
			}
		}
		const changes = await finalizeSubagentWorkspace(sandbox)
		if (changes.length > 0) {
			stateEntry.changedFiles = changes
		} else if (sandbox.isolated && !stateEntry.worktreeResolution) {
			stateEntry.worktreePath = undefined
			stateEntry.branch = undefined
		}
		stateEntry.currentTool = undefined
		onProgress()
	}

	return stateEntry
}

async function runSingleSubagent(
	brief: SubagentBrief,
	stateEntry: SubagentItemState,
	parentTask: Task,
	maxTurns: number,
	onProgress: () => void,
	sharedBoard?: SubagentBoardNote[],
	maxTokenBudget?: number,
	requireIsolation = false,
): Promise<SubagentItemState> {
	if (parentTask.abort || parentTask.abandoned) {
		stateEntry.status = "cancelled"
		onProgress()
		return stateEntry
	}

	stateEntry.status = "running"
	onProgress()

	let sandbox: WorkspaceSandbox
	try {
		sandbox = await prepareSubagentWorkspace(
			parentTask.cwd,
			stateEntry.id,
			stateEntry.access,
			stateEntry.workspace,
			requireIsolation || brief.workspace === "worktree",
		)
	} catch (error) {
		stateEntry.status = "failed"
		stateEntry.error = error instanceof Error ? error.message : String(error)
		onProgress()
		return stateEntry
	}
	if (sandbox.isolated) {
		stateEntry.worktreePath = sandbox.worktreePath
		stateEntry.branch = sandbox.branch
		onProgress()
	}

	const effectiveMode =
		(typeof brief.mode === "string" && brief.mode.trim()) || (stateEntry.access === "write" ? "code" : "ask")
	const customInstructionsSection = await loadSubagentCustomInstructions(parentTask, sandbox.cwd, effectiveMode)

	const record: SubagentSessionRecord = {
		id: stateEntry.id,
		parentTaskId: parentTask.taskId,
		role: stateEntry.role,
		access: stateEntry.access,
		workspace: stateEntry.workspace,
		effectiveMode,
		systemPrompt: buildSubagentSystemPrompt(
			stateEntry.role,
			sandbox.cwd,
			stateEntry.access,
			sandbox.isolated,
			Boolean(sharedBoard),
			customInstructionsSection,
		),
		sandbox,
		conversation: [{ role: "user", content: brief.prompt }],
		stateEntry,
		sharedBoard,
		tokensUsed: 0,
	}

	getOrCreateParentSessionMap(parentTask.taskId).set(stateEntry.id, record)

	return runSubagentLoop({
		record,
		parentTask,
		maxTurns,
		maxTokenBudget,
		onProgress,
	})
}

export async function continueSubagentSession(options: {
	parentTask: Task
	subagentId: string
	message: string
	maxTurns?: number | null
	maxTokenBudget?: number
	onProgress?: (state: SubagentItemState) => void
}): Promise<SubagentItemState> {
	const record = subagentSessionsByParent.get(options.parentTask.taskId)?.get(options.subagentId)
	if (!record) {
		throw new Error(`Subagent session '${options.subagentId}' not found or already closed.`)
	}

	if (record.sandbox.isolated && record.sandbox.worktreePath) {
		try {
			await fs.access(record.sandbox.worktreePath)
		} catch {
			throw new Error(
				`Subagent isolated worktree '${record.sandbox.worktreePath}' is no longer available; refusing to write to shared workspace.`,
			)
		}
	}

	const boundedMaxTurns =
		typeof options.maxTurns === "number" && Number.isFinite(options.maxTurns)
			? Math.min(MAX_SUBAGENT_TURNS, Math.max(1, Math.floor(options.maxTurns)))
			: DEFAULT_SUBAGENT_MAX_TURNS

	record.stateEntry.status = "running"
	record.stateEntry.error = undefined
	record.stateEntry.maxTurns = record.stateEntry.turns + boundedMaxTurns
	record.conversation.push({ role: "user", content: options.message })
	options.onProgress?.({ ...record.stateEntry })

	return runSubagentLoop({
		record,
		parentTask: options.parentTask,
		maxTurns: boundedMaxTurns,
		maxTokenBudget: options.maxTokenBudget,
		onProgress: () => options.onProgress?.({ ...record.stateEntry }),
	})
}

/**
 * Best-effort sweep for orphaned subagent worktrees left in the canonical
 * subagent workspace directory by crashed/killed sessions. Only prunes
 * directories matching the `zoo-subagents-*` naming produced by
 * prepareWorkspaceSandbox; foreign directories are never touched.
 */
export async function pruneOrphanedSubagentWorktrees(cwd: string): Promise<{ removed: string[] }> {
	const removed: string[] = []
	try {
		const gitRoot = await worktreeService.getGitRootPath(cwd)
		if (!gitRoot) {
			return { removed }
		}
		const worktrees = await worktreeService.listWorktrees(gitRoot)
		const active = new Set<string>()
		for (const sessions of subagentSessionsByParent.values()) {
			for (const record of sessions.values()) {
				if (record.sandbox.isolated && record.sandbox.worktreePath) {
					active.add(record.sandbox.worktreePath)
				}
			}
		}
		for (const wt of worktrees) {
			const p = wt.path
			// Worktrees are created as <tmpdir>/zoo-subagents/<subagentId> (see
			// prepareSubagentWorkspace), so the marker is the PARENT directory
			// name — checking a "zoo-subagents-" basename prefix never matched
			// and made this sweep a no-op in practice.
			if (!p || active.has(p) || path.basename(path.dirname(p)) !== "zoo-subagents") {
				continue
			}
			const gone = await worktreeService.deleteWorktree(gitRoot, p, true).catch(() => null)
			if (gone?.success) {
				removed.push(p)
			}
		}
	} catch {
		// Sweep is best-effort: never fail a subagent run over cleanup.
	}
	return { removed }
}

export async function runParallelSubagents(options: {
	briefs: SubagentBrief[]
	parentTask: Task
	maxTurns?: number | null
	maxTokenBudget?: number
	onProgress?: (states: SubagentItemState[]) => void
}): Promise<SubagentItemState[]> {
	const { briefs, parentTask, maxTurns, maxTokenBudget, onProgress } = options
	if (briefs.length === 0 || briefs.length > MAX_PARALLEL_SUBAGENTS) {
		throw new Error(`run_subagents requires between 1 and ${MAX_PARALLEL_SUBAGENTS} tasks.`)
	}

	const boundedMaxTurns =
		typeof maxTurns === "number" && Number.isFinite(maxTurns)
			? Math.min(MAX_SUBAGENT_TURNS, Math.max(1, Math.floor(maxTurns)))
			: DEFAULT_SUBAGENT_MAX_TURNS

	const states: SubagentItemState[] = briefs.map((brief) => {
		const access = normalizeSubagentAccess(brief.access)
		const workspace = normalizeSubagentWorkspace(access, brief.workspace)
		return {
			id: `sa-${crypto.randomUUID().slice(0, 8)}`,
			role: brief.role.trim(),
			access,
			workspace,
			status: "queued",
			turns: 0,
			maxTurns: boundedMaxTurns,
		}
	})

	let progressScheduled = false
	const emitProgress = () => {
		if (!onProgress || progressScheduled) return
		progressScheduled = true
		queueMicrotask(() => {
			progressScheduled = false
			onProgress(states.map((s) => ({ ...s })))
		})
	}

	onProgress?.(states.map((s) => ({ ...s })))

	const sharedBoard: SubagentBoardNote[] | undefined = briefs.length > 1 ? [] : undefined
	const writeWorkerCount = states.filter((s) => s.access === "write" && s.workspace === "worktree").length

	await Promise.all(
		briefs.map((brief, idx) =>
			runSingleSubagent(
				brief,
				states[idx],
				parentTask,
				boundedMaxTurns,
				emitProgress,
				sharedBoard,
				maxTokenBudget,
				writeWorkerCount >= 2,
			),
		),
	)

	onProgress?.(states.map((s) => ({ ...s })))
	return states
}
