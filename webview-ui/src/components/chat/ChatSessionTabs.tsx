import { memo, useEffect, useRef } from "react"
import { Check, Circle, List, Loader2, Plus, X } from "lucide-react"
import type { SessionTabInfo, SessionTabStatus } from "@roo-code/types"

import { cn } from "@src/lib/utils"
import { StandardTooltip } from "@src/components/ui"
import { useAppTranslation } from "@src/i18n/TranslationContext"
import { vscode } from "@src/utils/vscode"

import { enabledChatControlClassName } from "./chatControlStyles"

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

	const sessionTabs = (tabs ?? []).filter((tab) => tab.status !== "draft")
	const activeTaskTab = sessionTabs.find((tab) => tab.isActive)
	const isNewSessionActive = !activeTaskTab

	useEffect(() => {
		const el = activeTabRef.current
		if (el && typeof el.scrollIntoView === "function") {
			el.scrollIntoView({ block: "nearest", inline: "nearest" })
		}
	}, [activeTaskTab?.taskId, isNewSessionActive, sessionTabs.length])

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

	const handleOpenHistory = () => {
		window.postMessage({ type: "action", action: "historyButtonClicked" }, "*")
	}

	return (
		<div
			role="tablist"
			aria-label={t("chat:sessionTabs.ariaLabel")}
			data-testid="chat-session-tabs"
			className={cn("flex items-center gap-1.5 px-2.5 pt-2 pb-1 shrink-0 select-none", className)}>
			<div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
				<StandardTooltip content={t("chat:sessionTabs.newTabTooltip")}>
					<button
						ref={isNewSessionActive ? activeTabRef : undefined}
						type="button"
						role="tab"
						aria-selected={isNewSessionActive}
						data-testid="session-tab-new"
						onClick={handleNewTab}
						className={cn(
							"inline-flex items-center gap-1.5 h-7 px-2.5 shrink-0 rounded-lg border text-[12px] leading-none transition-colors cursor-pointer focus:outline-none",
							isNewSessionActive
								? "bg-vscode-input-background text-vscode-foreground font-medium border-vscode-focusBorder/70 shadow-sm"
								: "bg-vscode-foreground/[0.04] text-vscode-descriptionForeground border-vscode-panel-border/40 hover:bg-vscode-foreground/[0.08] hover:text-vscode-foreground hover:border-vscode-panel-border/70",
						)}>
						<Plus className="size-3.5 shrink-0 opacity-80" />
						<span className="truncate">{t("chat:sessionTabs.newTabTitle")}</span>
					</button>
				</StandardTooltip>

				{sessionTabs.map((tab) => {
					const displayTitle = tab.title?.trim() || t("chat:sessionTabs.untitled")
					const statusText = t(getStatusLabelKey(tab.status))
					const tooltipText = `${displayTitle} · ${statusText}`

					return (
						<StandardTooltip key={tab.taskId} content={tooltipText}>
							<div
								role="presentation"
								className={cn(
									"group relative flex items-center max-w-[190px] min-w-[84px] h-7 shrink-0 rounded-lg border transition-colors",
									tab.isActive
										? "bg-vscode-input-background text-vscode-foreground border-vscode-focusBorder/70 shadow-sm"
										: "bg-vscode-foreground/[0.04] text-vscode-descriptionForeground border-vscode-panel-border/40 hover:bg-vscode-foreground/[0.08] hover:text-vscode-foreground hover:border-vscode-panel-border/70",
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
									className="flex items-center gap-1.5 min-w-0 flex-1 h-full pl-2.5 pr-6 text-[12px] leading-none text-left cursor-pointer focus:outline-none">
									{tab.status !== "idle" && <StatusIndicator status={tab.status} />}
									<span className={cn("truncate", tab.isActive && "font-medium")}>
										{displayTitle}
									</span>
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
										"absolute right-1 top-1/2 -translate-y-1/2 p-0.5 rounded-md text-vscode-descriptionForeground hover:text-vscode-foreground hover:bg-vscode-toolbar-hoverBackground transition-opacity cursor-pointer",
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

			<StandardTooltip content={t("chat:sessionTabs.historyTooltip")}>
				<button
					type="button"
					aria-label={t("chat:sessionTabs.historyTooltip")}
					data-testid="session-tab-history"
					onClick={handleOpenHistory}
					className={cn(
						"flex items-center justify-center size-7 shrink-0 rounded-lg border border-vscode-panel-border/40 bg-vscode-foreground/[0.04] text-vscode-descriptionForeground hover:text-vscode-foreground transition-colors cursor-pointer",
						enabledChatControlClassName,
					)}>
					<List className="size-3.5" />
				</button>
			</StandardTooltip>
		</div>
	)
})

ChatSessionTabs.displayName = "ChatSessionTabs"
