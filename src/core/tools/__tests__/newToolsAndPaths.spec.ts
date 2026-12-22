import * as fs from "node:fs/promises"
import * as os from "node:os"
import * as path from "node:path"
import ExcelJS from "exceljs"
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest"

vi.mock("vscode", () => ({
	workspace: {
		workspaceFolders: undefined,
		openTextDocument: vi.fn(),
		applyEdit: vi.fn(),
		textDocuments: [],
	},
	commands: {
		executeCommand: vi.fn(),
	},
	Uri: {
		file: (fsPath: string) => ({ fsPath, toString: () => `file://${fsPath}` }),
	},
	Position: class Position {
		constructor(
			public line: number,
			public character: number,
		) {}
	},
}))

import * as vscode from "vscode"
import type { Task } from "../../task/Task"
import { resolveDirectoryToolPath } from "../helpers/directoryTarget"
import { formatWorkbook } from "../../../integrations/misc/extract-text-from-xlsx"
import { parsePdfPageSpec } from "../../../integrations/misc/extract-text"
import { GitInspectTool } from "../GitInspectTool"
import { NotebookEditTool } from "../NotebookEditTool"
import { RenameSymbolTool } from "../RenameSymbolTool"

function makeTaskMock(cwd: string) {
	return {
		cwd,
		consecutiveMistakeCount: 0,
		didToolFailInCurrentTurn: false,
		recordToolError: vi.fn(),
		sayAndCreateMissingParamError: vi.fn(async (_tool: string, param: string) => `Missing ${param}`),
		say: vi.fn().mockResolvedValue(undefined),
		ask: vi.fn().mockResolvedValue({ response: "yesButtonClicked" }),
		rooIgnoreController: { validateAccess: vi.fn(() => true) },
		rooProtectedController: { isWriteProtected: vi.fn(() => false) },
		fileContextTracker: { trackFileContext: vi.fn().mockResolvedValue(undefined) },
		providerRef: { deref: () => undefined },
	} as unknown as Task
}

function makeCallbacks(approved = true) {
	return {
		askApproval: vi.fn().mockResolvedValue(approved),
		handleError: vi.fn().mockResolvedValue(undefined),
		pushToolResult: vi.fn(),
		toolCallId: "call_test",
	}
}

