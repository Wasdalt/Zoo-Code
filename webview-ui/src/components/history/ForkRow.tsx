import { memo, useContext } from "react"
import { GitFork } from "lucide-react"
import { vscode } from "@/utils/vscode"
import { cn } from "@/lib/utils"
import { formatDateTime, formatTimeAgo } from "@/utils/format"
import { ExtensionStateContext } from "@/context/ExtensionStateContext"
import { useAppTranslation } from "@/i18n/TranslationContext"
import type { SubtaskTreeNode } from "./types"
import { countAllSubtasks, getTaskDisplayTitle, isRecentlyUsedTask } from "./types"
import { StandardTooltip } from "../ui"
import SubtaskCollapsibleRow from "./SubtaskCollapsibleRow"
import SubtaskRow from "./SubtaskRow"
import { ForkButton } from "./ForkButton"
import { DeleteButton } from "./DeleteButton"

interface ForkRowProps {
	/** The fork tree node to display */
	node: SubtaskTreeNode
	/** Nesting depth (1 = direct fork of parent group) */
	depth: number
	/** Whether selection mode is active */
	isSelectionMode?: boolean
	/** Callback when expand/collapse is toggled for nested forks */
	onToggleExpand: (taskId: string) => void
	/** Callback when expand/collapse is toggled for delegated subtasks under this fork */
	onToggleSubtaskExpand?: (taskId: string) => void
	/** Callback when delete is requested */
	onDelete?: (taskId: string) => void
	/** Optional className for styling */
	className?: string
}

/**
 * Displays a forked conversation node with recursive branch nesting,
 * active/recent indicators, quick hover actions (fork / delete), and vertical tree guides.
 */
const ForkRow = ({
	node,
	depth,
	isSelectionMode = false,
	onToggleExpand,
	onToggleSubtaskExpand,
	onDelete,
	className,
}: ForkRowProps) => {
	const { item, children, isExpanded, subtasks = [], isSubtasksExpanded = false } = node
	const hasChildren = children.length > 0
	const hasSubtasks = subtasks.length > 0
	const ext = useContext(ExtensionStateContext)
	const { t, language } = useAppTranslation()
	const timeFormat = ext?.timeFormat
	const dateFormat = ext?.dateFormat
	const isCurrentFork = Boolean(ext?.currentTaskItem?.id && ext.currentTaskItem.id === item.id)
	const isRecentFork = !isCurrentFork && isRecentlyUsedTask(item.ts)
	const displayTitle = getTaskDisplayTitle(item)
	const updatedLabel = formatDateTime(item.ts, language, timeFormat, dateFormat)

	const handleClick = () => {
		vscode.postMessage({ type: "showTaskWithId", text: item.id })
	}

	const tooltipContent = (
		<div className="flex flex-col gap-1 max-w-[260px]">
			<div className="font-medium text-xs text-vscode-foreground break-words">{displayTitle}</div>
			{displayTitle !== item.task && (
				<div className="text-[11px] text-vscode-descriptionForeground line-clamp-2 break-words">
					{item.task}
				</div>
			)}
			<div className="text-[11px] text-vscode-descriptionForeground/75">
				{updatedLabel}
				{item.totalCost ? ` · $${item.totalCost.toFixed(2)}` : ""}
			</div>
		</div>
	)

	const canIndentTree = depth < 6

	return (
		<div data-testid={`fork-row-${item.id}`} className={className}>
			<div
				className={cn(
					"group flex items-center justify-between gap-1.5 px-2 py-1 rounded-md transition-colors",
					"hover:text-vscode-foreground hover:bg-vscode-list-hoverBackground/65",
					isCurrentFork
						? "bg-vscode-list-activeSelectionBackground/45 text-vscode-foreground font-medium border-l-2 border-vscode-focusBorder"
						: isRecentFork
							? "text-vscode-foreground/90"
							: "text-vscode-foreground/70",
				)}>
				<div
					className="flex items-center gap-1.5 min-w-0 flex-1 cursor-pointer"
					onClick={handleClick}
					role="button"
					tabIndex={0}
					onKeyDown={(e) => {
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault()
							handleClick()
						}
					}}>
					{(isCurrentFork || isRecentFork) && (
						<span
							aria-hidden="true"
							className={cn(
								"size-1.5 rounded-full shrink-0",
								isCurrentFork ? "bg-vscode-focusBorder" : "bg-vscode-textLink-foreground/80",
							)}
						/>
					)}
					<GitFork className="size-3 shrink-0 opacity-70" />
					<StandardTooltip content={tooltipContent} delay={500}>
						<span className="text-[13px] leading-snug truncate">{displayTitle}</span>
					</StandardTooltip>
				</div>

				<div className="flex items-center shrink-0">
					<span
						className={cn(
							"text-[11px] text-vscode-descriptionForeground/65 tabular-nums whitespace-nowrap",
							!isSelectionMode && "group-hover:hidden",
						)}>
						{formatTimeAgo(item.ts, t)}
					</span>
					{!isSelectionMode && (
						<div className="hidden group-hover:flex items-center gap-0 -my-1 -mr-1 text-vscode-descriptionForeground/70">
							<ForkButton itemId={item.id} />
							{onDelete && <DeleteButton itemId={item.id} onDelete={onDelete} />}
						</div>
					)}
				</div>
			</div>

			{/* Delegated subtasks spawned inside this fork (if any) */}
			{hasSubtasks && onToggleSubtaskExpand && (
				<div className="pl-2">
					<SubtaskCollapsibleRow
						kind="subtask"
						count={countAllSubtasks(subtasks)}
						isExpanded={isSubtasksExpanded}
						onToggle={() => onToggleSubtaskExpand(item.id)}
						className="mt-0 py-1 px-2"
					/>
					<div
						className={cn(
							"overflow-clip transition-all duration-300",
							isSubtasksExpanded ? "max-h-[4000px]" : "max-h-0",
						)}>
						{subtasks.map((subNode) => (
							<SubtaskRow
								key={subNode.item.id}
								node={subNode}
								depth={1}
								onToggleExpand={onToggleSubtaskExpand}
							/>
						))}
					</div>
				</div>
			)}

			{/* Nested child forks */}
			{hasChildren && (
				<div className="pl-2">
					<SubtaskCollapsibleRow
						kind="fork"
						count={countAllSubtasks(children)}
						isExpanded={isExpanded}
						onToggle={() => onToggleExpand(item.id)}
						className="mt-0 py-1 px-2"
					/>
					<div
						data-testid={`fork-children-${item.id}`}
						className={cn(
							"overflow-clip transition-all duration-300",
							isExpanded ? "max-h-[4000px]" : "max-h-0",
						)}>
						<div className={cn(canIndentTree && "ml-2 pl-2 border-l border-vscode-panel-border/60")}>
							{children.map((child) => (
								<ForkRow
									key={child.item.id}
									node={child}
									depth={depth + 1}
									isSelectionMode={isSelectionMode}
									onToggleExpand={onToggleExpand}
									onToggleSubtaskExpand={onToggleSubtaskExpand}
									onDelete={onDelete}
								/>
							))}
						</div>
					</div>
				</div>
			)}
		</div>
	)
}

export default memo(ForkRow)
