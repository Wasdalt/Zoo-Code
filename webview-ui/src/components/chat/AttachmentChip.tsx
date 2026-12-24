import { memo } from "react"
import { AlertTriangle, FileText, Folder, GitBranch, GitCommit, Globe, Terminal, X } from "lucide-react"
import { mentionRegexGlobal, unescapeSpaces } from "@roo/context-mentions"
import { cn } from "@/lib/utils"
import { StandardTooltip } from "../ui"

export interface ExtractedTextMention {
	/** Raw matched token including leading '@' */
	raw: string
	/** Mention value without leading '@' */
	value: string
	/** Inclusive start index in text */
	start: number
	/** Exclusive end index in text */
	end: number
}

export function extractTextMentions(text: string): ExtractedTextMention[] {
	if (!text) return []
	const results: ExtractedTextMention[] = []
	for (const match of text.matchAll(mentionRegexGlobal)) {
		if (match.index === undefined || !match[1]) continue
		results.push({
			raw: match[0],
			value: match[1],
			start: match.index,
			end: match.index + match[0].length,
		})
	}
	return results
}

export function removeTextMentionAt(text: string, start: number, end: number): string {
	const before = text.slice(0, start)
	const after = text.slice(end)
	if (before.endsWith(" ") && after.startsWith(" ")) {
		return before + after.slice(1)
	}
	if (!before && after.startsWith(" ")) {
		return after.slice(1)
	}
	if (before.endsWith(" ") && !after) {
		return before.slice(0, -1)
	}
	return before + after
}

export interface AttachmentBadgeMeta {
	kind: "file" | "folder" | "url" | "commit" | "problems" | "git-changes" | "terminal"
	/** Short display name (e.g. CODE_OF_CONDUCT.md) */
	label: string
	/** Full path / URL / identifier for tooltips */
	fullTarget: string
	/** Uppercase extension badge for files (e.g. MD, TS, PY) */
	ext?: string
}

const EXTENSION_BADGE_STYLES: Record<string, string> = {
	MD: "bg-[#3574b8] text-white",
	TXT: "bg-[#4f6d8a] text-white",
	TS: "bg-[#3178c6] text-white",
	TSX: "bg-[#2f74c0] text-white",
	JS: "bg-[#d4aa2a] text-[#111111]",
	JSX: "bg-[#d4aa2a] text-[#111111]",
	JSON: "bg-[#b88f24] text-[#111111]",
	PY: "bg-[#3776ab] text-white",
	CS: "bg-[#68217a] text-white",
	RS: "bg-[#b7410e] text-white",
	GO: "bg-[#00add8] text-[#111111]",
	HTML: "bg-[#e34c26] text-white",
	CSS: "bg-[#264de4] text-white",
	SCSS: "bg-[#c6538c] text-white",
	SQL: "bg-[#336791] text-white",
	SH: "bg-[#3d6b47] text-white",
	YML: "bg-[#6b5b95] text-white",
	YAML: "bg-[#6b5b95] text-white",
}

export function parseAttachmentInfo(rawValue: string): AttachmentBadgeMeta {
	const unescaped = unescapeSpaces(rawValue).trim()

	if (unescaped === "problems") {
		return { kind: "problems", label: "problems", fullTarget: "@problems" }
	}
	if (unescaped === "git-changes") {
		return { kind: "git-changes", label: "git-changes", fullTarget: "@git-changes" }
	}
	if (unescaped === "terminal") {
		return { kind: "terminal", label: "terminal", fullTarget: "@terminal" }
	}
	if (/^\w+:\/\//.test(unescaped)) {
		let shortLabel = unescaped
		try {
			const parsed = new URL(unescaped)
			shortLabel = parsed.hostname + (parsed.pathname !== "/" ? parsed.pathname : "")
		} catch {
			// Leave raw URL if malformed
		}
		return { kind: "url", label: shortLabel, fullTarget: unescaped }
	}
	if (/^[a-f0-9]{7,40}$/.test(unescaped) && !unescaped.includes("/")) {
		return { kind: "commit", label: unescaped.slice(0, 7), fullTarget: unescaped }
	}

	const normalized = unescaped.replace(/^\/+/, "")
	if (unescaped.endsWith("/")) {
		const trimmed = normalized.replace(/\/+$/, "")
		const folderName = trimmed.split("/").filter(Boolean).pop() || "/"
		return {
			kind: "folder",
			label: `${folderName}/`,
			fullTarget: normalized || "/",
		}
	}

	const basename = normalized.split("/").filter(Boolean).pop() || normalized || unescaped
	const dotIdx = basename.lastIndexOf(".")
	const rawExt = dotIdx > 0 && dotIdx < basename.length - 1 ? basename.slice(dotIdx + 1) : ""
	const ext = rawExt && rawExt.length <= 5 ? rawExt.toUpperCase() : undefined

	return {
		kind: "file",
		label: basename,
		fullTarget: normalized || unescaped,
		ext,
	}
}

