// npx vitest run core/webview/__tests__/webviewMessageHandler.fork.spec.ts

import * as vscode from "vscode"

import { webviewMessageHandler } from "../webviewMessageHandler"
import type { ClineProvider } from "../ClineProvider"

vi.mock("../../../i18n", () => ({
	t: (key: string, params?: Record<string, unknown>) => (params?.reason ? `${key}: ${params.reason}` : key),
}))

function createMockProvider() {
	return {
		getCurrentTask: vi.fn(),
		forkTaskWithId: vi.fn().mockResolvedValue({ id: "forked-task" }),
		getState: vi.fn().mockResolvedValue({}),
		postMessageToWebview: vi.fn(),
		postStateToWebview: vi.fn(),
		log: vi.fn(),
	} as unknown as ClineProvider
}

describe("webviewMessageHandler - forkTask", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("forks a specific task from history when taskId is provided", async () => {
		const provider = createMockProvider()

		await webviewMessageHandler(provider, { type: "forkTask", taskId: "history-task-1" })

		expect(provider.forkTaskWithId).toHaveBeenCalledExactlyOnceWith("history-task-1", undefined)
	})

	it("falls back to the active task and forwards messageTs when forking from an agent response", async () => {
		const provider = createMockProvider()
		vi.mocked(provider.getCurrentTask).mockReturnValue({ taskId: "active-task-9" } as never)

		await webviewMessageHandler(provider, { type: "forkTask", messageTs: 123456 })

		expect(provider.forkTaskWithId).toHaveBeenCalledExactlyOnceWith("active-task-9", 123456)
	})

	it("shows an informational message when no active task or taskId is available", async () => {
		const provider = createMockProvider()
		const infoSpy = vi.spyOn(vscode.window, "showInformationMessage")
		vi.mocked(provider.getCurrentTask).mockReturnValue(undefined)

		await webviewMessageHandler(provider, { type: "forkTask" })

		expect(provider.forkTaskWithId).not.toHaveBeenCalled()
		expect(infoSpy).toHaveBeenCalledWith("common:errors.fork_no_active_task")
	})

	it("surfaces an error message when forkTaskWithId rejects", async () => {
		const provider = createMockProvider()
		const errSpy = vi.spyOn(vscode.window, "showErrorMessage")
		vi.mocked(provider.forkTaskWithId).mockRejectedValue(new Error("Missing history"))

		await webviewMessageHandler(provider, { type: "forkTask", taskId: "missing" })

		expect(errSpy).toHaveBeenCalledWith("common:errors.fork_failed: Missing history")
	})
})
