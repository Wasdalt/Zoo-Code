import { memo, useEffect, useRef } from "react"
import { Check, Circle, Loader2, MessageSquarePlus, Plus, X } from "lucide-react"
import type { SessionTabInfo, SessionTabStatus } from "@roo-code/types"

import { cn } from "@src/lib/utils"
import { StandardTooltip } from "@src/components/ui"
import { useAppTranslation } from "@src/i18n/TranslationContext"
import { vscode } from "@src/utils/vscode"

export interface ChatSessionTabsProps {
	tabs: SessionTabInfo[]
	onNewTab?: () => void
	className?: string
}

const getStatusLabelKey = (status: SessionTabStatus): string => {
	switch (status) {
		case "running":
			return "chat:sessionTabs.statusRunning"
		case "waiting":
			return "chat:sessionTabs.statusWaiting"
		case "completed":
			return "chat:sessionTabs.statusCompleted"
		case "draft":
			return "chat:sessionTabs.statusDraft"
		default:
			return "chat:sessionTabs.statusIdle"
	}
}

const StatusIndicator = ({ status }: { status: SessionTabStatus }) => {
	switch (status) {
		case "running":
			return (
				<Loader2
					data-testid="session-tab-status-running"
					className="size-3 shrink-0 animate-spin text-vscode-charts-blue"
				/>
			)
		case "waiting":
			return (
				<span
					data-testid="session-tab-status-waiting"
					className="size-2 shrink-0 rounded-full bg-vscode-charts-orange animate-pulse"
				/>
			)
		case "completed":
			return (
				<Check
					data-testid="session-tab-status-completed"
					className="size-3 shrink-0 text-vscode-charts-green"
				/>
			)
		case "draft":
			return (
				<MessageSquarePlus
					data-testid="session-tab-status-draft"
					className="size-3 shrink-0 text-vscode-descriptionForeground"
				/>
			)
		default:
			return (
				<Circle
					data-testid="session-tab-status-idle"
					className="size-2 shrink-0 fill-current text-vscode-descriptionForeground/60"
				/>
			)
	}
}

export const ChatSessionTabs = memo(({ tabs, onNewTab, className }: ChatSessionTabsProps) => {
	const { t } = useAppTranslation()
	const activeTabRef = useRef<HTMLButtonElement | null>(null)

	const activeTabId = tabs.find((tab) => tab.isActive)?.taskId

	useEffect(() => {
		const el = activeTabRef.current
		if (el && typeof el.scrollIntoView === "function") {
			el.scrollIntoView({ block: "nearest", inline: "nearest" })
		}
	}, [activeTabId, tabs.length])

	if (!tabs || tabs.length === 0) {
		return null
	}

	const handleSwitchTab = (taskId: string) => {
		vscode.postMessage({ type: "switchSessionTab", taskId })
	}

	const handleCloseTab = (taskId: string) => {
		vscode.postMessage({ type: "closeSessionTab", taskId })
	}

	const handleNewTab = () => {
		onNewTab?.()
		vscode.postMessage({ type: "newSessionTab" })
	}

	return (
		<div
			role="tablist"
			aria-label={t("chat:sessionTabs.ariaLabel")}
			data-testid="chat-session-tabs"
			className={cn(
				"flex items-center gap-1 px-2 py-1 border-b border-vscode-panel-border/70 bg-vscode-sideBar-background/80 overflow-x-auto shrink-0 select-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
				className,
			)}>
			<div className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
				{tabs.map((tab) => {
					const displayTitle =
						tab.status === "draft"
							? t("chat:sessionTabs.newTabTitle")
							: tab.title?.trim() || t("chat:sessionTabs.untitled")
					const statusText = t(getStatusLabelKey(tab.status))
					const tooltipText = `${displayTitle} · ${statusText}`

					return (
						<StandardTooltip key={tab.taskId} content={tooltipText}>
							<div
								role="presentation"
								className={cn(
									"group relative flex items-center max-w-[172px] min-w-[72px] shrink-0 rounded-md border transition-colors",
									tab.isActive
										? "bg-vscode-tab-activeBackground text-vscode-tab-activeForeground border-vscode-panel-border shadow-xs"
										: "bg-transparent text-vscode-tab-inactiveForeground border-transparent hover:bg-vscode-list-hoverBackground/70 hover:text-vscode-foreground",
								)}>
								<button
									ref={tab.isActive ? activeTabRef : undefined}
									type="button"
									role="tab"
									aria-selected={tab.isActive}
									data-testid={`session-tab-${tab.taskId}`}
									onClick={() => handleSwitchTab(tab.taskId)}
									onAuxClick={(e) => {
										if (e.button === 1) {
											e.preventDefault()
											handleCloseTab(tab.taskId)
										}
									}}
									className="flex items-center gap-1.5 min-w-0 flex-1 pl-2 pr-5 py-1 text-[11.5px] leading-tight text-left cursor-pointer focus:outline-none">
									<StatusIndicator status={tab.status} />
									<span className="truncate font-medium">{displayTitle}</span>
									{tab.hasUnread && !tab.isActive && (
										<span
											data-testid={`session-tab-unread-${tab.taskId}`}
											aria-label={t("chat:sessionTabs.unread")}
											className="size-1.5 shrink-0 rounded-full bg-vscode-focusBorder"
										/>
									)}
								</button>
								<button
									type="button"
									aria-label={t("chat:sessionTabs.closeTab", { title: displayTitle })}
									data-testid={`session-tab-close-${tab.taskId}`}
									onClick={(e) => {
										e.stopPropagation()
										handleCloseTab(tab.taskId)
									}}
									className={cn(
										"absolute right-1 top-1/2 -translate-y-1/2 p-0.5 rounded-sm text-vscode-descriptionForeground hover:text-vscode-foreground hover:bg-vscode-toolbar-hoverBackground transition-opacity cursor-pointer",
										tab.isActive
											? "opacity-75 hover:opacity-100"
											: "opacity-0 group-hover:opacity-100 focus:opacity-100",
									)}>
									<X className="size-3" />
								</button>
							</div>
						</StandardTooltip>
					)
				})}
			</div>

			<StandardTooltip content={t("chat:sessionTabs.newTabTooltip")}>
				<button
					type="button"
					aria-label={t("chat:sessionTabs.newTabTooltip")}
					data-testid="session-tab-new"
					onClick={handleNewTab}
					className="flex items-center justify-center size-6 shrink-0 rounded-md text-vscode-descriptionForeground hover:text-vscode-foreground hover:bg-vscode-toolbar-hoverBackground transition-colors cursor-pointer">
					<Plus className="size-3.5" />
				</button>
			</StandardTooltip>
		</div>
	)
})

ChatSessionTabs.displayName = "ChatSessionTabs"
