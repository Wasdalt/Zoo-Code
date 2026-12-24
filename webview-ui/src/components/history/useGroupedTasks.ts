import { useState, useMemo, useCallback, useEffect, useRef } from "react"
import type { HistoryItem } from "@roo-code/types"
import {
	getGroupActivityTs,
	type DisplayHistoryItem,
	type SubtaskTreeNode,
	type TaskGroup,
	type GroupedTasksResult,
} from "./types"

/**
 * Recursively builds a tree node for the given task.
 * Pure function — exported for independent testing.
 *
 * @param task - The task to build a tree node for
 * @param childrenMap - Map of parentId → direct children
 * @param expandedIds - Set of task IDs whose children are currently expanded
 * @param visited - Guard against malformed cycles
 * @returns A SubtaskTreeNode with recursively built children sorted by ts (newest first)
 */
export function buildSubtree(
	task: HistoryItem,
	childrenMap: Map<string, HistoryItem[]>,
	expandedIds: Set<string>,
	visited = new Set<string>(),
): SubtaskTreeNode {
	const nextVisited = new Set(visited)
	nextVisited.add(task.id)

	const directChildren = (childrenMap.get(task.id) || [])
		.filter((child) => !nextVisited.has(child.id))
		.slice()
		.sort((a, b) => b.ts - a.ts)

	return {
		item: task as DisplayHistoryItem,
		children: directChildren.map((child) => buildSubtree(child, childrenMap, expandedIds, nextVisited)),
		isExpanded: expandedIds.has(task.id),
	}
}

function attachNestedSubtasks(
	node: SubtaskTreeNode,
	subtaskChildrenMap: Map<string, HistoryItem[]>,
	expandedSubtaskIds: Set<string>,
): SubtaskTreeNode {
	const directSubtasks = (subtaskChildrenMap.get(node.item.id) || []).slice().sort((a, b) => b.ts - a.ts)
	const children = node.children.map((child) => attachNestedSubtasks(child, subtaskChildrenMap, expandedSubtaskIds))

	if (directSubtasks.length === 0) {
		return children === node.children ? node : { ...node, children }
	}

	return {
		...node,
		children,
		subtasks: directSubtasks.map((child) => buildSubtree(child, subtaskChildrenMap, expandedSubtaskIds)),
		isSubtasksExpanded: expandedSubtaskIds.has(node.item.id),
	}
}

/**
 * Hook to transform a flat task list into grouped structure based on parent-child and fork relationships.
 * In search mode, returns a flat list with isSubtask / isFork flags for each item.
 *
 * @param tasks - The list of tasks to group
 * @param searchQuery - Current search query (empty string means not searching)
 * @param activeTaskId - Optional ID of the active task to auto-expand its fork ancestors on change
 * @returns GroupedTasksResult with groups, flatTasks, toggleExpand, toggleForkExpand, and isSearchMode
 */
