import { memo } from "react"
import { ChevronRight, GitFork } from "lucide-react"
import { useAppTranslation } from "@/i18n/TranslationContext"
import { cn } from "@/lib/utils"

interface SubtaskCollapsibleRowProps {
	/** Number of subtasks or forks */
	count: number
	/** Whether the list is expanded */
	isExpanded: boolean
	/** Row kind: subtask tree or fork branch tree */
	kind?: "subtask" | "fork"
	/** Callback when the row is clicked to toggle expand/collapse */
	onToggle: () => void
	/** Optional className for styling */
	className?: string
}

/**
 * A clickable row that displays the subtask or fork count with an expand/collapse chevron.
 * Clicking this row toggles the visibility of the nested list.
 */
const SubtaskCollapsibleRow = ({
	count,
	isExpanded,
	kind = "subtask",
	onToggle,
	className,
}: SubtaskCollapsibleRowProps) => {
	const { t } = useAppTranslation()

	if (count === 0) {
		return null
	}

	const isFork = kind === "fork"
	const label = isFork ? t("history:forks", { count }) : t("history:subtasks", { count })
	const ariaLabel = isFork
		? isExpanded
			? t("history:collapseForks")
			: t("history:expandForks")
		: isExpanded
			? t("history:collapseSubtasks")
			: t("history:expandSubtasks")

	return (
		<div
			data-testid={isFork ? "fork-collapsible-row" : "subtask-collapsible-row"}
			className={cn(
				"flex items-center gap-1 px-3 py-1.5 -mt-1 cursor-pointer text-xs",
				"hover:text-vscode-descriptionForeground",
				isExpanded ? "text-vscode-descriptionForeground" : "text-vscode-descriptionForeground/80",
				"transition-colors",
				className,
			)}
			onClick={(e) => {
				e.stopPropagation()
				onToggle()
			}}
			role="button"
			aria-expanded={isExpanded}
			aria-label={ariaLabel}>
			<ChevronRight className={`size-3 transition-transform shrink-0 ${isExpanded ? "rotate-90" : ""}`} />
			{isFork && <GitFork className="size-3 shrink-0 opacity-80" />}
			<span>{label}</span>
		</div>
	)
}

export default memo(SubtaskCollapsibleRow)
