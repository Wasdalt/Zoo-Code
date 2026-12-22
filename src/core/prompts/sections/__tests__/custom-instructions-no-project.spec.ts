import * as fs from "fs/promises"
import * as os from "os"
import * as path from "path"
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

const { mockHomedir } = vi.hoisted(() => ({
	mockHomedir: vi.fn(),
}))

vi.mock("os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("os")>()
	return {
		...actual,
		default: {
			...actual,
			homedir: mockHomedir,
		},
		homedir: mockHomedir,
	}
})

import { addCustomInstructions, loadRuleFiles } from "../custom-instructions"

describe("custom-instructions without active project (empty cwd)", () => {
	let fakeHomeDir: string
	let workDir: string
	let prevProcessCwd: string

	beforeEach(async () => {
		prevProcessCwd = process.cwd()
		fakeHomeDir = await fs.mkdtemp(path.join(os.tmpdir(), "zoo-ci-home-"))
		workDir = await fs.mkdtemp(path.join(os.tmpdir(), "zoo-ci-proc-"))
		mockHomedir.mockReturnValue(fakeHomeDir)
		process.chdir(workDir)
	})

	afterEach(async () => {
		process.chdir(prevProcessCwd)
		await fs.rm(fakeHomeDir, { recursive: true, force: true })
		await fs.rm(workDir, { recursive: true, force: true })
	})

	it("loads global rules and ignores process.cwd() relative project files when cwd is empty", async () => {
		const globalRulesDir = path.join(fakeHomeDir, ".roo", "rules")
		const globalModeRulesDir = path.join(fakeHomeDir, ".roo", "rules-code")
		await fs.mkdir(globalRulesDir, { recursive: true })
		await fs.mkdir(globalModeRulesDir, { recursive: true })

		const globalRulePath = path.join(globalRulesDir, "global.md")
		const globalModeRulePath = path.join(globalModeRulesDir, "mode.md")
		await fs.writeFile(globalRulePath, "Global no-project rule", "utf8")
		await fs.writeFile(globalModeRulePath, "Global code mode rule", "utf8")

		// Files in process.cwd() must NEVER leak in when cwd === "".
		await fs.writeFile(path.join(workDir, "AGENTS.md"), "Stray process AGENTS rule", "utf8")
		await fs.writeFile(path.join(workDir, ".roorules"), "Stray process .roorules", "utf8")
		await fs.writeFile(path.join(workDir, ".roorules-code"), "Stray process .roorules-code", "utf8")

		const loadedGeneric = await loadRuleFiles("")
		expect(loadedGeneric).toContain(`# Rules from ${globalRulePath}:`)
		expect(loadedGeneric).toContain("Global no-project rule")
		expect(loadedGeneric).not.toContain("Stray process")

		const combined = await addCustomInstructions("", "Top global instruction", "", "code")
		expect(combined).toContain("Top global instruction")
		expect(combined).toContain("Global no-project rule")
		expect(combined).toContain("Global code mode rule")
		expect(combined).not.toContain("Stray process")
	})

	it("does not read stray .roorules or AGENTS.md when no global rules exist and cwd is empty", async () => {
		await fs.writeFile(path.join(workDir, "AGENTS.md"), "Stray AGENTS", "utf8")
		await fs.writeFile(path.join(workDir, ".roorules"), "Stray .roorules", "utf8")

		expect(await loadRuleFiles("")).toBe("")
		expect(await addCustomInstructions("", "", "", "code")).toBe("")
	})
})