export function useGroupedTasks(tasks: HistoryItem[], searchQuery: string, activeTaskId?: string): GroupedTasksResult {
	const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
	const [expandedForkIds, setExpandedForkIds] = useState<Set<string>>(() => new Set())
	const lastAutoExpandedTaskIdRef = useRef<string | undefined>(undefined)

	const isSearchMode = searchQuery.trim().length > 0

	// Build a map of taskId -> HistoryItem for quick lookup
	const taskMap = useMemo(() => {
		const map = new Map<string, HistoryItem>()
		for (const task of tasks) {
			map.set(task.id, task)
		}
		return map
	}, [tasks])

	// Auto-expand fork ancestors when entering or creating an active nested fork.
	useEffect(() => {
		if (!activeTaskId) {
			lastAutoExpandedTaskIdRef.current = undefined
			return
		}
		if (lastAutoExpandedTaskIdRef.current === activeTaskId) {
			return
		}
		const activeTask = taskMap.get(activeTaskId)
		if (!activeTask) {
			return
		}
		lastAutoExpandedTaskIdRef.current = activeTaskId

		const ancestorsToExpand: string[] = []
		const visited = new Set<string>([activeTask.id])
		let currParentId = activeTask.forkedFromTaskId
		while (currParentId && !visited.has(currParentId)) {
			visited.add(currParentId)
			const parentTask = taskMap.get(currParentId)
			if (!parentTask) {
				break
			}
			ancestorsToExpand.push(parentTask.id)
			currParentId = parentTask.forkedFromTaskId
		}

		if (ancestorsToExpand.length > 0) {
			setExpandedForkIds((prev) => {
				if (ancestorsToExpand.every((id) => prev.has(id))) {
					return prev
				}
				const next = new Set(prev)
				for (const id of ancestorsToExpand) {
					next.add(id)
				}
				return next
			})
		}
	}, [activeTaskId, taskMap])

	// Group tasks by parent-child (subtask) and fork relationships
	const groups = useMemo((): TaskGroup[] => {
		if (isSearchMode) {
			// In search mode, we don't group - return empty groups
			return []
		}

		const childrenMap = new Map<string, HistoryItem[]>()
		const forksMap = new Map<string, HistoryItem[]>()

		for (const task of tasks) {
			if (task.parentTaskId && taskMap.has(task.parentTaskId)) {
				const siblings = childrenMap.get(task.parentTaskId) || []
				siblings.push(task)
				childrenMap.set(task.parentTaskId, siblings)
			} else if (task.forkedFromTaskId && taskMap.has(task.forkedFromTaskId)) {
				const forkSiblings = forksMap.get(task.forkedFromTaskId) || []
				forkSiblings.push(task)
				forksMap.set(task.forkedFromTaskId, forkSiblings)
			}
		}

		// Root tasks: tasks with neither a present parentTaskId nor a present forkedFromTaskId
		const rootTasks = tasks.filter(
			(task) =>
				!(task.parentTaskId && taskMap.has(task.parentTaskId)) &&
				!(task.forkedFromTaskId && taskMap.has(task.forkedFromTaskId)),
		)

		const taskGroups: TaskGroup[] = rootTasks.map((parent) => {
			const directChildren = (childrenMap.get(parent.id) || []).slice().sort((a, b) => b.ts - a.ts)
			const directForks = (forksMap.get(parent.id) || []).slice().sort((a, b) => b.ts - a.ts)
			const forkNodes = directForks.map((forkChild) => {
				const tree = buildSubtree(forkChild, forksMap, expandedForkIds)
				return attachNestedSubtasks(tree, childrenMap, expandedIds)
			})

			return {
				parent: parent as DisplayHistoryItem,
				subtasks: directChildren.map((child) => buildSubtree(child, childrenMap, expandedIds)),
				isExpanded: expandedIds.has(parent.id),
				...(forkNodes.length > 0
					? {
							forks: forkNodes,
							isForksExpanded: expandedForkIds.has(parent.id),
						}
					: {}),
			}
		})

		// Sort groups by latest activity timestamp (newest first across parent and forks)
		taskGroups.sort((a, b) => getGroupActivityTs(b) - getGroupActivityTs(a))

		return taskGroups
	}, [tasks, taskMap, isSearchMode, expandedIds, expandedForkIds])

	// Flatten tasks for search mode with isSubtask and isFork flags
	const flatTasks = useMemo((): DisplayHistoryItem[] | null => {
		if (!isSearchMode) {
			return null
		}

		return tasks.map((task) => ({
			...task,
			isSubtask: !!task.parentTaskId && taskMap.has(task.parentTaskId),
			isFork:
				!(task.parentTaskId && taskMap.has(task.parentTaskId)) &&
				!!task.forkedFromTaskId &&
				taskMap.has(task.forkedFromTaskId),
		})) as DisplayHistoryItem[]
	}, [tasks, taskMap, isSearchMode])

	const toggleExpand = useCallback((taskId: string) => {
		setExpandedIds((prev) => {
			const newSet = new Set(prev)
			if (newSet.has(taskId)) {
				newSet.delete(taskId)
			} else {
				newSet.add(taskId)
			}
			return newSet
		})
	}, [])

	const toggleForkExpand = useCallback((taskId: string) => {
		setExpandedForkIds((prev) => {
			const newSet = new Set(prev)
			if (newSet.has(taskId)) {
				newSet.delete(taskId)
			} else {
				newSet.add(taskId)
			}
			return newSet
		})
	}, [])

	return {
		groups,
		flatTasks,
		toggleExpand,
		toggleForkExpand,
		isSearchMode,
	}
}
