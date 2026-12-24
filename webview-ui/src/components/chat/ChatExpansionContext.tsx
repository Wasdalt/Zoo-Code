import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef } from "react"

export interface ChatExpansionContextValue {
	/** Notify the scroll lifecycle (and parent step group, if any) that the user expanded content. */
	notifyUserExpanded: (stepGroupTs?: number) => void
	/** Read persisted manual expansion state for a stable item key within the current chat. */
	getPersistedExpanded: (key: string) => boolean | undefined
	/** Persist a manual expand/collapse decision and pause auto-scroll when expanding. */
	setPersistedExpanded: (key: string, expanded: boolean, stepGroupTs?: number) => void
	/** Read/write persisted set of expanded identifiers (e.g. file diff paths) across virtualizer remounts. */
	getPersistedPaths: (key: string) => Set<string> | undefined
	setPersistedPaths: (key: string, paths: Set<string>, didExpand?: boolean) => void
}

const ChatExpansionContext = createContext<ChatExpansionContextValue | null>(null)
const StepGroupScopeContext = createContext<number | undefined>(undefined)

export interface ChatExpansionProviderProps {
	taskId?: string | number
	onUserExpanded: (stepGroupTs?: number) => void
	children: React.ReactNode
}

/**
 * Provides chat-wide expansion memory and synchronous scroll disengagement
 * across virtualized rows, step groups, commands, and file-diff panels.
 */
export const ChatExpansionProvider: React.FC<ChatExpansionProviderProps> = ({ taskId, onUserExpanded, children }) => {
	const expandedByKeyRef = useRef<Map<string, boolean>>(new Map())
	const expandedPathsByKeyRef = useRef<Map<string, Set<string>>>(new Map())
	const onUserExpandedRef = useRef(onUserExpanded)
	onUserExpandedRef.current = onUserExpanded

	// Clear persisted expansion flags when switching to a different task so stale keys
	// cannot leak between conversations.
	const prevTaskIdRef = useRef(taskId)
	useEffect(() => {
		if (prevTaskIdRef.current !== taskId) {
			prevTaskIdRef.current = taskId
			expandedByKeyRef.current.clear()
			expandedPathsByKeyRef.current.clear()
		}
	}, [taskId])

	const notifyUserExpanded = useCallback((stepGroupTs?: number) => {
		onUserExpandedRef.current(stepGroupTs)
	}, [])

	const getPersistedExpanded = useCallback((key: string) => {
		return expandedByKeyRef.current.get(key)
	}, [])

	const setPersistedExpanded = useCallback((key: string, expanded: boolean, stepGroupTs?: number) => {
		expandedByKeyRef.current.set(key, expanded)
		if (expanded) {
			onUserExpandedRef.current(stepGroupTs)
		}
	}, [])

	const getPersistedPaths = useCallback((key: string) => {
		return expandedPathsByKeyRef.current.get(key)
	}, [])

	const setPersistedPaths = useCallback((key: string, paths: Set<string>, didExpand = false) => {
		expandedPathsByKeyRef.current.set(key, new Set(paths))
		if (didExpand) {
			onUserExpandedRef.current()
		}
	}, [])

	const value = useMemo<ChatExpansionContextValue>(
		() => ({
			notifyUserExpanded,
			getPersistedExpanded,
			setPersistedExpanded,
			getPersistedPaths,
			setPersistedPaths,
		}),
		[notifyUserExpanded, getPersistedExpanded, setPersistedExpanded, getPersistedPaths, setPersistedPaths],
	)

	return <ChatExpansionContext.Provider value={value}>{children}</ChatExpansionContext.Provider>
}

export const StepGroupScopeProvider: React.FC<{ stepGroupTs: number; children: React.ReactNode }> = ({
	stepGroupTs,
	children,
}) => <StepGroupScopeContext.Provider value={stepGroupTs}>{children}</StepGroupScopeContext.Provider>

export function useChatExpansion(): ChatExpansionContextValue | null {
	return useContext(ChatExpansionContext)
}

export function useStepGroupTs(): number | undefined {
	return useContext(StepGroupScopeContext)
}
