import { cn } from "@src/lib/utils"

export interface StatusSpinnerProps {
	className?: string
	"aria-hidden"?: boolean | "true" | "false"
	"data-testid"?: string
}

/**
 * Centered ring spinner with a stationary track so rotation never visually wobbles
 * at small (12-14px) icon sizes inside flex layouts.
 */
export const StatusSpinner = ({ className, ...props }: StatusSpinnerProps) => (
	<svg
		viewBox="0 0 16 16"
		fill="none"
		aria-hidden="true"
		{...props}
		className={cn("size-3.5 shrink-0 block animate-spin origin-center [transform-box:view-box]", className)}>
		<circle cx="8" cy="8" r="5.75" stroke="currentColor" strokeOpacity="0.22" strokeWidth="2" />
		<path d="M13.75 8A5.75 5.75 0 0 0 8 2.25" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
	</svg>
)
