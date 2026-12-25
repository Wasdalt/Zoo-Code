import { memo, useContext, useLayoutEffect, useRef, useState } from "react"
import { AlertCircle, CheckCircle2, ChevronsRight, Circle, Clock, List, X } from "lucide-react"
import type { SessionTabInfo, SessionTabStatus } from "@roo-code/types"

import { cn } from "@src/lib/utils"
import { useAppTranslation } from "@src/i18n/TranslationContext"
import { ExtensionStateContext } from "@src/context/ExtensionStateContext"
import { vscode } from "@src/utils/vscode"
import { Popover, PopoverContent, PopoverTrigger } from "@src/components/ui/popover"

import { enabledChatControlClassName } from "./chatControlStyles"
import { StatusSpinner } from "./StatusSpinner"

const SESSION_TAB_GAP = 6
const SESSION_TAB_MIN_WIDTH = 56
const OVERFLOW_TRIGGER_WIDTH = 36
const HISTORY_TRIGGER_WIDTH = 30
const ROOT_PADDING_X = 20
const ROOT_GAP = 6
// Hard cap on visible tabs: beyond this the rest live in the overflow menu,
// even when the strip is wide enough to fit more.
const MAX_VISIBLE_TABS = 5

export interface ChatSessionTabsProps {
	tabs: SessionTabInfo[]
	className?: string
}

const StatusIndicator = ({ status }: { status: SessionTabStatus }) => {
	switch (status) {
		case "running":
			return <StatusSpinner data-testid="session-tab-status-running" className="size-3 text-vscode-charts-blue" />
		case "error":
			return (
				<AlertCircle
					data-testid="session-tab-status-error"
					className="size-3 shrink-0 text-vscode-errorForeground"
				/>
			)
		case "waiting":
			return (
				<Clock data-testid="session-tab-status-waiting" className="size-3 shrink-0 text-vscode-charts-orange" />
			)
		case "completed":
			return (
				<CheckCircle2
					data-testid="session-tab-status-completed"
					className="size-3 shrink-0 text-vscode-charts-green"
				/>
			)
		default:
			return (
				<Circle
					data-testid="session-tab-status-idle"
					className="size-2.5 shrink-0 text-vscode-descriptionForeground/55"
				/>
			)
	}
}

