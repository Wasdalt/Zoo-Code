import { execFile } from "node:child_process"
import * as fs from "node:fs/promises"
import * as path from "node:path"
import { promisify } from "node:util"
import type { ClineSayTool } from "@roo-code/types"

import { Task } from "../task/Task"
import { formatResponse } from "../prompts/responses"
import { getReadablePath } from "../../utils/path"
import { isPathOutsideWorkspace } from "../../utils/pathUtils"
import type { ApprovalFileTarget, ToolUse } from "../../shared/tools"

import { BaseTool, ToolCallbacks } from "./BaseTool"

const execFileAsync = promisify(execFile)

export type GitInspectAction = "status" | "diff" | "log" | "show" | "blame"

export interface GitInspectParams {
	action: GitInspectAction
	path?: string | null
	ref?: string | null
	base?: string | null
	limit?: number | null
	lines?: string | null
}

const MAX_OUTPUT_CHARS = 32_000
const DEFAULT_LOG_LIMIT = 15
const MAX_LOG_LIMIT = 50
const GIT_TIMEOUT_MS = 15_000

function validateSafeGitRef(value: string | null | undefined, label: string): string | undefined {
	const trimmed = value?.trim()
	if (!trimmed) {
		return undefined
	}
	if (trimmed.startsWith("-") || /[\0\r\n]/.test(trimmed)) {
		throw new Error(`Invalid git ${label} "${trimmed}": refs must not start with '-' or contain control chars.`)
	}
	return trimmed
}

function validateLineRange(value: string | null | undefined): string | undefined {
	const trimmed = value?.trim()
	if (!trimmed) {
		return undefined
	}
	if (!/^\d+,\d+$/.test(trimmed)) {
		throw new Error(`Invalid lines range "${trimmed}": expected "start,end" (e.g. "10,40").`)
	}
	return trimmed
}

function truncateGitOutput(output: string): string {
	if (output.length <= MAX_OUTPUT_CHARS) {
		return output
	}
	const omitted = output.length - MAX_OUTPUT_CHARS
	return `${output.slice(0, MAX_OUTPUT_CHARS)}\n\n[... truncated ${omitted} characters; narrow with path, ref, or limit ...]`
}

async function resolveGitCwd(taskCwd: string, targetPath?: string): Promise<string> {
	if (targetPath) {
		const abs =
			taskCwd && !path.isAbsolute(targetPath) ? path.resolve(taskCwd, targetPath) : path.resolve(targetPath)
		try {
			const stat = await fs.stat(abs)
			return stat.isDirectory() ? abs : path.dirname(abs)
		} catch {
			return path.dirname(abs)
		}
	}
	if (taskCwd) {
		return taskCwd
	}
	throw new Error("No workspace folder is open. Provide an absolute 'path' inside a git repository.")
}

export class GitInspectTool extends BaseTool<"git_inspect"> {
	readonly name = "git_inspect" as const

