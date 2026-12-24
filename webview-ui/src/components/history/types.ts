import type { HistoryItem } from "@roo-code/types"

/**
 * Extended HistoryItem with display-related fields for search highlighting and subtask indication
 */
export interface DisplayHistoryItem extends HistoryItem {
	/** HTML string with search match highlighting */
	highlight?: string
	/** Whether this task is a subtask (has a parent in the current task list) */
	isSubtask?: boolean
	/** Whether this task is a fork of another task in the current task list */
	isFork?: boolean
}

/**
 * The text shown for a task in history: the user-assigned title, then the generated title, then the original prompt.
 */
export function getTaskDisplayTitle(item: Pick<HistoryItem, "task" | "title" | "autoTitle">): string {
	return item.title || item.autoTitle || item.task
}

export const RECENT_TASK_WINDOW_MS = 24 * 60 * 60 * 1000

export function isRecentlyUsedTask(ts: number | undefined, now = Date.now()): boolean {
	if (!ts || !Number.isFinite(ts)) {
		return false
	}
	return now - ts >= 0 && now - ts < RECENT_TASK_WINDOW_MS
}

/**
 * A node in the subtask or fork tree, representing a task and its recursively nested children.
 */
export interface SubtaskTreeNode {
	/** The task at this tree node */
	item: DisplayHistoryItem
	/** Recursively nested child subtasks or child forks */
	children: SubtaskTreeNode[]
	/** Whether this node's children are expanded in the UI */
	isExpanded: boolean
	/** Optional delegated subtasks nested under a fork node */
	subtasks?: SubtaskTreeNode[]
	/** Whether delegated subtasks nested under a fork node are expanded */
	isSubtasksExpanded?: boolean
}

/**
 * Recursively counts all nodes in a tree of SubtaskTreeNodes.
 */
export function countAllSubtasks(nodes: SubtaskTreeNode[]): number {
	let count = 0
	for (const node of nodes) {
		count += 1 + countAllSubtasks(node.children)
	}
	return count
}

/**
 * Returns the latest timestamp across a tree of SubtaskTreeNodes.
 */
export function getMaxTreeTs(nodes: SubtaskTreeNode[]): number {
	let maxTs = 0
	for (const node of nodes) {
		maxTs = Math.max(maxTs, node.item.ts || 0, getMaxTreeTs(node.children))
	}
	return maxTs
}

/**
 * A group of tasks consisting of a parent task, its nested subtask tree, and its nested fork tree.
 */
export interface TaskGroup {
	/** The parent task */
	parent: DisplayHistoryItem
	/** Tree of subtasks (supports arbitrary nesting depth) */
	subtasks: SubtaskTreeNode[]
	/** Whether the subtask list is expanded */
	isExpanded: boolean
	/** Tree of forks (supports arbitrary nesting depth) */
	forks?: SubtaskTreeNode[]
	/** Whether the fork tree is expanded */
	isForksExpanded?: boolean
}

/**
 * Returns the latest activity timestamp across a task group and its descendant forks.
 */
export function getGroupActivityTs(group: TaskGroup): number {
	return Math.max(group.parent.ts || 0, getMaxTreeTs(group.forks || []))
}

/**
 * Result from the useGroupedTasks hook
 */
export interface GroupedTasksResult {
	/** Groups of tasks (parent + subtasks/forks) - used in normal view */
	groups: TaskGroup[]
	/** Flat list of tasks with isSubtask/isFork flags - used in search mode */
	flatTasks: DisplayHistoryItem[] | null
	/** Function to toggle expand/collapse state of a subtask group */
	toggleExpand: (taskId: string) => void
	/** Function to toggle expand/collapse state of a fork tree */
	toggleForkExpand: (taskId: string) => void
	/** Whether search mode is active */
	isSearchMode: boolean
}
