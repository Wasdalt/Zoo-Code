import { memo, useContext, useState } from "react"
import { Folder } from "lucide-react"
import { getTaskDisplayTitle, isRecentlyUsedTask, type DisplayHistoryItem } from "./types"

import { vscode } from "@/utils/vscode"
import { cn } from "@/lib/utils"
import { ExtensionStateContext } from "@/context/ExtensionStateContext"
import { Checkbox } from "@/components/ui/checkbox"

import TaskItemFooter from "./TaskItemFooter"
import { TaskTitleEditor } from "./TaskTitleEditor"

interface TaskItemProps {
	item: DisplayHistoryItem
	variant: "compact" | "full"
	showWorkspace?: boolean
	hasSubtasks?: boolean
	isSelectionMode?: boolean
	isSelected?: boolean
	onToggleSelection?: (taskId: string, isSelected: boolean) => void
	onDelete?: (taskId: string) => void
	className?: string
}

function getWorkspaceFolderName(workspace?: string): string {
	if (!workspace) return ""
	const parts = workspace.split(/[/\\]+/).filter(Boolean)
	return parts[parts.length - 1] || workspace
}

const TaskItem = ({
	item,
	variant,
	showWorkspace = false,
	hasSubtasks = false,
	isSelectionMode = false,
	isSelected = false,
	onToggleSelection,
	onDelete,
	className,
}: TaskItemProps) => {
	const [isRenaming, setIsRenaming] = useState(false)
	const ext = useContext(ExtensionStateContext)

	const handleClick = () => {
		if (isRenaming) {
			return
		}

		if (isSelectionMode && onToggleSelection) {
			onToggleSelection(item.id, !isSelected)
		} else {
			ext?.switchSessionOptimistically?.(item.id, item)
			vscode.postMessage({ type: "showTaskWithId", text: item.id })
		}
	}

	const isCompact = variant === "compact"
	const displayTitle = getTaskDisplayTitle(item)
	const workspaceFolder = getWorkspaceFolderName(item.workspace)
	const isCurrentTask = Boolean(ext?.currentTaskItem?.id && ext.currentTaskItem.id === item.id)
	const isRecentTask = !isCurrentTask && isRecentlyUsedTask(item.ts)

	return (
		<div
			key={item.id}
			data-testid={`task-item-${item.id}`}
			data-active={isCurrentTask ? "true" : undefined}
			data-recent={isRecentTask ? "true" : undefined}
			className={cn(
				"cursor-pointer group relative overflow-hidden transition-colors",
				"hover:text-vscode-foreground hover:bg-vscode-list-hoverBackground/80",
				isCurrentTask
					? "bg-vscode-list-activeSelectionBackground/45 text-vscode-foreground border-l-2 border-vscode-focusBorder"
					: isRecentTask
						? "bg-vscode-foreground/[0.03] text-vscode-foreground"
						: "text-vscode-foreground/75",
				hasSubtasks ? "rounded-t-lg" : "rounded-lg",
				className,
			)}
			onClick={handleClick}>
			<div className={cn("flex gap-2.5 px-2.5 py-1.5", !isCompact && isSelectionMode && "pl-2.5")}>
				{/* Selection checkbox - only in full variant */}
				{!isCompact && isSelectionMode && (
					<div
						className="task-checkbox mt-0.5"
						onClick={(e) => {
							e.stopPropagation()
						}}>
						<Checkbox
							checked={isSelected}
							onCheckedChange={(checked: boolean) => onToggleSelection?.(item.id, checked === true)}
							variant="description"
						/>
					</div>
				)}

				<div className="flex-1 min-w-0">
					<div className="flex items-center gap-1.5 min-w-0">
						{(isCurrentTask || isRecentTask) && !isRenaming && (
							<span
								aria-hidden="true"
								className={cn(
									"size-1.5 rounded-full shrink-0",
									isCurrentTask ? "bg-vscode-focusBorder" : "bg-vscode-textLink-foreground/80",
								)}
							/>
						)}
						{isRenaming ? (
							<TaskTitleEditor
								item={item}
								onDone={() => setIsRenaming(false)}
								singleLine
								className="text-[13px]"
							/>
						) : item.highlight ? (
							<div
								className={cn(
									"flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[13px] leading-snug",
									isCurrentTask || isRecentTask ? "font-medium" : "font-normal",
								)}
								data-testid="task-content"
								dangerouslySetInnerHTML={{ __html: item.highlight }}
							/>
						) : (
							<div
								title={displayTitle}
								className={cn(
									"flex-1 min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[13px] leading-snug",
									isCurrentTask || isRecentTask ? "font-medium" : "font-normal",
								)}
								data-testid="task-content">
								<span className="block truncate">{displayTitle}</span>
							</div>
						)}

						{showWorkspace && item.workspace && !isRenaming && (
							<span
								title={item.workspace}
								className="hidden min-[360px]:inline-flex items-center gap-1 shrink-0 text-[11px] text-vscode-descriptionForeground/70">
								<Folder className="size-3 shrink-0 opacity-70" />
								<span className="max-w-[96px] truncate">{workspaceFolder}</span>
								<span className="sr-only">{item.workspace}</span>
							</span>
						)}
					</div>

					<TaskItemFooter
						item={item}
						variant={variant}
						isSelectionMode={isSelectionMode}
						isSubtask={item.isSubtask}
						isFork={item.isFork}
						onDelete={onDelete}
						onRename={isRenaming ? undefined : () => setIsRenaming(true)}
					/>
				</div>
			</div>
		</div>
	)
}

export default memo(TaskItem)
