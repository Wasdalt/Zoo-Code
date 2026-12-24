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

	it("always renders New session tab active when no session tasks are open", () => {
		render(<ChatSessionTabs tabs={[]} />)
		expect(screen.getByTestId("chat-session-tabs")).toBeInTheDocument()
		const newTab = screen.getByTestId("session-tab-new")
		expect(newTab).toHaveAttribute("aria-selected", "true")
		expect(screen.getByText("New session")).toBeInTheDocument()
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

		expect(screen.getByTestId("session-tab-new")).toHaveAttribute("aria-selected", "false")
		expect(screen.getByTestId("session-tab-status-running")).toBeInTheDocument()
		expect(screen.getByTestId("session-tab-status-waiting")).toBeInTheDocument()
		expect(screen.getByTestId("session-tab-status-completed")).toBeInTheDocument()
		expect(screen.getByTestId("session-tab-status-error")).toBeInTheDocument()
		expect(screen.getByText("Fix login")).toBeInTheDocument()
		expect(screen.getByText("Refactor API")).toBeInTheDocument()
		expect(screen.getByText("New task")).toBeInTheDocument()
		expect(screen.getByText("Broken build")).toBeInTheDocument()
		expect(screen.queryByTestId("session-tab-unread-t1")).not.toBeInTheDocument()
		expect(screen.getByTestId("session-tab-unread-t2")).toBeInTheDocument()
	})

	it("posts switchSessionTab, closeSessionTab, newSessionTab, and historyButtonClicked messages", () => {
		const mockPostMessage = vi.mocked(vscode.postMessage)
		const winPostSpy = vi.spyOn(window, "postMessage")
		const onNewTab = vi.fn()
		const tabs: SessionTabInfo[] = [
			{ taskId: "t1", title: "Session 1", status: "running", isActive: true },
			{ taskId: "t2", title: "Session 2", status: "idle", isActive: false },
		]

		render(<ChatSessionTabs tabs={tabs} onNewTab={onNewTab} />)

		fireEvent.click(screen.getByTestId("session-tab-t2"))
		expect(mockPostMessage).toHaveBeenCalledWith({ type: "switchSessionTab", taskId: "t2" })

		fireEvent.click(screen.getByTestId("session-tab-close-t2"))
		expect(mockPostMessage).toHaveBeenCalledWith({ type: "closeSessionTab", taskId: "t2" })
		expect(mockPostMessage).toHaveBeenCalledTimes(2)

		fireEvent(screen.getByTestId("session-tab-t1"), new MouseEvent("auxclick", { bubbles: true, button: 1 }))
		expect(mockPostMessage).toHaveBeenCalledWith({ type: "closeSessionTab", taskId: "t1" })

		fireEvent.click(screen.getByTestId("session-tab-new"))
		expect(onNewTab).toHaveBeenCalledTimes(1)
		expect(mockPostMessage).toHaveBeenCalledWith({ type: "newSessionTab" })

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

	it("scrolls tabs horizontally on mouse wheel without rendering scrollbar or arrow buttons", () => {
		const tabs: SessionTabInfo[] = Array.from({ length: 8 }, (_, idx) => ({
			taskId: `t${idx}`,
			title: `Session ${idx}`,
			status: "idle" as const,
			isActive: idx === 0,
		}))

		render(<ChatSessionTabs tabs={tabs} />)

		const scroller = screen.getByTestId("chat-session-tabs-scroller")
		Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 240 })
		Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 760 })
		let currentScrollLeft = 0
		Object.defineProperty(scroller, "scrollLeft", {
			configurable: true,
			get: () => currentScrollLeft,
			set: (v: number) => {
				currentScrollLeft = Math.max(0, Math.min(520, v))
			},
		})

		expect(screen.queryByTestId("session-tabs-scroll-left")).not.toBeInTheDocument()
		expect(screen.queryByTestId("session-tabs-scroll-right")).not.toBeInTheDocument()

		fireEvent.wheel(scroller, { deltaY: 120, deltaX: 0 })
		expect(currentScrollLeft).toBe(120)

		fireEvent.wheel(scroller, { deltaY: 0, deltaX: -40 })
		expect(currentScrollLeft).toBe(80)
	})
})
