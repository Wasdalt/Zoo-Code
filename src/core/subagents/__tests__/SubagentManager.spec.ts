import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("../../../services/destructive-command-guard", () => ({
	ensureDcgInstalled: vi.fn().mockResolvedValue("/usr/local/bin/dcg"),
	runDcg: vi.fn().mockResolvedValue({ decision: "allow" }),
}))

vi.mock("../../ignore/RooIgnoreController", () => ({
	RooIgnoreController: class {
		async initialize() {}
		validateAccess() {
			return true
		}
		dispose() {}
	},
}))

vi.mock("../../../services/code-index/code-index-manager-registry", () => ({
	CodeIndexManagerRegistry: {
		getOrCreate: vi.fn().mockReturnValue(undefined),
	},
}))

const { mockBuildApiHandler } = vi.hoisted(() => ({
	mockBuildApiHandler: vi.fn(),
}))

vi.mock("../../../api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../../api")>()
	return {
		...actual,
		buildApiHandler: (...args: Parameters<typeof actual.buildApiHandler>) =>
			mockBuildApiHandler.getMockImplementation()
				? mockBuildApiHandler(...args)
				: actual.buildApiHandler(...args),
	}
})

import {
	continueSubagentSession,
	discardSubagentWorktree,
	isToolAllowedInSubagent,
	mergeSubagentWorktree,
	normalizeSubagentAccess,
	normalizeSubagentWorkspace,
	runParallelSubagents,
} from "../SubagentManager"
import { checkAutoApproval } from "../../auto-approval"
import { providerIdentifiers } from "@roo-code/types"
import { RunSubagentsTool } from "../../tools/RunSubagentsTool"
import { ManageSubagentWorktreeTool } from "../../tools/ManageSubagentWorktreeTool"
import { readFileTool } from "../../tools/ReadFileTool"
import { listFilesTool } from "../../tools/ListFilesTool"
import type { Task } from "../../task/Task"
import type { ClineProvider } from "../../webview/ClineProvider"
import type { ToolCallbacks } from "../../tools/BaseTool"

