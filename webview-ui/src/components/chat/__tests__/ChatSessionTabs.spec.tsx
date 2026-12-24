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
				"chat:sessionTabs.newTabTitle": "New chat",
				"chat:sessionTabs.newTabTooltip": "Open a new session tab",
				"chat:sessionTabs.untitled": "New task",
				"chat:sessionTabs.unread": "Updated in background",
				"chat:sessionTabs.statusRunning": "Running",
				"chat:sessionTabs.statusWaiting": "Waiting for input",
				"chat:sessionTabs.statusCompleted": "Completed",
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

	it("renders nothing when tabs list is empty", () => {
		const { container } = render(<ChatSessionTabs tabs={[]} />)
		expect(container).toBeEmptyDOMElement()
	})

	it("renders tabs, status indicators, and unread indicator for background tabs", () => {
		const tabs: SessionTabInfo[] = [
			{ taskId: "t1", title: "Fix login", status: "running", isActive: true, hasUnread: true },
			{ taskId: "t2", title: "Refactor API", status: "waiting", isActive: false, hasUnread: true },
			{ taskId: "t3", title: "", status: "completed", isActive: false },
			{ taskId: "__draft__", title: "", status: "draft", isActive: false },
		]

		render(<ChatSessionTabs tabs={tabs} />)

		expect(screen.getByTestId("chat-session-tabs")).toBeInTheDocument()
		expect(screen.getByTestId("session-tab-status-running")).toBeInTheDocument()
		expect(screen.getByTestId("session-tab-status-waiting")).toBeInTheDocument()
		expect(screen.getByTestId("session-tab-status-completed")).toBeInTheDocument()
		expect(screen.getByTestId("session-tab-status-draft")).toBeInTheDocument()
		expect(screen.getByText("Fix login")).toBeInTheDocument()
		expect(screen.getByText("Refactor API")).toBeInTheDocument()
		expect(screen.getByText("New task")).toBeInTheDocument()
		expect(screen.getByText("New chat")).toBeInTheDocument()
		// Active tab should not show unread dot; inactive unread tab should
		expect(screen.queryByTestId("session-tab-unread-t1")).not.toBeInTheDocument()
		expect(screen.getByTestId("session-tab-unread-t2")).toBeInTheDocument()
	})

	it("posts switchSessionTab, closeSessionTab, and newSessionTab messages", () => {
		const mockPostMessage = vi.mocked(vscode.postMessage)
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
	})
})