describe("no-project directory resolution, PDF pages & XLSX sheets, and deferred tools", () => {
	let tempDir: string

	beforeEach(async () => {
		tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "zoo-new-tools-"))
	})

	afterEach(async () => {
		vi.clearAllMocks()
		await fs.rm(tempDir, { recursive: true, force: true })
	})

	it("resolves absolute paths when no project is open and rejects relative paths without cwd", () => {
		const ext = resolveDirectoryToolPath("", tempDir)
		expect(ext).toEqual({ absolutePath: path.resolve(tempDir) })

		const rel = resolveDirectoryToolPath("", ".")
		expect("error" in rel).toBe(true)

		const normal = resolveDirectoryToolPath("/repo", "src")
		expect(normal).toEqual({ absolutePath: path.resolve("/repo", "src") })
	})

	it("parses PDF page ranges and filters XLSX sheets cleanly", async () => {
		expect(parsePdfPageSpec("1-3, 5, 2", 10)).toEqual([1, 2, 3, 5])
		expect(() => parsePdfPageSpec("5-2", 10)).toThrow(/Invalid PDF page range/)
		expect(() => parsePdfPageSpec("15", 5)).toThrow(/produced no pages/)

		const wb = new ExcelJS.Workbook()
		const s1 = wb.addWorksheet("Summary")
		s1.addRow(["Metric", "Value"])
		s1.addRow(["Users", 42])
		const s2 = wb.addWorksheet("Details")
		s2.addRow(["Id", "Name"])
		s2.addRow([1, "Alpha"])

		const filtered = formatWorkbook(wb, "details")
		expect(filtered).toContain("--- Sheet: Details ---")
		expect(filtered).not.toContain("--- Sheet: Summary ---")

		const missing = formatWorkbook(wb, "Nope")
		expect(missing).toContain('Sheet "Nope" not found. Available sheets: Summary, Details')
	})

	it("git_inspect runs read-only git log on a real repo and blocks dash-prefixed refs", async () => {
		const { execFileSync } = await import("node:child_process")
		execFileSync("git", ["init"], { cwd: tempDir })
		execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tempDir })
		execFileSync("git", ["config", "user.name", "Test"], { cwd: tempDir })
		await fs.writeFile(path.join(tempDir, "hello.txt"), "hi\n", "utf8")
		execFileSync("git", ["add", "hello.txt"], { cwd: tempDir })
		execFileSync("git", ["commit", "-m", "initial commit"], { cwd: tempDir })

		const tool = new GitInspectTool()
		const task = makeTaskMock(tempDir)
		const cb = makeCallbacks(true)

		await tool.execute({ action: "log", limit: 5 }, task, cb)
		expect(cb.askApproval).toHaveBeenCalledOnce()
		expect(cb.pushToolResult).toHaveBeenCalledWith(expect.stringContaining("initial commit"))

		const badCb = makeCallbacks(true)
		await tool.execute({ action: "diff", ref: "--ext-diff" }, task, badCb)
		expect(badCb.askApproval).not.toHaveBeenCalled()
		expect(badCb.pushToolResult).toHaveBeenCalledWith(expect.stringContaining("must not start with '-'"))
	})

	it("notebook_edit replaces, inserts, and deletes cells cleanly", async () => {
		const nbPath = path.join(tempDir, "demo.ipynb")
		const initial = {
			cells: [{ cell_type: "code", metadata: {}, execution_count: 1, outputs: [], source: ["x = 1\n"] }],
			metadata: {},
			nbformat: 4,
			nbformat_minor: 5,
		}
		await fs.writeFile(nbPath, JSON.stringify(initial), "utf8")

		const tool = new NotebookEditTool()
		const task = makeTaskMock(tempDir)

		const cbInsert = makeCallbacks(true)
		await tool.execute(
			{ path: "demo.ipynb", cell_index: 1, edit_mode: "insert", cell_type: "markdown", source: "# Title\nBody" },
			task,
			cbInsert,
		)
		expect(cbInsert.pushToolResult).toHaveBeenCalledWith(expect.stringContaining("total cells: 2"))

		const afterInsert = JSON.parse(await fs.readFile(nbPath, "utf8"))
		expect(afterInsert.cells[1].cell_type).toBe("markdown")
		expect(afterInsert.cells[1].source).toEqual(["# Title\n", "Body"])

		const cbDelete = makeCallbacks(true)
		await tool.execute({ path: "demo.ipynb", cell_index: 0, edit_mode: "delete" }, task, cbDelete)
		const afterDelete = JSON.parse(await fs.readFile(nbPath, "utf8"))
		expect(afterDelete.cells).toHaveLength(1)
	})

	it("rename_symbol applies LSP WorkspaceEdit after approval", async () => {
		const filePath = path.join(tempDir, "sample.ts")
		await fs.writeFile(filePath, "export const oldName = 1\n", "utf8")

		vi.mocked(vscode.workspace.openTextDocument).mockResolvedValue({
			lineCount: 1,
		} as unknown as vscode.TextDocument)
		const fakeUri = vscode.Uri.file(filePath)
		vi.mocked(vscode.commands.executeCommand).mockResolvedValue({
			entries: () => [[fakeUri, [{ range: {}, newText: "newName" }]]],
		} as unknown as vscode.WorkspaceEdit)
		vi.mocked(vscode.workspace.applyEdit).mockResolvedValue(true)

		const tool = new RenameSymbolTool()
		const task = makeTaskMock(tempDir)
		const cb = makeCallbacks(true)

		await tool.execute({ path: "sample.ts", line: 1, character: 14, new_name: "newName" }, task, cb)
		expect(cb.askApproval).toHaveBeenCalledOnce()
		expect(vscode.workspace.applyEdit).toHaveBeenCalledOnce()
		expect(cb.pushToolResult).toHaveBeenCalledWith(expect.stringContaining('Renamed symbol to "newName"'))
	})
})
