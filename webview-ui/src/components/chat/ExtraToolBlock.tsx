import { memo, useState } from "react"
import {
	BookOpen,
	Bot,
	Brain,
	Bug,
	ChevronRight,
	Clock,
	Code2,
	GitBranch,
	Globe,
	PencilLine,
	Search,
	SquareArrowOutUpRight,
	Stethoscope,
	Terminal,
} from "lucide-react"

import type { ClineSayTool } from "@roo-code/types"
import { useAppTranslation } from "@src/i18n/TranslationContext"
import { cn } from "@/lib/utils"
import { vscode } from "@src/utils/vscode"

import { PlanCard } from "./PlanCard"
import { SubagentGroupCard } from "./SubagentGroupCard"
import { WidgetCard } from "./WidgetCard"
import { OutsideWorkspaceBadge } from "./OutsideWorkspaceBadge"
import MarkdownBlock from "../common/MarkdownBlock"
import { CopyIconButton } from "../common/CopyIconButton"
import { useChatExpansion, useStepGroupTs } from "./ChatExpansionContext"

interface ExtraToolBlockProps {
	tool: ClineSayTool
	isAsk: boolean
	isAnswered?: boolean
	isPartial?: boolean
	isOutsideWorkspace?: boolean
	messageTs?: number
}

export const EXTRA_TOOL_KINDS = new Set<ClineSayTool["tool"]>([
	"runSubagents",
	"presentPlan",
	"renderWidget",
	"fetchUrl",
	"webSearch",
	"getDiagnostics",
	"codeNavigation",
	"messageSubagent",
	"manageSubagentWorktree",
	"memorySave",
	"readBackgroundOutput",
	"stopBackgroundCommand",
	"schedule",
	"debugSession",
	"gitInspect",
	"renameSymbol",
	"notebookEdit",
])

interface CompactExtraRowProps {
	icon: React.ReactNode
	title: string
	detail?: React.ReactNode
	badge?: React.ReactNode
	expandableContent?: string
	openFilePath?: string
	openFileLine?: number
	renderMarkdown?: boolean
	storageKey?: string
}

const CompactExtraRow = ({
	icon,
	title,
	detail,
	badge,
	expandableContent,
	openFilePath,
	openFileLine,
	renderMarkdown = false,
	storageKey,
}: CompactExtraRowProps) => {
	const expansionCtx = useChatExpansion()
	const stepGroupTs = useStepGroupTs()
	const [isExpanded, setIsExpanded] = useState(
		() => (storageKey ? expansionCtx?.getPersistedExpanded(storageKey) : undefined) ?? false,
	)
	const canExpand = Boolean(expandableContent?.trim())
	const targetPath = openFilePath
		? openFilePath.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(openFilePath) || openFilePath.startsWith("./")
			? openFilePath
			: `./${openFilePath}`
		: undefined

	const handleToggle = () => {
		const next = !isExpanded
		if (storageKey) {
			expansionCtx?.setPersistedExpanded(storageKey, next, stepGroupTs)
		} else if (next) {
			expansionCtx?.notifyUserExpanded(stepGroupTs)
		}
		setIsExpanded(next)
	}

	return (
		<div className="flex flex-col gap-1">
			<div
				onClick={canExpand ? handleToggle : undefined}
				className={cn(
					"group flex items-center gap-2 rounded-lg px-2 py-1 text-[13px] text-vscode-descriptionForeground transition-colors",
					canExpand &&
						"cursor-pointer select-none hover:bg-vscode-foreground/[0.04] hover:text-vscode-foreground",
				)}>
				<span className="shrink-0 opacity-75">{icon}</span>
				<span className="shrink-0 font-medium text-vscode-foreground/90">{title}</span>
				{detail && <span className="min-w-0 flex-1 truncate">{detail}</span>}
				{badge}
				{targetPath && (
					<button
						type="button"
						onClick={(e) => {
							e.stopPropagation()
							vscode.postMessage({
								type: "openFile",
								text: targetPath,
								values: openFileLine ? { line: openFileLine } : undefined,
							})
						}}
						className="ml-auto inline-flex size-5 shrink-0 items-center justify-center rounded border-0 bg-transparent text-vscode-descriptionForeground opacity-0 group-hover:opacity-100 hover:bg-vscode-foreground/10 hover:text-vscode-foreground cursor-pointer transition-opacity">
						<SquareArrowOutUpRight className="size-3.5" aria-hidden />
					</button>
				)}
				{canExpand && (
					<ChevronRight
						className={cn(
							"size-3.5 shrink-0 opacity-50 transition-transform duration-150 group-hover:opacity-100",
							!targetPath && "ml-auto",
							isExpanded && "rotate-90 opacity-90",
						)}
					/>
				)}
			</div>
			{isExpanded && expandableContent && (
				<div className="relative ml-5 rounded-lg border border-vscode-panel-border/60 bg-vscode-foreground/[0.02] px-3 py-2 pr-8 text-xs text-vscode-descriptionForeground max-h-64 overflow-y-auto">
					<CopyIconButton
						text={expandableContent}
						className="absolute right-1.5 top-1.5 size-5 opacity-70 hover:opacity-100"
					/>
					{renderMarkdown ? (
						<MarkdownBlock markdown={expandableContent} />
					) : (
						<div className="whitespace-pre-wrap break-words">{expandableContent}</div>
					)}
				</div>
			)}
		</div>
	)
}

