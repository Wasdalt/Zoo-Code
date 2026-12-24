import { useCallback } from "react"
import { GitFork } from "lucide-react"

import { vscode } from "@/utils/vscode"
import { Button, StandardTooltip } from "@/components/ui"
import { useAppTranslation } from "@/i18n/TranslationContext"

export const ForkButton = ({ itemId }: { itemId: string }) => {
	const { t } = useAppTranslation()
	const label = t("history:forkTask")

	const handleForkClick = useCallback(
		(e: React.MouseEvent) => {
			e.stopPropagation()
			vscode.postMessage({ type: "forkTask", taskId: itemId })
		},
		[itemId],
	)

	return (
		<StandardTooltip content={label}>
			<Button
				data-testid="fork-task-button"
				aria-label={label}
				variant="ghost"
				size="icon"
				className="group-hover:opacity-100 opacity-50 transition-opacity"
				onClick={handleForkClick}>
				<GitFork className="size-3.5" />
			</Button>
		</StandardTooltip>
	)
}