	async execute(params: GitInspectParams, task: Task, callbacks: ToolCallbacks): Promise<void> {
		const { action, path: rawPath, ref, base, limit, lines } = params
		const { askApproval, handleError, pushToolResult } = callbacks

		try {
			const cleanPath = rawPath?.trim() || undefined
			const safeRef = validateSafeGitRef(ref, "ref")
			const safeBase = validateSafeGitRef(base, "base")
			const safeLines = validateLineRange(lines)

			if (cleanPath && task.rooIgnoreController && !task.rooIgnoreController.validateAccess(cleanPath)) {
				await task.say("rooignore_error", cleanPath)
				task.didToolFailInCurrentTurn = true
				pushToolResult(formatResponse.toolError(formatResponse.rooIgnoreError(cleanPath)))
				return
			}

			const gitCwd = await resolveGitCwd(task.cwd, cleanPath)
			const targetAbs = cleanPath
				? task.cwd && !path.isAbsolute(cleanPath)
					? path.resolve(task.cwd, cleanPath)
					: path.resolve(cleanPath)
				: gitCwd

			const isOutsideWorkspace = isPathOutsideWorkspace(targetAbs)
			const displayPath = cleanPath ? getReadablePath(task.cwd, cleanPath) : undefined
			const fileTargets: ApprovalFileTarget[] | undefined = cleanPath
				? [{ absolutePath: targetAbs, isOutsideWorkspace }]
				: undefined

			const args = this.buildGitArgs({
				action,
				pathArg: targetAbs,
				hasPath: Boolean(cleanPath),
				ref: safeRef,
				base: safeBase,
				limit,
				lines: safeLines,
			})

			const querySummary = [safeBase, safeRef, safeLines].filter(Boolean).join(" ") || undefined
			const approvalMessage = JSON.stringify({
				tool: "gitInspect",
				action,
				path: displayPath,
				query: querySummary,
				isOutsideWorkspace,
			} satisfies ClineSayTool)

			const didApprove = await askApproval(
				"tool",
				approvalMessage,
				undefined,
				undefined,
				fileTargets ? { fileTargets } : undefined,
			)
			if (!didApprove) {
				return
			}

			const { stdout, stderr } = await execFileAsync("git", args, {
				cwd: gitCwd,
				maxBuffer: 4 * 1024 * 1024,
				timeout: GIT_TIMEOUT_MS,
			})

			const combined = (stdout || stderr || "(no output)").trimEnd()
			task.consecutiveMistakeCount = 0
			pushToolResult(truncateGitOutput(combined))
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			if (
				message.includes("not a git repository") ||
				message.startsWith("Invalid ") ||
				message.startsWith("No workspace")
			) {
				task.consecutiveMistakeCount++
				task.recordToolError("git_inspect")
				task.didToolFailInCurrentTurn = true
				pushToolResult(formatResponse.toolError(message))
				return
			}
			await handleError("inspecting git repository", error as Error)
		}
	}

	private buildGitArgs(input: {
		action: GitInspectAction
		pathArg: string
		hasPath: boolean
		ref?: string
		base?: string
		limit?: number | null
		lines?: string
	}): string[] {
		const { action, pathArg, hasPath, ref, base, limit, lines } = input
		switch (action) {
			case "status":
				return hasPath ? ["status", "--short", "--branch", "--", pathArg] : ["status", "--short", "--branch"]
			case "diff": {
				const args = ["diff", "--no-color"]
				if (base && ref) {
					args.push(`${base}..${ref}`)
				} else if (base) {
					args.push(base)
				} else if (ref) {
					args.push(ref)
				}
				if (hasPath) {
					args.push("--", pathArg)
				}
				return args
			}
			case "log": {
				const count = Math.max(1, Math.min(MAX_LOG_LIMIT, Math.trunc(limit ?? DEFAULT_LOG_LIMIT)))
				const args = ["log", `--max-count=${count}`, "--oneline", "--decorate"]
				if (ref) {
					args.push(ref)
				}
				if (hasPath) {
					args.push("--", pathArg)
				}
				return args
			}
			case "show": {
				const target = ref || "HEAD"
				const args = ["show", "--stat", "--patch", "--no-color", target]
				if (hasPath) {
					args.push("--", pathArg)
				}
				return args
			}
			case "blame": {
				if (!hasPath) {
					throw new Error("'blame' action requires 'path'.")
				}
				const args = ["blame", "--line-porcelain"]
				if (lines) {
					args.push("-L", lines)
				}
				if (ref) {
					args.push(ref)
				}
				args.push("--", pathArg)
				return args
			}
			default:
				throw new Error(`Unsupported git_inspect action '${String(action)}'.`)
		}
	}

	override async handlePartial(task: Task, block: ToolUse<"git_inspect">): Promise<void> {
		const action = (block.params.action || "status") as GitInspectAction
		const partialMessage = JSON.stringify({
			tool: "gitInspect",
			action,
			path: block.params.path ? getReadablePath(task.cwd, block.params.path) : undefined,
			query: block.params.ref ?? block.params.base ?? undefined,
		} satisfies ClineSayTool)
		await task.ask("tool", partialMessage, block.partial).catch(() => {})
	}
}

export const gitInspectTool = new GitInspectTool()
