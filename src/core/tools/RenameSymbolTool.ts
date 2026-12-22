import * as path from "path"
import * as vscode from "vscode"
import type { ClineSayTool } from "@roo-code/types"

import { Task } from "../task/Task"
import { formatResponse } from "../prompts/responses"
import { getReadablePath } from "../../utils/path"
import { isPathOutsideWorkspace } from "../../utils/pathUtils"
import { RecordSource } from "../context-tracking/FileContextTrackerTypes"
import type { ApprovalFileTarget, ToolUse } from "../../shared/tools"

import { BaseTool, ToolCallbacks } from "./BaseTool"

export interface RenameSymbolParams {
	path: string
	line: number
	character?: number | null
	new_name: string
}

export class RenameSymbolTool extends BaseTool<"rename_symbol"> {
	readonly name = "rename_symbol" as const

	async execute(params: RenameSymbolParams, task: Task, callbacks: ToolCallbacks): Promise<void> {
		const { path: rawPath, line, character, new_name: rawNewName } = params
		const { askApproval, handleError, pushToolResult } = callbacks

		try {
			const cleanPath = rawPath?.trim()
			const cleanNewName = rawNewName?.trim()

			if (!cleanPath) {
				task.consecutiveMistakeCount++
				task.recordToolError("rename_symbol")
				pushToolResult(await task.sayAndCreateMissingParamError("rename_symbol", "path"))
				return
			}
			if (typeof line !== "number" || !Number.isInteger(line) || line < 1) {
				task.consecutiveMistakeCount++
				task.recordToolError("rename_symbol")
				task.didToolFailInCurrentTurn = true
				pushToolResult(formatResponse.toolError("rename_symbol requires a valid 1-based 'line' integer."))
				return
			}
			if (!cleanNewName || /\s/.test(cleanNewName)) {
				task.consecutiveMistakeCount++
				task.recordToolError("rename_symbol")
				task.didToolFailInCurrentTurn = true
				pushToolResult(
					formatResponse.toolError(
						"rename_symbol requires a non-empty 'new_name' identifier without spaces.",
					),
				)
				return
			}

			if (task.rooIgnoreController && !task.rooIgnoreController.validateAccess(cleanPath)) {
				await task.say("rooignore_error", cleanPath)
				task.didToolFailInCurrentTurn = true
				pushToolResult(formatResponse.toolError(formatResponse.rooIgnoreError(cleanPath)))
				return
			}

			const absPath =
				task.cwd && !path.isAbsolute(cleanPath) ? path.resolve(task.cwd, cleanPath) : path.resolve(cleanPath)
			const uri = vscode.Uri.file(absPath)
			const doc = await vscode.workspace.openTextDocument(uri)
			const position = new vscode.Position(
				Math.max(0, Math.min(line - 1, Math.max(0, doc.lineCount - 1))),
				Math.max(0, (character ?? 1) - 1),
			)

			const workspaceEdit = await vscode.commands.executeCommand<vscode.WorkspaceEdit | undefined>(
				"vscode.executeDocumentRenameProvider",
				uri,
				position,
				cleanNewName,
			)

			const entries = workspaceEdit?.entries() ?? []
			if (!workspaceEdit || entries.length === 0) {
				task.didToolFailInCurrentTurn = true
				pushToolResult(
					`No LSP rename edits returned for ${getReadablePath(task.cwd, cleanPath)}:${line}:${character ?? 1}. Ensure a language server is active and the cursor points to a renameable symbol.`,
				)
				return
			}

			const fileTargets: ApprovalFileTarget[] = []
			const summaryLines: string[] = []
			let totalEdits = 0

			for (const [targetUri, edits] of entries) {
				const fsPath = targetUri.fsPath
				const readable = getReadablePath(task.cwd, fsPath)
				if (task.rooIgnoreController && !task.rooIgnoreController.validateAccess(fsPath)) {
					await task.say("rooignore_error", readable)
					task.didToolFailInCurrentTurn = true
					pushToolResult(formatResponse.toolError(formatResponse.rooIgnoreError(readable)))
					return
				}
				const isOutsideWorkspace = isPathOutsideWorkspace(fsPath)
				const isProtected = task.rooProtectedController?.isWriteProtected(fsPath) ?? false
				if (isProtected) {
					task.didToolFailInCurrentTurn = true
					pushToolResult(formatResponse.toolError(`Cannot rename across write-protected file '${readable}'.`))
					return
				}
				fileTargets.push({ absolutePath: fsPath, isOutsideWorkspace })
				totalEdits += edits.length
				summaryLines.push(`- ${readable} (${edits.length} edit${edits.length === 1 ? "" : "s"})`)
			}

			const previewContent = `Rename symbol to "${cleanNewName}" (${totalEdits} edits in ${entries.length} file${entries.length === 1 ? "" : "s"}):\n${summaryLines.join("\n")}`
			const approvalMessage = JSON.stringify({
				tool: "renameSymbol",
				path: getReadablePath(task.cwd, cleanPath),
				lineNumber: line,
				query: cleanNewName,
				content: previewContent,
				isOutsideWorkspace: fileTargets.some((t) => t.isOutsideWorkspace),
			} satisfies ClineSayTool)

			const didApprove = await askApproval("tool", approvalMessage, undefined, undefined, { fileTargets })
			if (!didApprove) {
				return
			}

			const applied = await vscode.workspace.applyEdit(workspaceEdit)
			if (!applied) {
				task.didToolFailInCurrentTurn = true
				pushToolResult(formatResponse.toolError("VS Code failed to apply the workspace rename edit."))
				return
			}

			for (const [targetUri] of entries) {
				const openDoc = vscode.workspace.textDocuments.find((d) => d.uri.fsPath === targetUri.fsPath)
				if (openDoc?.isDirty) {
					await openDoc.save()
				}
				await task.fileContextTracker.trackFileContext(
					getReadablePath(task.cwd, targetUri.fsPath),
					"roo_edited" as RecordSource,
				)
			}

			task.consecutiveMistakeCount = 0
			pushToolResult(
				`Renamed symbol to "${cleanNewName}" across ${entries.length} file(s) (${totalEdits} edits):\n${summaryLines.join("\n")}`,
			)
		} catch (error) {
			await handleError("renaming symbol", error as Error)
		}
	}

	override async handlePartial(task: Task, block: ToolUse<"rename_symbol">): Promise<void> {
		const lineNum = Number(block.params.line)
		const partialMessage = JSON.stringify({
			tool: "renameSymbol",
			path: block.params.path ? getReadablePath(task.cwd, block.params.path) : undefined,
			lineNumber: Number.isFinite(lineNum) ? lineNum : undefined,
			query: block.params.new_name,
		} satisfies ClineSayTool)
		await task.ask("tool", partialMessage, block.partial).catch(() => {})
	}
}

export const renameSymbolTool = new RenameSymbolTool()