export const ChatSessionTabs = memo(({ tabs, className }: ChatSessionTabsProps) => {
	const { t } = useAppTranslation()
	const ext = useContext(ExtensionStateContext)
	const rootRef = useRef<HTMLDivElement | null>(null)
	const [rootWidth, setRootWidth] = useState(0)
	const [overflowOpen, setOverflowOpen] = useState(false)

	const sessionTabs = (tabs ?? []).filter((tab) => tab.status !== "draft")

	useLayoutEffect(() => {
		const el = rootRef.current
		if (!el || typeof ResizeObserver === "undefined") {
			return
		}
		const observer = new ResizeObserver((entries) => {
			const width = entries[0]?.contentRect.width ?? 0
			setRootWidth((prev) => (Math.abs(prev - width) > 0.5 ? width : prev))
		})
		observer.observe(el)
		return () => observer.disconnect()
	}, [])

	// Width available for the tabs row itself: root minus its padding, the
	// history button and the root gaps. The overflow trigger is only taken
	// into account when it is actually shown (below), so it must not be
	// subtracted twice — rootWidth does not shrink when the trigger appears.
	const tabsAreaWidth = Math.max(0, rootWidth - ROOT_PADDING_X - HISTORY_TRIGGER_WIDTH - ROOT_GAP)
	const totalMinWidth =
		sessionTabs.length * SESSION_TAB_MIN_WIDTH + Math.max(0, sessionTabs.length - 1) * SESSION_TAB_GAP

	const needsOverflow =
		sessionTabs.length > MAX_VISIBLE_TABS ||
		(rootWidth > 0 && totalMinWidth > tabsAreaWidth && sessionTabs.length > 1)

	let visibleTabs = sessionTabs
	let overflowTabs: SessionTabInfo[] = []

	if (needsOverflow) {
		const availableWidth = Math.max(SESSION_TAB_MIN_WIDTH, tabsAreaWidth - OVERFLOW_TRIGGER_WIDTH - ROOT_GAP)
		const widthFitCount =
			rootWidth > 0 && totalMinWidth > tabsAreaWidth && sessionTabs.length > 1
				? Math.max(
						1,
						Math.min(
							sessionTabs.length - 1,
							Math.floor((availableWidth + SESSION_TAB_GAP) / (SESSION_TAB_MIN_WIDTH + SESSION_TAB_GAP)),
						),
					)
				: MAX_VISIBLE_TABS
		const fitCount = Math.max(1, Math.min(MAX_VISIBLE_TABS, sessionTabs.length - 1, widthFitCount))
		const visibleIds = new Set(sessionTabs.slice(0, fitCount).map((tab) => tab.taskId))
		const activeIndex = sessionTabs.findIndex((tab) => tab.isActive)
		if (activeIndex >= fitCount) {
			visibleIds.delete(sessionTabs[fitCount - 1].taskId)
			visibleIds.add(sessionTabs[activeIndex].taskId)
		}
		visibleTabs = sessionTabs.filter((tab) => visibleIds.has(tab.taskId))
		overflowTabs = sessionTabs.filter((tab) => !visibleIds.has(tab.taskId))
	}

	const handleSwitchTab = (taskId: string) => {
		ext?.switchSessionOptimistically?.(taskId)
		vscode.postMessage({ type: "switchSessionTab", taskId })
	}

	const handleCloseTab = (taskId: string) => {
		ext?.closeSessionTabOptimistically?.(taskId)
		vscode.postMessage({ type: "closeSessionTab", taskId })
	}

	const handleSelectOverflowTab = (taskId: string) => {
		setOverflowOpen(false)
		handleSwitchTab(taskId)
	}

	const handleOpenHistory = () => {
		window.postMessage({ type: "action", action: "historyButtonClicked" }, "*")
	}

	return (
		<div
			ref={rootRef}
			role="tablist"
			aria-label={t("chat:sessionTabs.ariaLabel")}
			data-testid="chat-session-tabs"
			className={cn("flex w-full items-center gap-1.5 px-2.5 pt-2 pb-1 shrink-0 select-none", className)}>
			<div
				data-testid="chat-session-tabs-list"
				className="relative flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
				{visibleTabs.map((tab) => {
					const displayTitle = tab.title?.trim() || t("chat:sessionTabs.untitled")

					return (
						<div
							key={tab.taskId}
							role="presentation"
							className={cn(
								"group relative flex min-w-0 flex-1 items-center h-[30px] rounded-lg border transition-colors",
								tab.isActive
									? "bg-[color-mix(in_srgb,var(--vscode-focusBorder)_22%,var(--vscode-input-background))] text-vscode-foreground border-vscode-focusBorder/80 shadow-[0_4px_14px_rgba(0,0,0,0.35),0_1px_4px_rgba(0,0,0,0.25)]"
									: "bg-vscode-foreground/[0.04] text-vscode-descriptionForeground border-vscode-panel-border/40 hover:bg-vscode-foreground/[0.08] hover:text-vscode-foreground hover:border-vscode-panel-border/70",
							)}>
							<button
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
								title={displayTitle}
								className="flex items-center gap-1.5 min-w-0 flex-1 h-full pl-2.5 pr-6 text-[12px] leading-[1.35] text-left cursor-pointer focus:outline-none">
								<StatusIndicator status={tab.status} />
								<span className={cn("truncate py-0.5 leading-[1.35]", tab.isActive && "font-medium")}>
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
					)
				})}
			</div>

			{overflowTabs.length > 0 && (
				<Popover open={overflowOpen} onOpenChange={setOverflowOpen}>
					<PopoverTrigger asChild>
						<button
							type="button"
							aria-label={t("chat:sessionTabs.moreTabs")}
							data-testid="session-tab-overflow"
							className={cn(
								"flex items-center justify-center size-[30px] shrink-0 rounded-lg border border-vscode-panel-border/40 bg-vscode-foreground/[0.04] text-vscode-descriptionForeground hover:text-vscode-foreground transition-colors cursor-pointer",
								enabledChatControlClassName,
							)}>
							<ChevronsRight className="size-3.5" />
						</button>
					</PopoverTrigger>
					<PopoverContent
						align="end"
						sideOffset={6}
						data-testid="session-tab-overflow-menu"
						className="w-64 p-1.5">
						<div className="max-h-[320px] overflow-y-auto">
							{overflowTabs.map((tab) => {
								const displayTitle = tab.title?.trim() || t("chat:sessionTabs.untitled")
								return (
									<div
										key={tab.taskId}
										className="flex items-center gap-1 rounded-lg hover:bg-vscode-toolbar-hoverBackground">
										<button
											type="button"
											data-testid={`session-tab-overflow-${tab.taskId}`}
											onClick={() => handleSelectOverflowTab(tab.taskId)}
											className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-left text-[12px] leading-[1.35] text-vscode-foreground cursor-pointer">
											<StatusIndicator status={tab.status} />
											<span className="truncate">{displayTitle}</span>
											{tab.hasUnread && (
												<span
													data-testid={`session-tab-overflow-unread-${tab.taskId}`}
													aria-label={t("chat:sessionTabs.unread")}
													className="size-1.5 shrink-0 rounded-full bg-vscode-focusBorder"
												/>
											)}
										</button>
										<button
											type="button"
											aria-label={t("chat:sessionTabs.closeTab", { title: displayTitle })}
											data-testid={`session-tab-overflow-close-${tab.taskId}`}
											onClick={() => handleCloseTab(tab.taskId)}
											className="mr-1 shrink-0 rounded-md p-1 text-vscode-descriptionForeground hover:text-vscode-foreground hover:bg-vscode-toolbar-hoverBackground cursor-pointer">
											<X className="size-3" />
										</button>
									</div>
								)
							})}
						</div>
					</PopoverContent>
				</Popover>
			)}

			<button
				type="button"
				aria-label={t("chat:sessionTabs.historyTooltip")}
				data-testid="session-tab-history"
				onClick={handleOpenHistory}
				className={cn(
					"flex items-center justify-center size-[30px] shrink-0 rounded-lg border border-vscode-panel-border/40 bg-vscode-foreground/[0.04] text-vscode-descriptionForeground hover:text-vscode-foreground transition-colors cursor-pointer",
					enabledChatControlClassName,
				)}>
				<List className="size-3.5" />
			</button>
		</div>
	)
})

ChatSessionTabs.displayName = "ChatSessionTabs"
