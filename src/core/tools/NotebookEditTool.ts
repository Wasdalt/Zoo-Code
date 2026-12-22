import * as fs from "node:fs/promises"
import * as path from "node:path"
import type { ClineSayTool } from "@roo-code/types"

import { Task } from "../task/Task"
import { formatResponse } from "../prompts/responses"
import { getReadablePath } from "../../utils/path"
import { isPathOutsideWorkspace } from "../../utils/pathUtils"
import { RecordSource } from "../context-tracking/FileContextTrackerTypes"
import type { ApprovalFileTarget, ToolUse } from "../../shared/tools"

import { BaseTool, ToolCallbacks } from "./BaseTool"

export type NotebookEditMode = "replace" | "insert" | "delete"
export type NotebookCellType = "code" | "markdown" | "raw"

export interface NotebookEditParams {
	path: string
	cell_index: number
	edit_mode: NotebookEditMode
	cell_type?: NotebookCellType | null
	source?: string | null
}

interface JupyterCell {
	cell_type: string
	metadata: Record<string, unknown>
	source: string[]
	outputs?: unknown[]
	execution_count?: number | null
	id?: string
}

interface JupyterNotebook {
	cells: JupyterCell[]
	metadata?: Record<string, unknown>
	nbformat?: number
	nbformat_minor?: number
}

function toNotebookSourceLines(source: string): string[] {
	if (!source) {
		return []
	}
	const normalized = source.replace(/\r\n/g, "\n")
	const lines = normalized.split("\n")
	return lines.map((line, idx) => (idx < lines.length - 1 ? `${line}\n` : line))
}

export class NotebookEditTool extends BaseTool<"notebook_edit"> {
	readonly name = "notebook_edit" as const

