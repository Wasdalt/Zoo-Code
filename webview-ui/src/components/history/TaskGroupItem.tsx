import { memo } from "react"
import { cn } from "@/lib/utils"
import type { TaskGroup } from "./types"
import { countAllSubtasks } from "./types"
import TaskItem from "./TaskItem"
import SubtaskCollapsibleRow from "./SubtaskCollapsibleRow"
import SubtaskRow from "./SubtaskRow"
import ForkRow from "./ForkRow"

interface TaskGroupItemProps {
	/** The task group to render */
	group: TaskGroup
	/** Display variant - compact (preview) or full (history view) */
	variant: "compact" | "full"
	/** Whether to show workspace info */
	showWorkspace?: boolean
	/** Whether selection mode is active */
	isSelectionMode?: boolean
	/** Whether this group's parent is selected */
	isSelected?: boolean
	/** Callback when selection state changes */
	onToggleSelection?: (taskId: string, isSelected: boolean) => void
	/** Callback when delete is requested */
	onDelete?: (taskId: string) => void
	/** Callback when the parent group subtask expand/collapse is toggled */
	onToggleExpand: () => void
	/** Callback when a nested subtask node expand/collapse is toggled */
	onToggleSubtaskExpand: (taskId: string) => void
	/** Callback when the parent group fork tree expand/collapse is toggled */
	onToggleForkExpand?: () => void
	/** Callback when a nested fork node expand/collapse is toggled */
	onToggleForkNodeExpand?: (taskId: string) => void
	/** Optional className for styling */
	className?: string
}

/**
 * Renders a task group consisting of a parent task and its collapsible subtask and fork trees.
 * When expanded, shows recursively nested subtask and fork rows.
 */
const TaskGroupItem = ({
	group,
	variant,
	showWorkspace = false,
	isSelectionMode = false,
	isSelected = false,
	onToggleSelection,
	onDelete,
	onToggleExpand,
	onToggleSubtaskExpand,
	onToggleForkExpand,
	onToggleForkNodeExpand,
	className,
}: TaskGroupItemProps) => {
	const { parent, subtasks, isExpanded, forks = [], isForksExpanded = false } = group
	const hasSubtasks = subtasks.length > 0
	const hasForks = forks.length > 0
	const totalSubtaskCount = hasSubtasks ? countAllSubtasks(subtasks) : 0
	const totalForkCount = hasForks ? countAllSubtasks(forks) : 0

	const handleToggleForks = onToggleForkExpand ?? onToggleExpand
	const handleToggleForkNode = onToggleForkNodeExpand ?? onToggleSubtaskExpand

	return (
		<div
			data-testid={`task-group-${parent.id}`}
			className={cn("bg-transparent rounded-lg border border-transparent overflow-hidden", className)}>
			{/* Parent task */}
			<TaskItem
				item={parent}
				variant={variant}
				showWorkspace={showWorkspace}
				isSelectionMode={isSelectionMode}
				isSelected={isSelected}
				onToggleSelection={onToggleSelection}
				onDelete={onDelete}
				hasSubtasks={hasSubtasks || hasForks}
			/>

			{/* Subtask collapsible row — shows total recursive count */}
			{hasSubtasks && (
				<SubtaskCollapsibleRow count={totalSubtaskCount} isExpanded={isExpanded} onToggle={onToggleExpand} />
			)}

			{/* Expanded subtask tree */}
			{hasSubtasks && (
				<div
					data-testid="subtask-list"
					className={cn(
						"overflow-clip transition-all duration-500",
						isExpanded ? "max-h-[4000px] pb-2" : "max-h-0",
					)}>
					{subtasks.map((node) => (
						<SubtaskRow key={node.item.id} node={node} depth={1} onToggleExpand={onToggleSubtaskExpand} />
					))}
				</div>
			)}

			{/* Fork tree collapsible row — shows total recursive branch count */}
			{hasForks && (
				<SubtaskCollapsibleRow
					kind="fork"
					count={totalForkCount}
					isExpanded={isForksExpanded}
					onToggle={handleToggleForks}
				/>
			)}

			{/* Expanded fork tree */}
			{hasForks && (
				<div
					data-testid="fork-list"
					className={cn(
						"overflow-clip transition-all duration-500",
						isForksExpanded ? "max-h-[4000px] pb-1.5" : "max-h-0",
					)}>
					<div className="ml-3 pl-2 border-l border-vscode-panel-border/60">
						{forks.map((node) => (
							<ForkRow
								key={node.item.id}
								node={node}
								depth={1}
								isSelectionMode={isSelectionMode}
								onToggleExpand={handleToggleForkNode}
								onToggleSubtaskExpand={onToggleSubtaskExpand}
								onDelete={onDelete}
							/>
						))}
					</div>
				</div>
			)}
		</div>
	)
}

export default memo(TaskGroupItem)