describe("SubagentManager safety, isolation, and parallel runner", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("normalizes access defaults safely to read_only and worktree for write", () => {
		expect(normalizeSubagentAccess(undefined)).toBe("read_only")
		expect(normalizeSubagentAccess("unknown")).toBe("read_only")
		expect(normalizeSubagentAccess("write")).toBe("write")

		expect(normalizeSubagentWorkspace("read_only", "worktree")).toBe("inherit")
		expect(normalizeSubagentWorkspace("write", undefined)).toBe("worktree")
		expect(normalizeSubagentWorkspace("write", "inherit")).toBe("inherit")
	})

	it("enforces read_only restrictions and prevents recursive subagent spawning", () => {
		expect(isToolAllowedInSubagent("read_file", "read_only")).toBe(true)
		expect(isToolAllowedInSubagent("search_files", "read_only")).toBe(true)
		expect(isToolAllowedInSubagent("write_to_file", "read_only")).toBe(false)
		expect(isToolAllowedInSubagent("execute_command", "read_only")).toBe(false)
		expect(isToolAllowedInSubagent("run_subagents", "read_only")).toBe(false)
		expect(isToolAllowedInSubagent("new_task", "read_only")).toBe(false)

		expect(isToolAllowedInSubagent("write_to_file", "write")).toBe(true)
		expect(isToolAllowedInSubagent("execute_command", "write")).toBe(true)
		// Anti-fork-bomb: write subagents also cannot spawn subagents or new tasks
		expect(isToolAllowedInSubagent("run_subagents", "write")).toBe(false)
		expect(isToolAllowedInSubagent("new_task", "write")).toBe(false)
		expect(isToolAllowedInSubagent("browser_action", "write")).toBe(false)
	})

	it("gates runSubagents auto-approval on alwaysAllowSubtasks and alwaysAllowWrite for write agents", async () => {
		const readOnlyPayload = JSON.stringify({
			tool: "runSubagents",
			subagents: [{ id: "1", role: "Researcher", access: "read_only", workspace: "inherit" }],
		})
		const writePayload = JSON.stringify({
			tool: "runSubagents",
			subagents: [{ id: "1", role: "Author", access: "write", workspace: "worktree" }],
		})

		expect(
			await checkAutoApproval({
				state: { autoApprovalEnabled: true, alwaysAllowSubtasks: false },
				cwd: "/repo",
				ask: "tool",
				text: readOnlyPayload,
			}),
		).toEqual({ decision: "ask" })

		expect(
			await checkAutoApproval({
				state: { autoApprovalEnabled: true, alwaysAllowSubtasks: true },
				cwd: "/repo",
				ask: "tool",
				text: readOnlyPayload,
			}),
		).toEqual({ decision: "approve" })

		expect(
			await checkAutoApproval({
				state: { autoApprovalEnabled: true, alwaysAllowSubtasks: true, alwaysAllowWrite: false },
				cwd: "/repo",
				ask: "tool",
				text: writePayload,
			}),
		).toEqual({ decision: "ask" })

		expect(
			await checkAutoApproval({
				state: { autoApprovalEnabled: true, alwaysAllowSubtasks: true, alwaysAllowWrite: true },
				cwd: "/repo",
				ask: "tool",
				text: writePayload,
			}),
		).toEqual({ decision: "approve" })
	})

	it("auto-approves read-only subagents when read-only and command auto-approval are on", async () => {
		const readOnlyPayload = JSON.stringify({
			tool: "runSubagents",
			subagents: [{ id: "1", role: "Researcher", access: "read_only", workspace: "inherit" }],
		})
		const writePayload = JSON.stringify({
			tool: "runSubagents",
			subagents: [
				{ id: "1", role: "Researcher", access: "read_only", workspace: "inherit" },
				{ id: "2", role: "Author", access: "write", workspace: "worktree" },
			],
		})

		expect(
			await checkAutoApproval({
				state: {
					autoApprovalEnabled: true,
					alwaysAllowReadOnly: true,
					alwaysAllowExecute: true,
					alwaysAllowSubtasks: false,
				},
				cwd: "/repo",
				ask: "tool",
				text: readOnlyPayload,
			}),
		).toEqual({ decision: "approve" })

		// A mixed batch is only approved when the subtask and write permissions are also on.
		expect(
			await checkAutoApproval({
				state: {
					autoApprovalEnabled: true,
					alwaysAllowReadOnly: true,
					alwaysAllowExecute: true,
					alwaysAllowSubtasks: false,
					alwaysAllowWrite: true,
				},
				cwd: "/repo",
				ask: "tool",
				text: writePayload,
			}),
		).toEqual({ decision: "ask" })

		expect(
			await checkAutoApproval({
				state: {
					autoApprovalEnabled: true,
					alwaysAllowSubtasks: true,
					alwaysAllowWrite: true,
					alwaysAllowReadOnly: false,
					alwaysAllowExecute: false,
				},
				cwd: "/repo",
				ask: "tool",
				text: writePayload,
			}),
		).toEqual({ decision: "approve" })

		expect(
			await checkAutoApproval({
				state: {
					autoApprovalEnabled: true,
					alwaysAllowReadOnly: true,
					alwaysAllowExecute: true,
					alwaysAllowSubtasks: false,
				},
				cwd: "/repo",
				ask: "tool",
				text: JSON.stringify({
					tool: "messageSubagent",
					subagents: [{ id: "1", role: "Researcher", access: "read_only" }],
				}),
			}),
		).toEqual({ decision: "approve" })
	})

	it("rejects exceeding MAX_PARALLEL_SUBAGENTS cleanly in RunSubagentsTool", async () => {
		const tool = new RunSubagentsTool()
		const mockTask = {
			consecutiveMistakeCount: 0,
			recordToolError: vi.fn(),
			didToolFailInCurrentTurn: false,
			say: vi.fn().mockResolvedValue(undefined),
			sayAndCreateMissingParamError: vi.fn(),
		} as unknown as Task
		const mockCallbacks: ToolCallbacks = {
			askApproval: vi.fn().mockResolvedValue(true),
			handleError: vi.fn(),
			pushToolResult: vi.fn(),
			toolCallId: "tc-1",
		}

		const tooMany = Array.from({ length: 6 }, (_, i) => ({
			role: `Worker ${i + 1}`,
			prompt: "Check code",
		}))

		await tool.execute({ tasks: tooMany }, mockTask, mockCallbacks)

		expect(mockTask.didToolFailInCurrentTurn).toBe(true)
		expect(mockCallbacks.askApproval).not.toHaveBeenCalled()
		expect(mockCallbacks.pushToolResult).toHaveBeenCalledWith(expect.stringContaining("Maximum allowed is 5"))
	})

	it("marks subagents cancelled immediately when parent task is already aborted", async () => {
		const abortedParent = {
			taskId: "parent-1",
			cwd: "/tmp",
			abort: true,
			abandoned: false,
			registerSubagentAbortController: vi.fn((c: AbortController) => c.abort()),
			unregisterSubagentAbortController: vi.fn(),
			providerRef: new WeakRef({} as ClineProvider),
			userInputContent: vi.fn(),
		} as unknown as Task

		const states = await runParallelSubagents({
			briefs: [{ role: "Inspector", prompt: "Inspect files" }],
			parentTask: abortedParent,
		})

		expect(states).toHaveLength(1)
		expect(states[0].status).toBe("cancelled")
	})

	it("reports clean errors for unknown subagent follow-up and invalid worktree action", async () => {
		const abortedParent = {
			taskId: "parent-missing",
			cwd: "/tmp",
			abort: true,
			abandoned: false,
		} as unknown as Task

		await expect(
			continueSubagentSession({
				parentTask: abortedParent,
				subagentId: "sa-missing",
				message: "follow up",
			}),
		).rejects.toThrow(/not found/i)

		const mergeRes = await mergeSubagentWorktree({ parentTaskId: "parent-missing", subagentId: "sa-missing" })
		expect(mergeRes.ok).toBe(false)
		expect(mergeRes.message).toMatch(/not found/i)

		const discardRes = await discardSubagentWorktree({ parentTaskId: "parent-missing", subagentId: "sa-missing" })
		expect(discardRes.ok).toBe(false)

		const wtTool = new ManageSubagentWorktreeTool()
		const mockTask = {
			consecutiveMistakeCount: 0,
			recordToolError: vi.fn(),
			didToolFailInCurrentTurn: false,
		} as unknown as Task
		const mockCallbacks: ToolCallbacks = {
			askApproval: vi.fn(),
			handleError: vi.fn(),
			pushToolResult: vi.fn(),
			toolCallId: "wt-1",
		}
		await wtTool.execute({ subagent_id: "sa-1", action: "bad" as "merge" }, mockTask, mockCallbacks)
		expect(mockTask.didToolFailInCurrentTurn).toBe(true)
		expect(mockCallbacks.pushToolResult).toHaveBeenCalledWith(expect.stringContaining("Invalid action"))
	})

	it("forwards adaptive reasoning effort and runs consecutive read-only tools concurrently", async () => {
		const callOrder: string[] = []
		let resolveRead!: () => void
		let resolveList!: () => void
		const readGate = new Promise<void>((resolve) => {
			resolveRead = resolve
		})
		const listGate = new Promise<void>((resolve) => {
			resolveList = resolve
		})

		const readSpy = vi
			.spyOn(readFileTool as unknown as { handle: (...args: unknown[]) => Promise<void> }, "handle")
			.mockImplementation(async (_task, _block, callbacks) => {
				callOrder.push("read:start")
				await readGate
				callOrder.push("read:end")
				;(callbacks as ToolCallbacks).pushToolResult("file contents")
			})
		const listSpy = vi
			.spyOn(listFilesTool as unknown as { handle: (...args: unknown[]) => Promise<void> }, "handle")
			.mockImplementation(async (_task, _block, callbacks) => {
				callOrder.push("list:start")
				await listGate
				callOrder.push("list:end")
				;(callbacks as ToolCallbacks).pushToolResult("dir listing")
			})

		let secondTurnContents: Array<unknown> = []
		const createMessageMock = vi.fn().mockImplementation(async function* (
			_systemPrompt: string,
			messages: Array<{ role: string; content: unknown }>,
			_metadata?: { reasoningEffort?: string },
		) {
			if (createMessageMock.mock.calls.length === 1) {
				yield {
					type: "tool_call",
					id: "read-1",
					name: "read_file",
					arguments: JSON.stringify({ path: "README.md" }),
				}
				yield {
					type: "tool_call",
					id: "list-1",
					name: "list_files",
					arguments: JSON.stringify({ path: "." }),
				}
				return
			}
			// Second turn receives ordered tool_results and completes
			const lastMsg = messages[messages.length - 1]
			const blocks = Array.isArray(lastMsg?.content)
				? (lastMsg.content as Array<{ type: string; content?: unknown }>)
				: []
			secondTurnContents = blocks.map((b) => b.content)
			yield {
				type: "tool_call",
				id: "done-1",
				name: "attempt_completion",
				arguments: JSON.stringify({ result: "Inspected README and directory." }),
			}
		})

		mockBuildApiHandler.mockReturnValue({
			getModel: () => ({
				id: "mock-model",
				info: {
					contextWindow: 128000,
					supportsNativeTools: true,
					supportsReasoningEffort: ["low", "medium", "high"],
				},
			}),
			createMessage: createMessageMock,
		})

		try {
			const mockProvider = {
				getState: vi.fn().mockResolvedValue({
					apiConfiguration: { apiProvider: providerIdentifiers.openaiNative },
				}),
				getMcpHub: vi.fn().mockReturnValue(undefined),
				context: { globalStorageUri: { fsPath: "/tmp/zoo-global" } },
			} as unknown as ClineProvider

			const mockTask = {
				taskId: "parent-1",
				cwd: "/tmp/zoo-subagent-test",
				abort: false,
				abandoned: false,
				apiConfiguration: { apiProvider: providerIdentifiers.openaiNative },
				providerRef: new WeakRef(mockProvider),
				registerSubagentAbortController: vi.fn(),
				unregisterSubagentAbortController: vi.fn(),
				userInputContent: vi.fn(),
			} as unknown as Task

			const runPromise = runParallelSubagents({
				briefs: [{ role: "Reader", prompt: "Inspect README.md", access: "read_only" }],
				parentTask: mockTask,
			})

			// Wait for both read_file and list_files to start concurrently before resolving either
			const earlyFinish = runPromise.then((s) => ({ kind: "finished" as const, states: s }))
			const waitResult = await Promise.race([
				earlyFinish,
				vi
					.waitFor(() => {
						expect(readSpy).toHaveBeenCalledTimes(1)
						expect(listSpy).toHaveBeenCalledTimes(1)
					})
					.then(() => ({ kind: "started" as const })),
			])
			if (waitResult.kind === "finished") {
				throw new Error(`Subagent finished before calling tools: ${JSON.stringify(waitResult.states)}`)
			}
			expect(callOrder.slice(0, 2)).toEqual(["read:start", "list:start"])

			// Resolve list first to ensure tool_results are still ordered as [read-1, list-1]
			resolveList()
			await Promise.resolve()
			resolveRead()

			const states = await runPromise
			expect(states).toHaveLength(1)
			expect({ status: states[0].status, error: states[0].error }).toEqual({
				status: "completed",
				error: undefined,
			})
			expect(createMessageMock).toHaveBeenCalledTimes(2)
			expect(callOrder).toEqual(["read:start", "list:start", "list:end", "read:end"])
			expect(secondTurnContents).toEqual(["file contents", "dir listing"])
			expect(createMessageMock.mock.calls[0][2]).toEqual(
				expect.objectContaining({
					taskId: expect.stringContaining("parent-1:"),
					reasoningEffort: "low",
				}),
			)
		} finally {
			resolveList()
			resolveRead()
			readSpy.mockRestore()
			listSpy.mockRestore()
			mockBuildApiHandler.mockReset()
		}
	})

	it("preserves streamed tool_call_partial IDs so assistant tool_use.id matches tool_result.tool_use_id", async () => {
		const readSpy = vi.spyOn(readFileTool, "handle").mockImplementation(async (_task, _block, callbacks) => {
			callbacks.pushToolResult("file ok")
		})

		let turn = 0
		let capturedSecondTurnMessages: unknown[] = []
		const createMessageMock = vi.fn().mockImplementation((_sys, messages) => {
			turn++
			if (turn === 1) {
				return (async function* () {
					yield {
						type: "tool_call_partial",
						index: 0,
						id: "call_stream_001",
						name: "read_file",
						arguments: '{"path":"a.ts"}',
					}
				})()
			}
			capturedSecondTurnMessages = JSON.parse(JSON.stringify(messages))
			return (async function* () {
				yield { type: "text", text: "Inspected a.ts cleanly." }
			})()
		})

		mockBuildApiHandler.mockReturnValue({
			getModel: () => ({ id: "deepseek-v4.1-flash", info: { contextWindow: 128_000, supportsImages: false } }),
			createMessage: createMessageMock,
		})

		const fakeProvider = {
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
			}),
			getMcpHub: vi.fn().mockReturnValue(undefined),
			context: undefined,
		} as unknown as ClineProvider

		const parentTask = {
			taskId: "parent-id-match",
			cwd: "/repo",
			abort: false,
			abandoned: false,
			providerRef: new WeakRef(fakeProvider),
			apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
			registerSubagentAbortController: vi.fn(),
			unregisterSubagentAbortController: vi.fn(),
			userInputContent: vi.fn(),
		} as unknown as Task

		try {
			const states = await runParallelSubagents({
				briefs: [{ role: "Reviewer", prompt: "Inspect a.ts" }],
				parentTask,
				maxTurns: 3,
			})
			expect(states[0].status).toBe("completed")
			const assistantMsg = capturedSecondTurnMessages[1] as { content: Array<{ id?: string }> }
			const userMsg = capturedSecondTurnMessages[2] as { content: Array<{ tool_use_id?: string }> }
			expect(assistantMsg.content[0].id).toBe("call_stream_001")
			expect(userMsg.content[0].tool_use_id).toBe("call_stream_001")
		} finally {
			readSpy.mockRestore()
			mockBuildApiHandler.mockReset()
		}
	})

	it("includes custom instructions and project AGENTS.md rules in subagent system prompt", async () => {
		const fsPromises = await import("fs/promises")
		const os = await import("os")
		const path = await import("path")
		const tmpDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "zoo-subagent-rules-"))
		let capturedSystemPrompt = ""

		const createMessageMock = vi.fn().mockImplementation((systemPrompt: string) => {
			capturedSystemPrompt = systemPrompt
			return (async function* () {
				yield { type: "text", text: "Followed rules." }
			})()
		})

		mockBuildApiHandler.mockReturnValue({
			getModel: () => ({ id: "deepseek-v4.1-flash", info: { contextWindow: 128_000, supportsImages: false } }),
			createMessage: createMessageMock,
		})

		const fakeProvider = {
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
				customInstructions: "Global subagent rule",
			}),
			getMcpHub: vi.fn().mockReturnValue(undefined),
			context: undefined,
		} as unknown as ClineProvider

		const parentTask = {
			taskId: "parent-rules",
			cwd: tmpDir,
			abort: false,
			abandoned: false,
			providerRef: new WeakRef(fakeProvider),
			apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
			registerSubagentAbortController: vi.fn(),
			unregisterSubagentAbortController: vi.fn(),
			userInputContent: vi.fn(),
		} as unknown as Task

		try {
			await fsPromises.writeFile(path.join(tmpDir, "AGENTS.md"), "Subagent must respect AGENTS.md", "utf8")
			const states = await runParallelSubagents({
				briefs: [{ role: "Auditor", access: "read_only", prompt: "Check repo" }],
				parentTask,
				maxTurns: 2,
			})
			expect(states[0].status).toBe("completed")
			expect(capturedSystemPrompt).toContain("Global subagent rule")
			expect(capturedSystemPrompt).toContain("Subagent must respect AGENTS.md")
		} finally {
			mockBuildApiHandler.mockReset()
			await fsPromises.rm(tmpDir, { recursive: true, force: true })
		}
	})

	it("retries once on a transient 429 error before any chunk is streamed", async () => {
		let attempts = 0
		const createMessageMock = vi.fn().mockImplementation(() => {
			attempts++
			if (attempts === 1) {
				const err = Object.assign(new Error("Rate limited"), {
					status: 429,
					headers: { "retry-after-ms": "5" },
				})
				return {
					[Symbol.asyncIterator]() {
						return this
					},
					next: () => Promise.reject(err),
				}
			}
			return (async function* () {
				yield { type: "text", text: "Recovered after retry." }
			})()
		})

		mockBuildApiHandler.mockReturnValue({
			getModel: () => ({ id: "deepseek-v4.1-flash", info: { contextWindow: 128_000, supportsImages: false } }),
			createMessage: createMessageMock,
		})

		const fakeProvider = {
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
			}),
			getMcpHub: vi.fn().mockReturnValue(undefined),
			context: undefined,
		} as unknown as ClineProvider

		const parentTask = {
			taskId: "parent-retry",
			cwd: process.cwd(),
			abort: false,
			abandoned: false,
			providerRef: new WeakRef(fakeProvider),
			apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
			registerSubagentAbortController: vi.fn(),
			unregisterSubagentAbortController: vi.fn(),
			userInputContent: vi.fn(),
		} as unknown as Task

		try {
			const states = await runParallelSubagents({
				briefs: [{ role: "RetryTester", access: "read_only", prompt: "Inspect status" }],
				parentTask,
				maxTurns: 2,
			})
			expect(attempts).toBe(2)
			expect(states[0].status).toBe("completed")
			expect(states[0].summary).toContain("Recovered after retry.")
		} finally {
			mockBuildApiHandler.mockReset()
		}
	})

	it("accumulates split Anthropic-style usage chunks per turn and stops cleanly between turns on token budget", async () => {
		const listSpy = vi
			.spyOn(listFilesTool as unknown as { handle: (...args: unknown[]) => Promise<void> }, "handle")
			.mockImplementation(async (_task, _block, callbacks) => {
				;(callbacks as ToolCallbacks).pushToolResult("src/")
			})

		const createMessageMock = vi.fn().mockImplementation(async function* () {
			yield { type: "text", text: "Partial findings from turn 1." }
			yield {
				type: "tool_call",
				id: "list-budget-1",
				name: "list_files",
				arguments: JSON.stringify({ path: "." }),
			}
			// message_start: carries input + cache tokens, small initial output
			yield {
				type: "usage",
				inputTokens: 1200,
				outputTokens: 2,
				cacheReadTokens: 200,
				cacheWriteTokens: 0,
			}
			// message_delta: carries outputTokens with inputTokens=0 (must NOT overwrite inputTokens)
			yield {
				type: "usage",
				inputTokens: 0,
				outputTokens: 150,
			}
			// final cost chunk: zero tokens with totalCost (must NOT overwrite tokens)
			yield {
				type: "usage",
				inputTokens: 0,
				outputTokens: 0,
				totalCost: 0.01,
			}
		})

		mockBuildApiHandler.mockReturnValue({
			getModel: () => ({ id: "claude-sonnet-4-5", info: { contextWindow: 200_000, supportsImages: false } }),
			createMessage: createMessageMock,
		})

		const fakeProvider = {
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.anthropic },
			}),
			getMcpHub: vi.fn().mockReturnValue(undefined),
			context: undefined,
		} as unknown as ClineProvider

		const parentTask = {
			taskId: "parent-budget-split",
			cwd: process.cwd(),
			abort: false,
			abandoned: false,
			providerRef: new WeakRef(fakeProvider),
			apiConfiguration: { apiProvider: providerIdentifiers.anthropic },
			registerSubagentAbortController: vi.fn(),
			unregisterSubagentAbortController: vi.fn(),
			userInputContent: vi.fn(),
		} as unknown as Task

		try {
			// Total tokens in turn 1 = 1200 + 200 + 150 (delta replaces initial outputTokens=2) = 1550 >= 1500
			const states = await runParallelSubagents({
				briefs: [{ role: "BudgetTester", access: "read_only", prompt: "Inspect project" }],
				parentTask,
				maxTurns: 4,
				maxTokenBudget: 1500,
			})
			expect(createMessageMock).toHaveBeenCalledTimes(1)
			expect(states[0].status).toBe("completed")
			expect(states[0].turns).toBe(1)
			expect(states[0].summary).toContain("Partial findings from turn 1.")
			expect(states[0].summary).toContain("token budget")
		} finally {
			listSpy.mockRestore()
			mockBuildApiHandler.mockReset()
		}
	})

	it("avoids double-counting OpenAI cached tokens and cumulative usage chunks within one turn", async () => {
		const listSpy = vi
			.spyOn(listFilesTool as unknown as { handle: (...args: unknown[]) => Promise<void> }, "handle")
			.mockImplementation(async (_task, _block, callbacks) => {
				;(callbacks as ToolCallbacks).pushToolResult("ok")
			})

		let turn = 0
		const createMessageMock = vi.fn().mockImplementation(async function* () {
			turn++
			if (turn === 1) {
				yield {
					type: "tool_call",
					id: "list-cum-1",
					name: "list_files",
					arguments: JSON.stringify({ path: "." }),
				}
				// Cumulative intermediate chunk + final chunk where prompt_tokens (800) already includes cacheReadTokens (600)
				yield { type: "usage", inputTokens: 800, outputTokens: 40, cacheReadTokens: 600 }
				yield { type: "usage", inputTokens: 800, outputTokens: 100, cacheReadTokens: 600 }
				return
			}
			// Turn 1 counted as 800 + 100 = 900 (< 1000 budget), so turn 2 still executes and completes cleanly
			yield { type: "text", text: "Done on turn 2." }
			yield { type: "usage", inputTokens: 850, outputTokens: 50, cacheReadTokens: 600 }
		})

		mockBuildApiHandler.mockReturnValue({
			getModel: () => ({ id: "gpt-5", info: { contextWindow: 200_000, supportsImages: false } }),
			createMessage: createMessageMock,
		})

		const fakeProvider = {
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.openaiNative },
			}),
			getMcpHub: vi.fn().mockReturnValue(undefined),
			context: undefined,
		} as unknown as ClineProvider

		const parentTask = {
			taskId: "parent-openai-cache-budget",
			cwd: process.cwd(),
			abort: false,
			abandoned: false,
			providerRef: new WeakRef(fakeProvider),
			apiConfiguration: { apiProvider: providerIdentifiers.openaiNative },
			registerSubagentAbortController: vi.fn(),
			unregisterSubagentAbortController: vi.fn(),
			userInputContent: vi.fn(),
		} as unknown as Task

		try {
			const states = await runParallelSubagents({
				briefs: [{ role: "OpenAICacheTester", access: "read_only", prompt: "Inspect repo" }],
				parentTask,
				maxTurns: 4,
				maxTokenBudget: 1000,
			})
			expect(createMessageMock).toHaveBeenCalledTimes(2)
			expect(states[0].status).toBe("completed")
			expect(states[0].turns).toBe(2)
			expect(states[0].summary).toBe("Done on turn 2.")
		} finally {
			listSpy.mockRestore()
			mockBuildApiHandler.mockReset()
		}
	})

	it("falls back to character-length token estimation when provider reports zero usage", async () => {
		const listSpy = vi
			.spyOn(listFilesTool as unknown as { handle: (...args: unknown[]) => Promise<void> }, "handle")
			.mockImplementation(async (_task, _block, callbacks) => {
				;(callbacks as ToolCallbacks).pushToolResult("ok")
			})

		const createMessageMock = vi.fn().mockImplementation(async function* () {
			yield { type: "text", text: "X".repeat(800) }
			yield {
				type: "tool_call",
				id: "list-est-1",
				name: "list_files",
				arguments: JSON.stringify({ path: "." }),
			}
			// Zero usage reported by provider -> fallback char estimator computes > 300 tokens
			yield { type: "usage", inputTokens: 0, outputTokens: 0 }
		})

		mockBuildApiHandler.mockReturnValue({
			getModel: () => ({ id: "mock-no-usage", info: { contextWindow: 128_000, supportsImages: false } }),
			createMessage: createMessageMock,
		})

		const fakeProvider = {
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
			}),
			getMcpHub: vi.fn().mockReturnValue(undefined),
			context: undefined,
		} as unknown as ClineProvider

		const parentTask = {
			taskId: "parent-zero-usage-fallback",
			cwd: "/tmp/zoo-no-agents-fallback",
			abort: false,
			abandoned: false,
			providerRef: new WeakRef(fakeProvider),
			apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
			registerSubagentAbortController: vi.fn(),
			unregisterSubagentAbortController: vi.fn(),
			userInputContent: vi.fn(),
		} as unknown as Task

		try {
			const states = await runParallelSubagents({
				briefs: [{ role: "ZeroUsageTester", access: "read_only", prompt: "Inspect project" }],
				parentTask,
				maxTurns: 4,
				maxTokenBudget: 300,
			})
			expect(createMessageMock).toHaveBeenCalledTimes(1)
			expect(states[0].status).toBe("completed")
			expect(states[0].summary).toContain("token budget")
		} finally {
			listSpy.mockRestore()
			mockBuildApiHandler.mockReset()
		}
	})

	it("fails loudly instead of writing to shared cwd when parallel write subagents lack git worktree isolation", async () => {
		const fsPromises = await import("fs/promises")
		const os = await import("os")
		const path = await import("path")
		const nonGitDir = await fsPromises.mkdtemp(path.join(os.tmpdir(), "zoo-nogit-subagent-"))

		const createMessageMock = vi.fn()
		mockBuildApiHandler.mockReturnValue({
			getModel: () => ({ id: "mock-model", info: { contextWindow: 128_000, supportsImages: false } }),
			createMessage: createMessageMock,
		})

		const fakeProvider = {
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
			}),
			getMcpHub: vi.fn().mockReturnValue(undefined),
			context: undefined,
		} as unknown as ClineProvider

		const parentTask = {
			taskId: "parent-nogit-write",
			cwd: nonGitDir,
			abort: false,
			abandoned: false,
			providerRef: new WeakRef(fakeProvider),
			apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
			registerSubagentAbortController: vi.fn(),
			unregisterSubagentAbortController: vi.fn(),
			userInputContent: vi.fn(),
		} as unknown as Task

		try {
			const states = await runParallelSubagents({
				briefs: [
					{ role: "WriterA", access: "write", prompt: "Edit A" },
					{ role: "WriterB", access: "write", prompt: "Edit B" },
				],
				parentTask,
				maxTurns: 2,
			})
			expect(createMessageMock).not.toHaveBeenCalled()
			expect(states[0].status).toBe("failed")
			expect(states[1].status).toBe("failed")
			expect(states[0].error).toMatch(/worktree isolation/i)
			expect(states[1].error).toMatch(/worktree isolation/i)
		} finally {
			mockBuildApiHandler.mockReset()
			await fsPromises.rm(nonGitDir, { recursive: true, force: true })
		}
	})

	it("preserves prior turn token count across transient retries before first chunk and tolerates zero-usage turns", async () => {
		const listSpy = vi
			.spyOn(listFilesTool as unknown as { handle: (...args: unknown[]) => Promise<void> }, "handle")
			.mockImplementation(async (_task, _block, callbacks) => {
				;(callbacks as ToolCallbacks).pushToolResult("ok")
			})

		let callNumber = 0
		const createMessageMock = vi.fn().mockImplementation(() => {
			callNumber++
			if (callNumber === 1) {
				// Turn 1: emits 600 tokens (< 1000 budget), so loop proceeds
				return (async function* () {
					yield {
						type: "tool_call",
						id: "list-retry-1",
						name: "list_files",
						arguments: JSON.stringify({ path: "." }),
					}
					yield { type: "usage", inputTokens: 500, outputTokens: 100 }
				})()
			}
			if (callNumber === 2) {
				// Turn 2 attempt 1: fails transiently before any chunk
				const err = Object.assign(new Error("Rate limited"), {
					status: 429,
					headers: { "retry-after-ms": "5" },
				})
				return {
					[Symbol.asyncIterator]() {
						return this
					},
					next: () => Promise.reject(err),
				}
			}
			// Turn 2 attempt 2: emits 0 usage -> budget (600 < 1000) not falsely exceeded, turn 3 completes
			if (callNumber === 3) {
				return (async function* () {
					yield {
						type: "tool_call",
						id: "list-retry-2",
						name: "list_files",
						arguments: JSON.stringify({ path: "src" }),
					}
					yield { type: "usage", inputTokens: 0, outputTokens: 0 }
				})()
			}
			// Turn 3: emits another 3500 tokens (pushes total >= 4000 budget) and calls another tool -> stops before turn 4
			return (async function* () {
				yield { type: "text", text: "Turn 3 progress." }
				yield {
					type: "tool_call",
					id: "list-retry-3",
					name: "list_files",
					arguments: JSON.stringify({ path: "packages" }),
				}
				yield { type: "usage", inputTokens: 3200, outputTokens: 300 }
			})()
		})

		mockBuildApiHandler.mockReturnValue({
			getModel: () => ({ id: "deepseek-v4.1-flash", info: { contextWindow: 128_000, supportsImages: false } }),
			createMessage: createMessageMock,
		})

		const fakeProvider = {
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
			}),
			getMcpHub: vi.fn().mockReturnValue(undefined),
			context: undefined,
		} as unknown as ClineProvider

		const parentTask = {
			taskId: "parent-budget-retry",
			cwd: "/tmp/zoo-no-agents-retry",
			abort: false,
			abandoned: false,
			providerRef: new WeakRef(fakeProvider),
			apiConfiguration: { apiProvider: providerIdentifiers.commandCode },
			registerSubagentAbortController: vi.fn(),
			unregisterSubagentAbortController: vi.fn(),
			userInputContent: vi.fn(),
		} as unknown as Task

		try {
			const states = await runParallelSubagents({
				briefs: [{ role: "BudgetRetryTester", access: "read_only", prompt: "Inspect modules" }],
				parentTask,
				maxTurns: 5,
				maxTokenBudget: 4000,
			})
			expect(callNumber).toBe(4)
			expect(states[0].status).toBe("completed")
			expect(states[0].turns).toBe(3)
			expect(states[0].summary).toContain("Turn 3 progress.")
			expect(states[0].summary).toContain("token budget")
		} finally {
			listSpy.mockRestore()
			mockBuildApiHandler.mockReset()
		}
	})
})