	async execute(params: NotebookEditParams, task: Task, callbacks: ToolCallbacks): Promise<void> {
		const { path: rawPath, cell_index: cellIndex, edit_mode: editMode, cell_type: cellType, source } = params
		const { askApproval, handleError, pushToolResult } = callbacks

		try {
			const cleanPath = rawPath?.trim()
			if (!cleanPath) {
				task.consecutiveMistakeCount++
				task.recordToolError("notebook_edit")
				pushToolResult(await task.sayAndCreateMissingParamError("notebook_edit", "path"))
				return
			}
			if (path.extname(cleanPath).toLowerCase() !== ".ipynb") {
				task.consecutiveMistakeCount++
				task.recordToolError("notebook_edit")
				task.didToolFailInCurrentTurn = true
				pushToolResult(formatResponse.toolError("notebook_edit only supports .ipynb files."))
				return
			}
			if (typeof cellIndex !== "number" || !Number.isInteger(cellIndex) || cellIndex < 0) {
				task.consecutiveMistakeCount++
				task.recordToolError("notebook_edit")
				task.didToolFailInCurrentTurn = true
				pushToolResult(formatResponse.toolError("cell_index must be a 0-based non-negative integer."))
				return
			}
			if (editMode !== "delete" && (source === null || source === undefined)) {
				task.consecutiveMistakeCount++
				task.recordToolError("notebook_edit")
				task.didToolFailInCurrentTurn = true
				pushToolResult(formatResponse.toolError(`'source' is required when edit_mode is '${editMode}'.`))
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
			const displayPath = getReadablePath(task.cwd, cleanPath)
			const isOutsideWorkspace = isPathOutsideWorkspace(absPath)
			const isProtected = task.rooProtectedController?.isWriteProtected(absPath) ?? false
			const fileTargets: ApprovalFileTarget[] = [{ absolutePath: absPath, isOutsideWorkspace }]

			const rawJson = await fs.readFile(absPath, "utf8")
			const notebook = JSON.parse(rawJson) as JupyterNotebook
			if (!notebook || !Array.isArray(notebook.cells)) {
				task.didToolFailInCurrentTurn = true
				pushToolResult(formatResponse.toolError(`Invalid Jupyter notebook structure in '${displayPath}'.`))
				return
			}

			const cells = notebook.cells.map((c) => ({ ...c }))
			let actionSummary: string

			if (editMode === "replace") {
				if (cellIndex >= cells.length) {
					task.didToolFailInCurrentTurn = true
					pushToolResult(
						formatResponse.toolError(
							`cell_index ${cellIndex} is out of bounds for replace (notebook has ${cells.length} cell(s)).`,
						),
					)
					return
				}
				const target = cells[cellIndex]
				const nextType = cellType ?? (target.cell_type as NotebookCellType)
				cells[cellIndex] = {
					...target,
					cell_type: nextType,
					source: toNotebookSourceLines(source ?? ""),
					...(nextType === "code" ? { outputs: target.outputs ?? [], execution_count: null } : {}),
				}
				actionSummary = `Replace cell #${cellIndex} (${nextType}) in ${displayPath}`
			} else if (editMode === "insert") {
				if (cellIndex > cells.length) {
					task.didToolFailInCurrentTurn = true
					pushToolResult(
						formatResponse.toolError(
							`cell_index ${cellIndex} is out of bounds for insert (notebook has ${cells.length} cell(s)).`,
						),
					)
					return
				}
				const newType: NotebookCellType = cellType ?? "code"
				const newCell: JupyterCell = {
					cell_type: newType,
					metadata: {},
					source: toNotebookSourceLines(source ?? ""),
					...(newType === "code" ? { execution_count: null, outputs: [] } : {}),
				}
				cells.splice(cellIndex, 0, newCell)
				actionSummary = `Insert ${newType} cell at #${cellIndex} in ${displayPath}`
			} else if (editMode === "delete") {
				if (cellIndex >= cells.length) {
					task.didToolFailInCurrentTurn = true
					pushToolResult(
						formatResponse.toolError(
							`cell_index ${cellIndex} is out of bounds for delete (notebook has ${cells.length} cell(s)).`,
						),
					)
					return
				}
				cells.splice(cellIndex, 1)
				actionSummary = `Delete cell #${cellIndex} in ${displayPath}`
			} else {
				task.didToolFailInCurrentTurn = true
				pushToolResult(formatResponse.toolError(`Unsupported edit_mode '${String(editMode)}'.`))
				return
			}

			const updatedContent = JSON.stringify({ ...notebook, cells }, null, 1) + "\n"
			const preview = editMode === "delete" ? actionSummary : `${actionSummary}\n\n${source ?? ""}`.slice(0, 4000)

			const approvalMessage = JSON.stringify({
				tool: "notebookEdit",
				path: displayPath,
				lineNumber: cellIndex,
				action: editMode,
				content: preview,
				isOutsideWorkspace,
				isProtected,
			} satisfies ClineSayTool)

			const didApprove = await askApproval("tool", approvalMessage, undefined, isProtected, { fileTargets })
			if (!didApprove) {
				return
			}

			await fs.writeFile(absPath, updatedContent, "utf8")
			await task.fileContextTracker.trackFileContext(displayPath, "roo_edited" as RecordSource)

			task.consecutiveMistakeCount = 0
			pushToolResult(`${actionSummary} (total cells: ${cells.length}).`)
		} catch (error) {
			await handleError("editing notebook", error as Error)
		}
	}

	override async handlePartial(task: Task, block: ToolUse<"notebook_edit">): Promise<void> {
		const cellNum = Number(block.params.cell_index)
		const partialMessage = JSON.stringify({
			tool: "notebookEdit",
			path: block.params.path ? getReadablePath(task.cwd, block.params.path) : undefined,
			lineNumber: Number.isFinite(cellNum) ? cellNum : undefined,
			action: block.params.edit_mode ?? "replace",
		} satisfies ClineSayTool)
		await task.ask("tool", partialMessage, block.partial).catch(() => {})
	}
}

export const notebookEditTool = new NotebookEditTool()