export const ExtraToolBlock = memo(
	({
		tool,
		isAsk,
		isAnswered = false,
		isPartial = false,
		isOutsideWorkspace = false,
		messageTs,
	}: ExtraToolBlockProps) => {
		const { t } = useAppTranslation()
		const rowStorageKey = messageTs !== undefined ? `extra:${tool.tool}:${messageTs}` : undefined

		switch (tool.tool) {
			case "runSubagents":
				return <SubagentGroupCard subagents={tool.subagents} isAsk={isAsk} />

			case "presentPlan":
				return (
					<PlanCard
						title={tool.planTitle}
						content={tool.content}
						targetMode={tool.targetMode}
						isAsk={isAsk}
						isAnswered={isAnswered}
					/>
				)

			case "renderWidget":
				return (
					<WidgetCard
						title={tool.planTitle}
						html={tool.content}
						height={tool.widgetHeight}
						isPartial={isPartial}
					/>
				)

			case "fetchUrl":
				return (
					<CompactExtraRow
						icon={<Globe className="size-3.5" />}
						title={isAsk ? t("chat:extraTools.wantsToFetchUrl") : t("chat:extraTools.fetchedUrl")}
						detail={
							tool.url ? (
								<span className="font-mono text-[11px] text-vscode-textLink-foreground">
									{tool.url}
								</span>
							) : undefined
						}
						badge={
							isAsk &&
							(isOutsideWorkspace || tool.isOutsideWorkspace) && <OutsideWorkspaceBadge compact />
						}
						expandableContent={tool.content || (tool.url && tool.url.length > 72 ? tool.url : undefined)}
						renderMarkdown={true}
						storageKey={rowStorageKey}
					/>
				)

			case "webSearch":
				return (
					<CompactExtraRow
						icon={<Search className="size-3.5" />}
						title={isAsk ? t("chat:extraTools.wantsToSearchWeb") : t("chat:extraTools.searchedWeb")}
						detail={tool.query ? <span className="italic">{tool.query}</span> : undefined}
						badge={
							isAsk &&
							(isOutsideWorkspace || tool.isOutsideWorkspace) && <OutsideWorkspaceBadge compact />
						}
						expandableContent={tool.content}
						renderMarkdown={true}
						storageKey={rowStorageKey}
					/>
				)

			case "getDiagnostics":
				return (
					<CompactExtraRow
						icon={<Stethoscope className="size-3.5" />}
						title={
							isAsk
								? t("chat:extraTools.wantsToCheckDiagnostics")
								: t("chat:extraTools.checkedDiagnostics")
						}
						detail={
							tool.path || tool.severity ? (
								<span className="font-mono text-[11px]">
									{tool.path || t("chat:extraTools.workspaceScope")}
									{tool.severity ? ` (${tool.severity})` : ""}
								</span>
							) : undefined
						}
						openFilePath={tool.path}
						expandableContent={tool.content}
						storageKey={rowStorageKey}
					/>
				)

			case "codeNavigation":
				return (
					<CompactExtraRow
						icon={<Code2 className="size-3.5" />}
						title={t("chat:extraTools.codeNavigation", { action: tool.action ?? "symbols" })}
						detail={
							tool.path || tool.query ? (
								<span className="font-mono text-[11px]">
									{tool.path
										? `${tool.path}${tool.lineNumber ? `:${tool.lineNumber}` : ""}`
										: tool.query}
								</span>
							) : undefined
						}
						openFilePath={tool.path}
						openFileLine={tool.lineNumber}
						expandableContent={tool.content}
						storageKey={rowStorageKey}
					/>
				)

			case "messageSubagent":
				return (
					<CompactExtraRow
						icon={<Bot className="size-3.5" />}
						title={t("chat:extraTools.messageSubagent")}
						detail={
							<>
								{tool.subagentId && <code className="mr-1.5 text-[11px]">{tool.subagentId}</code>}
								{tool.content && <span>{tool.content}</span>}
							</>
						}
						expandableContent={tool.content && tool.content.length > 80 ? tool.content : undefined}
						storageKey={rowStorageKey}
					/>
				)

			case "manageSubagentWorktree":
				return (
					<CompactExtraRow
						icon={<GitBranch className="size-3.5" />}
						title={
							tool.action === "discard"
								? t("chat:extraTools.discardWorktree")
								: t("chat:extraTools.mergeWorktree")
						}
						detail={tool.subagentId ? <code className="text-[11px]">{tool.subagentId}</code> : undefined}
					/>
				)

			case "memorySave":
				return (
					<CompactExtraRow
						icon={<Brain className="size-3.5" />}
						title={t("chat:extraTools.memoryAction", { action: tool.action ?? "save" })}
						detail={tool.content ? <span>{tool.content}</span> : undefined}
						expandableContent={tool.content && tool.content.length > 80 ? tool.content : undefined}
						storageKey={rowStorageKey}
					/>
				)

			case "readBackgroundOutput":
			case "stopBackgroundCommand":
				return (
					<CompactExtraRow
						icon={<Terminal className="size-3.5" />}
						title={
							tool.tool === "stopBackgroundCommand"
								? t("chat:extraTools.stopBackground")
								: t("chat:extraTools.readBackground")
						}
						detail={tool.processId ? <code className="text-[11px]">{tool.processId}</code> : undefined}
						expandableContent={tool.content}
						storageKey={rowStorageKey}
					/>
				)

			case "schedule": {
				const timing = tool.cronExpression
					? tool.cronExpression
					: typeof tool.delaySeconds === "number"
						? `${tool.delaySeconds}s`
						: undefined
				return (
					<CompactExtraRow
						icon={<Clock className="size-3.5" />}
						title={isAsk ? t("chat:extraTools.wantsToSchedule") : t("chat:extraTools.scheduled")}
						detail={
							<>
								{timing && <code className="mr-1.5 text-[11px]">{timing}</code>}
								{tool.prompt && <span>{tool.prompt}</span>}
							</>
						}
						expandableContent={tool.prompt && tool.prompt.length > 80 ? tool.prompt : undefined}
						storageKey={rowStorageKey}
					/>
				)
			}

			case "debugSession": {
				const action = tool.action ?? "status"
				const target = tool.path
					? `${tool.path}${typeof tool.lineNumber === "number" ? `:${tool.lineNumber}` : ""}`
					: tool.query
				return (
					<CompactExtraRow
						icon={<Bug className="size-3.5" />}
						title={
							isAsk
								? t("chat:extraTools.debugSessionAsk", { action })
								: t("chat:extraTools.debugSession", { action })
						}
						detail={target ? <span className="font-mono text-[11px]">{target}</span> : undefined}
						openFilePath={tool.path}
						openFileLine={typeof tool.lineNumber === "number" ? tool.lineNumber : undefined}
						expandableContent={tool.content}
						storageKey={rowStorageKey}
					/>
				)
			}

			case "gitInspect": {
				const action = tool.action ?? "status"
				const target = [tool.path, tool.query].filter(Boolean).join(" ")
				return (
					<CompactExtraRow
						icon={<GitBranch className="size-3.5" />}
						title={
							isAsk
								? t("chat:extraTools.gitInspectAsk", { action })
								: t("chat:extraTools.gitInspect", { action })
						}
						detail={target ? <span className="font-mono text-[11px]">{target}</span> : undefined}
						openFilePath={tool.path}
					/>
				)
			}

			case "renameSymbol": {
				const target = tool.path
					? `${tool.path}${typeof tool.lineNumber === "number" ? `:${tool.lineNumber}` : ""}`
					: undefined
				return (
					<CompactExtraRow
						icon={<PencilLine className="size-3.5" />}
						title={
							isAsk
								? t("chat:extraTools.renameSymbolAsk", { symbol: tool.query ?? "" })
								: t("chat:extraTools.renameSymbol", { symbol: tool.query ?? "" })
						}
						detail={target ? <span className="font-mono text-[11px]">{target}</span> : undefined}
						openFilePath={tool.path}
						openFileLine={typeof tool.lineNumber === "number" ? tool.lineNumber : undefined}
						expandableContent={tool.content}
						storageKey={rowStorageKey}
					/>
				)
			}

			case "notebookEdit": {
				const action = tool.action ?? "replace"
				const cellDetail = typeof tool.lineNumber === "number" ? `cell #${tool.lineNumber}` : undefined
				const target = [tool.path, cellDetail].filter(Boolean).join(" · ")
				return (
					<CompactExtraRow
						icon={<BookOpen className="size-3.5" />}
						title={
							isAsk
								? t("chat:extraTools.notebookEditAsk", { action })
								: t("chat:extraTools.notebookEdit", { action })
						}
						detail={target ? <span className="font-mono text-[11px]">{target}</span> : undefined}
						openFilePath={tool.path}
						expandableContent={tool.content}
						storageKey={rowStorageKey}
					/>
				)
			}

			default:
				return null
		}
	},
)

ExtraToolBlock.displayName = "ExtraToolBlock"
