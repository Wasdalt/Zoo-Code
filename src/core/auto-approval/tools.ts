import type { ClineSayTool } from "@roo-code/types"

export function isWriteToolAction(tool: ClineSayTool): boolean {
	return [
		"editedExistingFile",
		"appliedDiff",
		"newFileCreated",
		"generateImage",
		"renameSymbol",
		"notebookEdit",
	].includes(tool.tool)
}

export function isReadOnlyToolAction(tool: ClineSayTool): boolean {
	return [
		"readFile",
		"listFiles",
		"listFilesTopLevel",
		"listFilesRecursive",
		"searchFiles",
		"codebaseSearch",
		"gitInspect",
		"runSlashCommand",
	].includes(tool.tool)
}
