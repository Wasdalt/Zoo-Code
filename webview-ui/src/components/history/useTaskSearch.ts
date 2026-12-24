import { useState, useEffect, useMemo, useCallback } from "react"
import { Fzf } from "fzf"

import { highlightFzfMatch } from "@/utils/highlight"
import { useExtensionState } from "@/context/ExtensionStateContext"

import { getTaskDisplayTitle } from "./types"

type SortOption = "newest" | "oldest" | "mostExpensive" | "mostTokens" | "mostRelevant"
type WorkspaceScopePreference = "auto" | "all" | "current"

export interface UseTaskSearchOptions {
	defaultShowAllWorkspaces?: boolean
}

export const useTaskSearch = (options: UseTaskSearchOptions = {}) => {
	const { defaultShowAllWorkspaces = false } = options
	const { taskHistory, cwd } = useExtensionState()
	const [searchQuery, setSearchQuery] = useState("")
	const [sortOption, setSortOption] = useState<SortOption>("newest")
	const [lastNonRelevantSort, setLastNonRelevantSort] = useState<SortOption | null>("newest")
	const [workspaceScope, setWorkspaceScope] = useState<WorkspaceScopePreference>(
		defaultShowAllWorkspaces ? "all" : "auto",
	)

	const hasActiveWorkspace = Boolean(cwd && cwd.trim())
	// When outside any project (empty cwd), default to showing all workspaces instead of an empty list.
	const showAllWorkspaces =
		workspaceScope === "all" ? true : workspaceScope === "current" ? false : !hasActiveWorkspace

	const setShowAllWorkspaces = useCallback((showAll: boolean) => {
		setWorkspaceScope(showAll ? "all" : "current")
	}, [])

	useEffect(() => {
		if (searchQuery && sortOption !== "mostRelevant" && !lastNonRelevantSort) {
			setLastNonRelevantSort(sortOption)
			setSortOption("mostRelevant")
		} else if (!searchQuery && sortOption === "mostRelevant" && lastNonRelevantSort) {
			setSortOption(lastNonRelevantSort)
			setLastNonRelevantSort(null)
		}
	}, [searchQuery, sortOption, lastNonRelevantSort])

	const presentableTasks = useMemo(() => {
		let tasks = taskHistory.filter((item) => item.ts && item.task)
		if (!showAllWorkspaces) {
			tasks = tasks.filter((item) => item.workspace === cwd)
		}
		return tasks
	}, [taskHistory, showAllWorkspaces, cwd])

	const trimmedQuery = searchQuery.trim()

	const fzf = useMemo(() => {
		if (!trimmedQuery) {
			return null
		}
		return new Fzf(presentableTasks, {
			selector: (item) => `${getTaskDisplayTitle(item)} ${item.task}`,
		})
	}, [presentableTasks, trimmedQuery])

	const tasks = useMemo(() => {
		let results = presentableTasks

		if (trimmedQuery && fzf) {
			const searchResults = fzf.find(searchQuery)
			results = searchResults.map((result) => {
				const positions = Array.from(result.positions)
				const displayTitle = getTaskDisplayTitle(result.item)
				const taskEndIndex = displayTitle.length

				return {
					...result.item,
					highlight: highlightFzfMatch(
						displayTitle,
						positions.filter((p) => p < taskEndIndex),
					),
					workspace: result.item.workspace,
				}
			})
		}

		// Then sort the results
		return [...results].sort((a, b) => {
			switch (sortOption) {
				case "oldest":
					return (a.ts || 0) - (b.ts || 0)
				case "mostExpensive":
					return (b.totalCost || 0) - (a.totalCost || 0)
				case "mostTokens":
					const aTokens = (a.tokensIn || 0) + (a.tokensOut || 0) + (a.cacheWrites || 0) + (a.cacheReads || 0)
					const bTokens = (b.tokensIn || 0) + (b.tokensOut || 0) + (b.cacheWrites || 0) + (b.cacheReads || 0)
					return bTokens - aTokens
				case "mostRelevant":
					// Keep fuse order if searching, otherwise sort by newest
					return searchQuery ? 0 : (b.ts || 0) - (a.ts || 0)
				case "newest":
				default:
					return (b.ts || 0) - (a.ts || 0)
			}
		})
	}, [presentableTasks, searchQuery, trimmedQuery, fzf, sortOption])

	return {
		tasks,
		searchQuery,
		setSearchQuery,
		sortOption,
		setSortOption,
		lastNonRelevantSort,
		setLastNonRelevantSort,
		showAllWorkspaces,
		setShowAllWorkspaces,
		hasActiveWorkspace,
	}
}
