import { render, screen, fireEvent } from "@/utils/test-utils"
import { vscode } from "@/utils/vscode"
import type { SessionTabInfo } from "@roo-code/types"

import { ChatSessionTabs } from "../ChatSessionTabs"

vi.mock("@src/utils/vscode", () => ({
	vscode: {
		postMessage: vi.fn(),
	},
}))

vi.mock("@src/i18n/TranslationContext", () => ({
	useAppTranslation: () => ({
		t: (key: string, params?: Record<string, string>) => {
			if (key === "chat:sessionTabs.closeTab") {
				return `Close ${params?.title ?? ""}`
			}
			const map: Record<string, string> = {
				"chat:sessionTabs.ariaLabel": "Chat sessions",
				"chat:sessionTabs.newTabTitle": "New session",
				"chat:sessionTabs.newTabTooltip": "Open a new session",
				"chat:sessionTabs.historyTooltip": "History",
				"chat:sessionTabs.moreTabs": "More tabs",
				"chat:sessionTabs.untitled": "New task",
				"chat:sessionTabs.unread": "Updated in background",
				"chat:sessionTabs.statusRunning": "Running",
				"chat:sessionTabs.statusWaiting": "Waiting for input",
				"chat:sessionTabs.statusError": "Error",
				"chat:sessionTabs.statusCompleted": "Ready",
				"chat:sessionTabs.statusDraft": "Draft",
				"chat:sessionTabs.statusIdle": "Idle",
			}
			return map[key] ?? key
		},
	}),
}))