function renderAttachmentVisual(meta: AttachmentBadgeMeta, variant: "tray" | "inline") {
	const iconSize = variant === "tray" ? "size-3.5 shrink-0" : "size-3 shrink-0"

	switch (meta.kind) {
		case "folder":
			return <Folder className={cn(iconSize, "text-amber-400/90")} />
		case "url":
			return <Globe className={cn(iconSize, "text-sky-400/90")} />
		case "commit":
			return <GitCommit className={cn(iconSize, "text-amber-400/90")} />
		case "problems":
			return <AlertTriangle className={cn(iconSize, "text-amber-400/90")} />
		case "git-changes":
			return <GitBranch className={cn(iconSize, "text-violet-400/90")} />
		case "terminal":
			return <Terminal className={cn(iconSize, "text-emerald-400/90")} />
		case "file":
			if (meta.ext) {
				const colorClass =
					EXTENSION_BADGE_STYLES[meta.ext] ?? "bg-vscode-badge-background text-vscode-badge-foreground"
				return (
					<span
						className={cn(
							"inline-flex items-center justify-center rounded-[4px] font-bold uppercase tracking-wide shrink-0 leading-none",
							variant === "tray" ? "px-1.5 py-[3px] text-[9.5px]" : "px-1 py-[2px] text-[8.5px]",
							colorClass,
						)}>
						{meta.ext}
					</span>
				)
			}
			return <FileText className={cn(iconSize, "text-vscode-descriptionForeground")} />
	}
}

export interface AttachmentChipProps {
	/** Mention value without leading '@' */
	value: string
	variant?: "tray" | "inline"
	onClick?: () => void
	onRemove?: () => void
	removeLabel?: string
	className?: string
}

export const AttachmentChip = memo(
	({
		value,
		variant = "tray",
		onClick,
		onRemove,
		removeLabel = "Remove attachment",
		className,
	}: AttachmentChipProps) => {
		const meta = parseAttachmentInfo(value)
		const showSecondaryPath = meta.fullTarget !== meta.label && !meta.fullTarget.startsWith("@")

		const tooltipContent = (
			<div className="flex flex-col gap-0.5 max-w-[300px]">
				<span className="font-medium text-xs text-vscode-foreground break-all">{meta.label}</span>
				{showSecondaryPath && (
					<span className="text-[11px] text-vscode-descriptionForeground break-all">{meta.fullTarget}</span>
				)}
			</div>
		)

		const isTray = variant === "tray"

		return (
			<StandardTooltip content={tooltipContent} delay={200}>
				<span
					data-testid={isTray ? "composer-attachment-chip" : "chat-mention-chip"}
					data-mention={value}
					className={cn(
						"group/chip relative inline-flex items-center min-w-0 max-w-full transition-colors select-none",
						isTray
							? "h-8 gap-1.5 pl-2 pr-1.5 rounded-lg border border-transparent bg-vscode-foreground/[0.07] hover:bg-vscode-foreground/[0.11] hover:border-vscode-focusBorder text-xs text-vscode-foreground/90"
							: "align-middle gap-1 px-1.5 py-[1px] mx-[1px] rounded-md border border-transparent bg-vscode-foreground/[0.07] hover:bg-vscode-foreground/[0.12] hover:border-vscode-focusBorder text-[0.9em] leading-snug text-vscode-foreground",
						onClick && "cursor-pointer",
						className,
					)}
					onClick={(e) => {
						if (!onClick) return
						e.stopPropagation()
						onClick()
					}}
					role={onClick ? "button" : undefined}
					tabIndex={onClick ? 0 : undefined}
					onKeyDown={(e) => {
						if (!onClick) return
						if (e.key === "Enter" || e.key === " ") {
							e.preventDefault()
							e.stopPropagation()
							onClick()
						}
					}}>
					{renderAttachmentVisual(meta, variant)}
					<span className={cn("truncate", isTray ? "max-w-[140px]" : "max-w-[220px]")}>{meta.label}</span>
					{isTray && onRemove && (
						<button
							type="button"
							aria-label={removeLabel}
							data-testid="remove-attachment-chip"
							className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-vscode-badge-background/85 text-vscode-badge-foreground opacity-85 transition-all hover:opacity-100 hover:bg-vscode-badge-background focus-visible:opacity-100 cursor-pointer"
							onClick={(e) => {
								e.stopPropagation()
								onRemove()
							}}>
							<X className="size-2.5 stroke-[2.5]" />
						</button>
					)}
				</span>
			</StandardTooltip>
		)
	},
)
