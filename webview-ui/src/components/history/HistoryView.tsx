import React, { memo, useState, useMemo, useContext } from "react"
import { ArrowLeft, ArrowUpDown, Clock, Folder, FolderOpen, FolderTree, Plus, Search, X } from "lucide-react"
import { DeleteTaskDialog } from "./DeleteTaskDialog"
import { BatchDeleteTaskDialog } from "./BatchDeleteTaskDialog"
import { Virtuoso } from "react-virtuoso"

import { Button, Checkbox, Select, SelectContent, SelectItem, SelectTrigger, StandardTooltip } from "@/components/ui"
import { cn } from "@/lib/utils"
import { useAppTranslation } from "@/i18n/TranslationContext"
import { vscode } from "@/utils/vscode"
import { ExtensionStateContext } from "@/context/ExtensionStateContext"
import { chatMenuSurfaceClassName } from "../chat/chatControlStyles"

import { Tab, TabContent, TabHeader } from "../common/Tab"
import { useTaskSearch } from "./useTaskSearch"
import { useGroupedTasks } from "./useGroupedTasks"
import { countAllSubtasks, getGroupActivityTs, isRecentlyUsedTask, type SubtaskTreeNode, type TaskGroup } from "./types"
import TaskItem from "./TaskItem"
import TaskGroupItem from "./TaskGroupItem"

type HistoryViewProps = {
	onDone: () => void
}

type SortOption = "newest" | "oldest" | "mostExpensive" | "mostTokens" | "mostRelevant"

type HistoryFeedRow =
	| { kind: "section"; key: string; label: string; fullPath?: string; count: number }
	| { kind: "group"; key: string; group: TaskGroup }

const HistoryVirtuosoList = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>((props, ref) => (
	<div {...props} ref={ref} data-testid="virtuoso-item-list" />
))
const HISTORY_VIRTUOSO_COMPONENTS = { List: HistoryVirtuosoList }

function getWorkspaceLabel(workspace: string | undefined, noProjectLabel: string): string {
	if (!workspace) return noProjectLabel
	const parts = workspace.split(/[/\\]+/).filter(Boolean)
	return parts[parts.length - 1] || workspace
}