describe("ChatSessionTabs", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("does not render New session tab when no session tasks are open", () => {
		render(<ChatSessionTabs tabs={[]} />)
		expect(screen.getByTestId("chat-session-tabs")).toBeInTheDocument()
		expect(screen.queryByTestId("session-tab-new")).not.toBeInTheDocument()
		expect(screen.queryByText("New session")).not.toBeInTheDocument()
		expect(screen.getByTestId("session-tab-history")).toBeInTheDocument()
	})

	it("renders tabs, status indicators (running, error, waiting, ready), and unread indicator", () => {
		const tabs: SessionTabInfo[] = [
			{ taskId: "t1", title: "Fix login", status: "running", isActive: true, hasUnread: true },
			{ taskId: "t2", title: "Refactor API", status: "waiting", isActive: false, hasUnread: true },
			{ taskId: "t3", title: "", status: "completed", isActive: false },
			{ taskId: "t4", title: "Broken build", status: "error", isActive: false },
			{ taskId: "__draft__", title: "", status: "draft", isActive: true },
		]

		render(<ChatSessionTabs tabs={tabs} />)

		expect(screen.queryByTestId("session-tab-new")).not.toBeInTheDocument()
		expect(screen.getAllByTestId("session-tab-status-running").length).toBeGreaterThan(0)
		expect(screen.getAllByTestId("session-tab-status-waiting").length).toBeGreaterThan(0)
		expect(screen.getAllByTestId("session-tab-status-completed").length).toBeGreaterThan(0)
		expect(screen.getAllByTestId("session-tab-status-error").length).toBeGreaterThan(0)
		expect(screen.getAllByText("Fix login").length).toBeGreaterThan(0)
		expect(screen.getAllByText("Refactor API").length).toBeGreaterThan(0)
		expect(screen.getAllByText("New task").length).toBeGreaterThan(0)
		expect(screen.getAllByText("Broken build").length).toBeGreaterThan(0)
		expect(screen.queryByTestId("session-tab-unread-t1")).not.toBeInTheDocument()
		expect(screen.getByTestId("session-tab-unread-t2")).toBeInTheDocument()
	})

	it("posts switchSessionTab, closeSessionTab, and historyButtonClicked messages", () => {
		const mockPostMessage = vi.mocked(vscode.postMessage)
		const winPostSpy = vi.spyOn(window, "postMessage")
		const tabs: SessionTabInfo[] = [
			{ taskId: "t1", title: "Session 1", status: "running", isActive: true },
			{ taskId: "t2", title: "Session 2", status: "idle", isActive: false },
		]

		render(<ChatSessionTabs tabs={tabs} />)

		fireEvent.click(screen.getByTestId("session-tab-t2"))
		expect(mockPostMessage).toHaveBeenCalledWith({ type: "switchSessionTab", taskId: "t2" })

		fireEvent.click(screen.getByTestId("session-tab-close-t2"))
		expect(mockPostMessage).toHaveBeenCalledWith({ type: "closeSessionTab", taskId: "t2" })
		expect(mockPostMessage).toHaveBeenCalledTimes(2)

		fireEvent(screen.getByTestId("session-tab-t1"), new MouseEvent("auxclick", { bubbles: true, button: 1 }))
		expect(mockPostMessage).toHaveBeenCalledWith({ type: "closeSessionTab", taskId: "t1" })

		expect(screen.queryByTestId("session-tab-new")).not.toBeInTheDocument()

		fireEvent.click(screen.getByTestId("session-tab-history"))
		expect(winPostSpy).toHaveBeenCalledWith({ type: "action", action: "historyButtonClicked" }, "*")
		winPostSpy.mockRestore()
	})

	it("uses custom title or falls back cleanly when closing/switching via ExtensionStateContext", () => {
		const tabs: SessionTabInfo[] = [
			{ taskId: "t1", title: "Alpha session", status: "completed", isActive: false },
			{ taskId: "t2", title: "Beta session", status: "idle", isActive: true },
			{ taskId: "t3", title: "Gamma session", status: "running", isActive: false },
		]

		render(<ChatSessionTabs tabs={tabs} />)

		expect(screen.getByTestId("session-tab-t1")).toHaveAttribute("aria-selected", "false")
		expect(screen.getByTestId("session-tab-t2")).toHaveAttribute("aria-selected", "true")
		expect(screen.getByTestId("session-tab-t3")).toHaveAttribute("aria-selected", "false")
	})

	it("caps visible tabs at five and moves the rest into the overflow menu", async () => {
		const tabs: SessionTabInfo[] = Array.from({ length: 8 }, (_, idx) => ({
			taskId: `t${idx}`,
			title: `Session ${idx}`,
			status: "idle" as const,
			isActive: idx === 0,
		}))

		render(<ChatSessionTabs tabs={tabs} />)

		expect(screen.getAllByTestId(/^session-tab-t\d+$/)).toHaveLength(5)
		expect(screen.getByTestId("session-tab-overflow")).toBeInTheDocument()
		expect(screen.queryByTestId("session-tab-t5")).not.toBeInTheDocument()
	})

	it("collapses non-fitting tabs into overflow menu and keeps active tab visible", async () => {
		const { act } = await import("@testing-library/react")
		let roCallback: ((entries: { contentRect: { width: number } }[]) => void) | null = null
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(cb: (entries: { contentRect: { width: number } }[]) => void) {
					roCallback = cb
				}
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		)
		const mockPostMessage = vi.mocked(vscode.postMessage)
		const tabs: SessionTabInfo[] = Array.from({ length: 8 }, (_, idx) => ({
			taskId: `t${idx}`,
			title: `Session ${idx}`,
			status: "idle" as const,
			isActive: idx === 0,
		}))

		try {
			render(<ChatSessionTabs tabs={tabs} />)

			act(() => {
				roCallback?.([{ contentRect: { width: 260 } }])
			})

			expect(screen.getByTestId("session-tab-overflow")).toBeInTheDocument()
			expect(screen.getByTestId("session-tab-t0")).toBeInTheDocument()
			expect(screen.getByTestId("session-tab-t1")).toBeInTheDocument()
			expect(screen.queryByTestId("session-tab-t2")).not.toBeInTheDocument()
			expect(screen.queryByTestId("chat-session-tabs-scroller")).not.toBeInTheDocument()

			fireEvent.click(screen.getByTestId("session-tab-overflow"))
			expect(await screen.findByTestId("session-tab-overflow-t5")).toBeInTheDocument()

			fireEvent.click(screen.getByTestId("session-tab-overflow-t5"))
			expect(mockPostMessage).toHaveBeenCalledWith({ type: "switchSessionTab", taskId: "t5" })

			fireEvent.click(screen.getByTestId("session-tab-overflow"))
			fireEvent.click(await screen.findByTestId("session-tab-overflow-close-t6"))
			expect(mockPostMessage).toHaveBeenCalledWith({ type: "closeSessionTab", taskId: "t6" })
		} finally {
			vi.unstubAllGlobals()
		}
	})
})
