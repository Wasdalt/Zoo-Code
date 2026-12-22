import ExcelJS from "exceljs"
import type { Buffer as NodeBuffer } from "node:buffer"

// ExcelJS 4.4.0 declares its Buffer as an ArrayBuffer, but its Node loader accepts
// Node Buffers directly. Correct that boundary without casts or copying the input.
declare module "exceljs" {
	interface Xlsx {
		load(buffer: NodeBuffer, options?: Partial<XlsxReadOptions>): Promise<Workbook>
	}
}

const ROW_LIMIT = 50000

function formatCellValue(cell: ExcelJS.Cell): string {
	const value = cell.value
	if (value === null || value === undefined) {
		return ""
	}

	// Handle error values (#DIV/0!, #N/A, etc.)
	if (typeof value === "object" && "error" in value) {
		return `[Error: ${value.error}]`
	}

	// Handle dates - ExcelJS can parse them as Date objects
	if (value instanceof Date) {
		return value.toISOString().split("T")[0]
	}

	// Handle rich text
	if (typeof value === "object" && "richText" in value) {
		return value.richText.map((rt) => rt.text).join("")
	}

	// Handle hyperlinks
	if (typeof value === "object" && "text" in value && "hyperlink" in value) {
		return `${value.text} (${value.hyperlink})`
	}

	// Handle formulas - get the calculated result
	if (typeof value === "object" && "formula" in value) {
		if ("result" in value && value.result !== undefined && value.result !== null) {
			return value.result.toString()
		} else {
			return `[Formula: ${value.formula}]`
		}
	}

	return value.toString()
}

export async function extractTextFromXLSX(source: Buffer, sheetName?: string): Promise<string> {
	const workbook = new ExcelJS.Workbook()
	await workbook.xlsx.load(source)
	return formatWorkbook(workbook, sheetName)
}

export function formatWorkbook(workbook: ExcelJS.Workbook, sheetName?: string): string {
	let excelText = ""
	const normalizedTarget = sheetName?.trim().toLowerCase()
	const visibleSheetNames: string[] = []
	let matched = false

	workbook.eachSheet((worksheet, _sheetId) => {
		if (worksheet.state === "hidden" || worksheet.state === "veryHidden") {
			return
		}
		visibleSheetNames.push(worksheet.name)
		if (normalizedTarget && worksheet.name.toLowerCase() !== normalizedTarget) {
			return
		}
		matched = true

		excelText += `--- Sheet: ${worksheet.name} ---\n`

		worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
			if (rowNumber > ROW_LIMIT) {
				excelText += `[... truncated at row ${rowNumber} ...]\n`
				return false
			}

			const rowTexts: string[] = []
			let hasContent = false

			row.eachCell({ includeEmpty: true }, (cell, _colNumber) => {
				const cellText = formatCellValue(cell)
				if (cellText.trim()) {
					hasContent = true
				}
				rowTexts.push(cellText)
			})

			if (hasContent) {
				excelText += rowTexts.join("\t") + "\n"
			}

			return true
		})

		excelText += "\n"
	})

	if (normalizedTarget && !matched) {
		const available = visibleSheetNames.length > 0 ? visibleSheetNames.join(", ") : "(none)"
		return `Sheet "${sheetName}" not found. Available sheets: ${available}`
	}

	return excelText.trim()
}