const HistoryView = ({ onDone }: HistoryViewProps) => {
	const {
		tasks,
		searchQuery,
		setSearchQuery,
		sortOption,
		setSortOption,
		setLastNonRelevantSort,
		showAllWorkspaces,
		setShowAllWorkspaces,
		hasActiveWorkspace,
	} = useTaskSearch()
	const { t } = useAppTranslation()
	const ext = useContext(ExtensionStateContext)

	// Use grouped tasks hook
	const { groups, flatTasks, toggleExpand, toggleForkExpand, isSearchMode } = useGroupedTasks(
		tasks,
		searchQuery,
		ext?.currentTaskItem?.id,
	)
	const handleToggleForkExpand = toggleForkExpand ?? toggleExpand

	const [deleteTaskId, setDeleteTaskId] = useState<string | null>(null)
	const [deleteSubtaskCount, setDeleteSubtaskCount] = useState<number>(0)
	const [isSelectionMode, setIsSelectionMode] = useState(false)
	const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([])
	const [showBatchDeleteDialog, setShowBatchDeleteDialog] = useState<boolean>(false)
	const [groupByWorkspace, setGroupByWorkspace] = useState<boolean>(false)
	const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Record<string, boolean>>({})
	const selectedTaskIdSet = useMemo(() => new Set(selectedTaskIds), [selectedTaskIds])

	// Get subtask count for a task (recursive total; excludes independent forks)
	const getSubtaskCount = useMemo(() => {
		const countMap = new Map<string, number>()
		const collectForkSubtaskCounts = (nodes: SubtaskTreeNode[]) => {
			for (const node of nodes) {
				if (node.subtasks && node.subtasks.length > 0) {
					countMap.set(node.item.id, countAllSubtasks(node.subtasks))
				}
				if (node.children.length > 0) {
					collectForkSubtaskCounts(node.children)
				}
			}
		}
		for (const group of groups) {
			countMap.set(group.parent.id, countAllSubtasks(group.subtasks))
			if (group.forks && group.forks.length > 0) {
				collectForkSubtaskCounts(group.forks)
			}
		}
		return (taskId: string) => countMap.get(taskId) || 0
	}, [groups])

	// Handle delete with subtask count
	const handleDelete = (taskId: string) => {
		setDeleteTaskId(taskId)
		setDeleteSubtaskCount(getSubtaskCount(taskId))
	}

	// Toggle selection mode
	const toggleSelectionMode = () => {
		setIsSelectionMode(!isSelectionMode)
		if (isSelectionMode) {
			setSelectedTaskIds([])
		}
	}

	// Toggle selection for a single task
	const toggleTaskSelection = (taskId: string, isSelected: boolean) => {
		if (isSelected) {
			setSelectedTaskIds((prev) => [...prev, taskId])
		} else {
			setSelectedTaskIds((prev) => prev.filter((id) => id !== taskId))
		}
	}

	// Toggle select all tasks
	const toggleSelectAll = (selectAll: boolean) => {
		if (selectAll) {
			setSelectedTaskIds(tasks.map((task) => task.id))
		} else {
			setSelectedTaskIds([])
		}
	}

	// Handle batch delete button click
	const handleBatchDelete = () => {
		if (selectedTaskIds.length > 0) {
			setShowBatchDeleteDialog(true)
		}
	}

	const groupedRows = useMemo<HistoryFeedRow[]>(() => {
		if (!groupByWorkspace || !showAllWorkspaces) {
			if (sortOption !== "newest") {
				return groups.map((group) => ({ kind: "group", key: group.parent.id, group }))
			}
			const now = Date.now()
			const recentGroups = groups.filter((group) => isRecentlyUsedTask(getGroupActivityTs(group), now))
			const earlierGroups = groups.filter((group) => !isRecentlyUsedTask(getGroupActivityTs(group), now))
			if (recentGroups.length === 0 || earlierGroups.length === 0) {
				return groups.map((group) => ({ kind: "group", key: group.parent.id, group }))
			}
			const rows: HistoryFeedRow[] = [
				{
					kind: "section",
					key: "__recent__",
					label: t("history:recentSection", { defaultValue: "Recent" }),
					count: recentGroups.length,
				},
			]
			if (!collapsedWorkspaces["__recent__"]) {
				for (const group of recentGroups) {
					rows.push({ kind: "group", key: group.parent.id, group })
				}
			}
			rows.push({
				kind: "section",
				key: "__earlier__",
				label: t("history:earlierSection", { defaultValue: "Earlier" }),
				count: earlierGroups.length,
			})
			if (!collapsedWorkspaces["__earlier__"]) {
				for (const group of earlierGroups) {
					rows.push({ kind: "group", key: group.parent.id, group })
				}
			}
			return rows
		}
		const noProjectLabel = t("history:noWorkspace", { defaultValue: "No project" })
		const byWorkspace = new Map<string, { label: string; fullPath?: string; items: TaskGroup[] }>()
		for (const group of groups) {
			const ws = group.parent.workspace?.trim() || ""
			const key = ws || "__no_workspace__"
			const existing = byWorkspace.get(key)
			if (existing) {
				existing.items.push(group)
			} else {
				byWorkspace.set(key, {
					label: getWorkspaceLabel(ws || undefined, noProjectLabel),
					fullPath: ws || undefined,
					items: [group],
				})
			}
		}
		const rows: HistoryFeedRow[] = []
		for (const [key, bucket] of byWorkspace.entries()) {
			rows.push({
				kind: "section",
				key,
				label: bucket.label,
				fullPath: bucket.fullPath,
				count: bucket.items.length,
			})
			if (!collapsedWorkspaces[key]) {
				for (const group of bucket.items) {
					rows.push({ kind: "group", key: group.parent.id, group })
				}
			}
		}
		return rows
	}, [groupByWorkspace, showAllWorkspaces, groups, collapsedWorkspaces, sortOption, t])

	const toggleWorkspaceSection = (key: string) => {
		setCollapsedWorkspaces((prev) => ({ ...prev, [key]: !prev[key] }))
	}

	return (
		<Tab>
			<TabHeader className="flex flex-col gap-2 pb-2 border-b border-vscode-panel-border/40">
				<div className="flex items-center justify-between gap-2">
					<div className="flex items-center gap-1.5 min-w-0">
						<Button
							variant="ghost"
							className="px-1.5 -ml-2 h-7"
							onClick={onDone}
							aria-label={t("history:done")}
							data-testid="history-done-button">
							<ArrowLeft className="size-4" />
							<span className="sr-only">{t("history:done")}</span>
						</Button>
						<h3 className="text-vscode-foreground m-0 text-sm font-semibold truncate">
							{t("history:history")}
						</h3>
						{tasks.length > 0 && (
							<span className="text-[11px] text-vscode-descriptionForeground/70 tabular-nums">
								{tasks.length}
							</span>
						)}
					</div>
					<div className="flex items-center gap-1 shrink-0">
						<StandardTooltip content={t("chat:startNewTask.title", { defaultValue: "New conversation" })}>
							<button
								type="button"
								data-testid="history-new-chat-button"
								aria-label={t("chat:startNewTask.title", { defaultValue: "New conversation" })}
								onClick={() => {
									ext?.switchSessionOptimistically?.(undefined)
									vscode.postMessage({ type: "newSessionTab" })
									onDone()
								}}
								className="inline-flex items-center justify-center size-7 rounded-md bg-transparent border-0 text-vscode-descriptionForeground hover:text-vscode-foreground hover:bg-vscode-toolbar-hoverBackground transition-colors cursor-pointer">
								<Plus className="size-4" />
							</button>
						</StandardTooltip>
						<StandardTooltip
							content={
								showAllWorkspaces
									? `${t("history:workspace.prefix")} ${t("history:workspace.all")}`
									: hasActiveWorkspace
										? `${t("history:workspace.prefix")} ${t("history:workspace.current")}`
										: t("history:noWorkspace", { defaultValue: "No project" })
							}>
							<button
								type="button"
								data-testid="history-workspace-filter-button"
								aria-pressed={showAllWorkspaces}
								onClick={() => setShowAllWorkspaces(!showAllWorkspaces)}
								className={cn(
									"inline-flex items-center gap-1 h-7 px-2 rounded-md text-xs border-0 transition-colors cursor-pointer",
									showAllWorkspaces
										? "bg-vscode-toolbar-hoverBackground text-vscode-foreground"
										: "bg-transparent text-vscode-descriptionForeground hover:text-vscode-foreground hover:bg-vscode-toolbar-hoverBackground",
								)}>
								{showAllWorkspaces ? (
									<FolderOpen className="size-3.5 shrink-0" />
								) : (
									<Folder className="size-3.5 shrink-0" />
								)}
								<span>
									{showAllWorkspaces ? t("history:workspace.all") : t("history:workspace.current")}
								</span>
							</button>
						</StandardTooltip>
						{showAllWorkspaces && (
							<StandardTooltip
								content={t("history:groupByProject", { defaultValue: "Group by project" })}>
								<button
									type="button"
									data-testid="history-group-by-project-button"
									aria-pressed={groupByWorkspace}
									onClick={() => setGroupByWorkspace((prev) => !prev)}
									className={cn(
										"inline-flex items-center justify-center size-7 rounded-md border-0 transition-colors cursor-pointer",
										groupByWorkspace
											? "bg-vscode-toolbar-hoverBackground text-vscode-foreground"
											: "bg-transparent text-vscode-descriptionForeground hover:text-vscode-foreground hover:bg-vscode-toolbar-hoverBackground",
									)}>
									<FolderTree className="size-3.5" />
								</button>
							</StandardTooltip>
						)}
						<StandardTooltip
							content={
								isSelectionMode
									? `${t("history:exitSelectionMode")}`
									: `${t("history:enterSelectionMode")}`
							}>
							<button
								type="button"
								onClick={toggleSelectionMode}
								data-testid="toggle-selection-mode-button"
								aria-pressed={isSelectionMode}
								className={cn(
									"inline-flex items-center justify-center size-7 rounded-md border-0 transition-colors cursor-pointer",
									isSelectionMode
										? "bg-vscode-button-background text-vscode-button-foreground"
										: "bg-transparent text-vscode-descriptionForeground hover:text-vscode-foreground hover:bg-vscode-toolbar-hoverBackground",
								)}>
								<span
									className={`codicon ${isSelectionMode ? "codicon-check-all" : "codicon-checklist"} text-[14px]`}
								/>
							</button>
						</StandardTooltip>
					</div>
				</div>
				<div className="flex items-center gap-1.5">
					<div className="relative flex-1 min-w-0">
						<Search className="size-3.5 text-vscode-descriptionForeground/75 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
						<input
							type="text"
							className={cn(
								"w-full h-7 pl-8 pr-7 text-xs bg-vscode-input-background text-vscode-input-foreground placeholder:text-vscode-input-placeholderForeground border border-vscode-input-border/60 focus:border-vscode-focusBorder focus:outline-none",
								chatMenuSurfaceClassName,
							)}
							placeholder={t("history:searchPlaceholder")}
							value={searchQuery}
							data-testid="history-search-input"
							onChange={(e) => {
								const newValue = e.target.value
								setSearchQuery(newValue)
								if (newValue && !searchQuery && sortOption !== "mostRelevant") {
									setLastNonRelevantSort(sortOption)
									setSortOption("mostRelevant")
								}
							}}
						/>
						{searchQuery && (
							<button
								type="button"
								className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-vscode-descriptionForeground hover:text-vscode-foreground bg-transparent border-0 cursor-pointer"
								aria-label={t("common:ui.clear_search_aria_label")}
								onClick={() => setSearchQuery("")}>
								<X className="size-3.5" />
							</button>
						)}
					</div>
					<Select value={sortOption} onValueChange={(value) => setSortOption(value as SortOption)}>
						<StandardTooltip content={`${t("history:sort.prefix")} ${t(`history:sort.${sortOption}`)}`}>
							<SelectTrigger className="w-7 h-7 p-0 justify-center border-0 bg-transparent hover:bg-vscode-toolbar-hoverBackground text-vscode-descriptionForeground hover:text-vscode-foreground [&>svg:last-child]:hidden">
								<ArrowUpDown className="size-3.5" />
							</SelectTrigger>
						</StandardTooltip>
						<SelectContent>
							<SelectItem value="newest" data-testid="select-newest">
								<div className="flex items-center gap-2">
									<span className="codicon codicon-arrow-down" />
									{t("history:newest")}
								</div>
							</SelectItem>
							<SelectItem value="oldest" data-testid="select-oldest">
								<div className="flex items-center gap-2">
									<span className="codicon codicon-arrow-up" />
									{t("history:oldest")}
								</div>
							</SelectItem>
							<SelectItem value="mostExpensive" data-testid="select-most-expensive">
								<div className="flex items-center gap-2">
									<span className="codicon codicon-credit-card" />
									{t("history:mostExpensive")}
								</div>
							</SelectItem>
							<SelectItem value="mostTokens" data-testid="select-most-tokens">
								<div className="flex items-center gap-2">
									<span className="codicon codicon-symbol-numeric" />
									{t("history:mostTokens")}
								</div>
							</SelectItem>
							<SelectItem value="mostRelevant" disabled={!searchQuery} data-testid="select-most-relevant">
								<div className="flex items-center gap-2">
									<span className="codicon codicon-search" />
									{t("history:mostRelevant")}
								</div>
							</SelectItem>
						</SelectContent>
					</Select>
				</div>

				{/* Select all control in selection mode */}
				{isSelectionMode && tasks.length > 0 && (
					<div className="flex items-center py-0.5 text-xs">
						<div className="flex items-center gap-2 w-full">
							<Checkbox
								checked={tasks.length > 0 && selectedTaskIds.length === tasks.length}
								onCheckedChange={(checked) => toggleSelectAll(checked === true)}
								variant="description"
							/>
							<span className="text-vscode-foreground">
								{selectedTaskIds.length === tasks.length
									? t("history:deselectAll")
									: t("history:selectAll")}
							</span>
							<span className="ml-auto text-vscode-descriptionForeground text-xs">
								{t("history:selectedItems", {
									selected: selectedTaskIds.length,
									total: tasks.length,
								})}
							</span>
						</div>
					</div>
				)}
			</TabHeader>

			<TabContent className="px-1.5 py-1">
				{tasks.length === 0 ? (
					<div className="flex flex-col items-center justify-center py-10 px-4 text-center gap-2 text-vscode-descriptionForeground">
						<FolderOpen className="size-6 opacity-50" />
						<div className="text-xs">
							{searchQuery
								? t("history:noSearchResults", { defaultValue: "No matching conversations" })
								: t("history:noTasksInWorkspace", {
										defaultValue: "No conversations in this workspace",
									})}
						</div>
						{!showAllWorkspaces && !searchQuery && (
							<Button
								variant="secondary"
								size="sm"
								className="h-7 text-xs mt-1"
								onClick={() => setShowAllWorkspaces(true)}>
								{t("history:showAllConversations", { defaultValue: "Show all workspaces" })}
							</Button>
						)}
					</div>
				) : isSearchMode && flatTasks ? (
					// Search mode: flat list with subtask prefix
					<Virtuoso
						className="flex-1 overflow-y-scroll"
						data={flatTasks}
						data-testid="virtuoso-container"
						initialTopMostItemIndex={0}
						increaseViewportBy={300}
						computeItemKey={(_index, item) => item.id}
						components={HISTORY_VIRTUOSO_COMPONENTS}
						itemContent={(_index, item) => (
							<TaskItem
								key={item.id}
								item={item}
								variant="full"
								showWorkspace={showAllWorkspaces}
								isSelectionMode={isSelectionMode}
								isSelected={selectedTaskIdSet.has(item.id)}
								onToggleSelection={toggleTaskSelection}
								onDelete={handleDelete}
								className="mx-1 my-0.5"
							/>
						)}
					/>
				) : (
					// Grouped mode: task groups with optional workspace sections and expandable subtasks
					<Virtuoso
						className="flex-1 overflow-y-scroll"
						data={groupedRows}
						data-testid="virtuoso-container"
						initialTopMostItemIndex={0}
						increaseViewportBy={300}
						computeItemKey={(_index, row) => row.key}
						components={HISTORY_VIRTUOSO_COMPONENTS}
						itemContent={(_index, row) => {
							if (row.kind === "section") {
								const collapsed = Boolean(collapsedWorkspaces[row.key])
								const isTimeSection = row.key === "__recent__" || row.key === "__earlier__"
								return (
									<button
										key={`ws-${row.key}`}
										type="button"
										onClick={() => toggleWorkspaceSection(row.key)}
										title={row.fullPath || row.label}
										className="w-full flex items-center gap-1.5 px-2.5 pt-2.5 pb-1 text-[11px] font-medium text-vscode-descriptionForeground hover:text-vscode-foreground bg-transparent border-0 cursor-pointer text-left">
										{isTimeSection ? (
											<Clock
												className={cn(
													"size-3 shrink-0",
													row.key === "__recent__"
														? "text-vscode-textLink-foreground/85"
														: "opacity-65",
												)}
											/>
										) : (
											<Folder className="size-3 shrink-0 opacity-75" />
										)}
										<span className="truncate">{row.label}</span>
										<span className="text-[10px] opacity-60 tabular-nums ml-auto">
											{collapsed ? `+${row.count}` : row.count}
										</span>
									</button>
								)
							}
							return (
								<TaskGroupItem
									key={row.group.parent.id}
									group={row.group}
									variant="full"
									showWorkspace={showAllWorkspaces && !groupByWorkspace}
									isSelectionMode={isSelectionMode}
									isSelected={selectedTaskIdSet.has(row.group.parent.id)}
									onToggleSelection={toggleTaskSelection}
									onDelete={handleDelete}
									onToggleExpand={() => toggleExpand(row.group.parent.id)}
									onToggleSubtaskExpand={toggleExpand}
									onToggleForkExpand={() => handleToggleForkExpand(row.group.parent.id)}
									onToggleForkNodeExpand={handleToggleForkExpand}
									className="mx-1 my-0.5"
								/>
							)
						}}
					/>
				)}
			</TabContent>

			{/* Fixed action bar at bottom - only shown in selection mode with selected items */}
			{isSelectionMode && selectedTaskIds.length > 0 && (
				<div className="fixed bottom-0 left-0 right-2 bg-vscode-editor-background border-t border-vscode-panel-border p-2 flex justify-between items-center">
					<div className="text-vscode-foreground">
						{t("history:selectedItems", { selected: selectedTaskIds.length, total: tasks.length })}
					</div>
					<div className="flex gap-2">
						<Button variant="secondary" onClick={() => setSelectedTaskIds([])}>
							{t("history:clearSelection")}
						</Button>
						<Button variant="primary" onClick={handleBatchDelete}>
							{t("history:deleteSelected")}
						</Button>
					</div>
				</div>
			)}

			{/* Delete dialog */}
			{deleteTaskId && (
				<DeleteTaskDialog
					taskId={deleteTaskId}
					subtaskCount={deleteSubtaskCount}
					onOpenChange={(open) => {
						if (!open) {
							setDeleteTaskId(null)
							setDeleteSubtaskCount(0)
						}
					}}
					open
				/>
			)}

			{/* Batch delete dialog */}
			{showBatchDeleteDialog && (
				<BatchDeleteTaskDialog
					taskIds={selectedTaskIds}
					open={showBatchDeleteDialog}
					onOpenChange={(open) => {
						if (!open) {
							setShowBatchDeleteDialog(false)
							setSelectedTaskIds([])
							setIsSelectionMode(false)
						}
					}}
				/>
			)}
		</Tab>
	)
}

export default memo(HistoryView)
