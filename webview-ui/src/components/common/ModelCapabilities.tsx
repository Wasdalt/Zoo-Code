import { Brain, Check, Database, Image, Info, Wrench, X } from "lucide-react"

import { type ModelInfo } from "@roo-code/types"

import { useAppTranslation } from "@src/i18n/TranslationContext"
import { formatLargeNumber } from "@src/utils/format"

export interface ModelReasoningSummary {
	supported: boolean
	shortHint: string | null
	levelsLabel?: string
}

/**
 * Summarizes reasoning capabilities from `ModelInfo` for compact inline rows
 * and detailed capability hover tooltips.
 */
export function getModelReasoningSummary(info?: ModelInfo): ModelReasoningSummary {
	const supports = info?.supportsReasoningEffort

	if (Array.isArray(supports)) {
		const levels = supports.filter((level) => level !== "disable" && level !== "none")
		if (levels.length === 0) {
			return { supported: false, shortHint: null }
		}
		return {
			supported: true,
			shortHint: levels.length > 2 ? `${levels[0]}…${levels[levels.length - 1]}` : levels.join("/"),
			levelsLabel: levels.join(", "),
		}
	}

	if (supports === true || info?.supportsReasoningBinary || info?.supportsReasoningBudget) {
		return { supported: true, shortHint: "" }
	}

	return { supported: false, shortHint: null }
}

/**
 * Compact inline capability icons displayed inside model dropdown rows.
 */
export function ModelCapabilityIcons({
	modelInfo,
	showFallbackInfo = false,
}: {
	modelInfo?: ModelInfo
	showFallbackInfo?: boolean
}) {
	if (!modelInfo) {
		return null
	}

	const reasoning = getModelReasoningSummary(modelInfo)
	const showAny =
		modelInfo.supportsImages ||
		reasoning.supported ||
		modelInfo.supportsPromptCache ||
		modelInfo.supportsToolCalling === false

	if (!showAny && !showFallbackInfo) {
		return null
	}

	return (
		<span aria-hidden="true" className="inline-flex shrink-0 items-center gap-1.5 opacity-80">
			{modelInfo.supportsImages && <Image className="size-3.5 shrink-0" data-testid="model-cap-images" />}
			{reasoning.supported && <Brain className="size-3.5 shrink-0" data-testid="model-cap-reasoning" />}
			{modelInfo.supportsPromptCache && <Database className="size-3.5 shrink-0" data-testid="model-cap-cache" />}
			{modelInfo.supportsToolCalling === false && (
				<Wrench className="size-3.5 shrink-0 text-vscode-errorForeground" data-testid="model-cap-no-tools" />
			)}
			{!showAny && showFallbackInfo && (
				<Info className="size-3 shrink-0 opacity-45 hover:opacity-100" data-testid="model-cap-info" />
			)}
		</span>
	)
}

function CapabilityLine({ supported, icon: Icon, label }: { supported: boolean; icon: typeof Image; label: string }) {
	return (
		<div className="flex items-center gap-1.5 text-[11px] leading-tight">
			<Icon className="size-3 shrink-0 opacity-75" />
			{supported ? (
				<Check className="size-3 shrink-0 text-vscode-testing-iconPassed" />
			) : (
				<X className="size-3 shrink-0 text-vscode-descriptionForeground opacity-60" />
			)}
			<span className={supported ? "text-vscode-foreground" : "text-vscode-descriptionForeground opacity-80"}>
				{label}
			</span>
		</div>
	)
}

function formatPerMillionPrice(price: number, perMillionSuffix: string, freeLabel: string): string {
	if (price <= 0) {
		return freeLabel
	}
	const formatted = price < 0.01 ? price.toFixed(4) : price.toFixed(2)
	return `$${formatted}${perMillionSuffix}`
}

function getAveragePricePerMillion(info: ModelInfo): number | undefined {
	if (typeof info.inputPrice !== "number" || typeof info.outputPrice !== "number") {
		return undefined
	}
	if (typeof info.cacheReadsPrice === "number") {
		return info.inputPrice * 0.2 + info.cacheReadsPrice * 0.7 + info.outputPrice * 0.1
	}
	return info.inputPrice * 0.75 + info.outputPrice * 0.25
}

function SpecMetricRow({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex items-center justify-between gap-4 text-[11px] leading-tight">
			<span className="text-vscode-descriptionForeground shrink-0">{label}</span>
			<span className="text-vscode-foreground font-medium tabular-nums text-right">{value}</span>
		</div>
	)
}

/**
 * Rich hover tooltip body detailing model pricing, context limits, and
 * supported capabilities (images, reasoning efforts, prompt cache, and tools).
 */
export function ModelCapabilityTooltipContent({ modelId, modelInfo }: { modelId: string; modelInfo?: ModelInfo }) {
	const { t } = useAppTranslation()

	if (!modelInfo) {
		return null
	}

	const reasoning = getModelReasoningSummary(modelInfo)
	const title = modelInfo.displayName ?? modelId
	const hasSeparateId = Boolean(modelInfo.displayName && modelInfo.displayName !== modelId)
	const perMillionSuffix = t("chat:modelSelector.perMillion", { defaultValue: "/1M" })
	const freeLabel = t("chat:modelSelector.free", { defaultValue: "Free" })
	const averageCost = getAveragePricePerMillion(modelInfo)

	const specRows: Array<{ label: string; value: string }> = []
	if (typeof modelInfo.inputPrice === "number") {
		specRows.push({
			label: t("chat:modelSelector.inputPrice", { defaultValue: "Input" }),
			value: formatPerMillionPrice(modelInfo.inputPrice, perMillionSuffix, freeLabel),
		})
	}
	if (typeof modelInfo.outputPrice === "number") {
		specRows.push({
			label: t("chat:modelSelector.outputPrice", { defaultValue: "Output" }),
			value: formatPerMillionPrice(modelInfo.outputPrice, perMillionSuffix, freeLabel),
		})
	}
	if (typeof modelInfo.cacheReadsPrice === "number") {
		specRows.push({
			label: t("chat:modelSelector.cacheReadPrice", { defaultValue: "Cache read" }),
			value: formatPerMillionPrice(modelInfo.cacheReadsPrice, perMillionSuffix, freeLabel),
		})
	}
	if (typeof modelInfo.cacheWritesPrice === "number") {
		specRows.push({
			label: t("chat:modelSelector.cacheWritePrice", { defaultValue: "Cache write" }),
			value: formatPerMillionPrice(modelInfo.cacheWritesPrice, perMillionSuffix, freeLabel),
		})
	}
	if (typeof averageCost === "number") {
		specRows.push({
			label: t("chat:modelSelector.averageCost", { defaultValue: "Average cost" }),
			value: formatPerMillionPrice(averageCost, perMillionSuffix, freeLabel),
		})
	}
	if (typeof modelInfo.contextWindow === "number" && modelInfo.contextWindow > 0) {
		specRows.push({
			label: t("chat:modelSelector.contextLabel", { defaultValue: "Context" }),
			value: formatLargeNumber(modelInfo.contextWindow, t),
		})
	}
	if (typeof modelInfo.maxTokens === "number" && modelInfo.maxTokens > 0) {
		specRows.push({
			label: t("chat:modelSelector.maxOutputLabel", { defaultValue: "Max output" }),
			value: formatLargeNumber(modelInfo.maxTokens, t),
		})
	}

	const reasoningLabel = reasoning.supported
		? reasoning.levelsLabel
			? `${t("chat:modelSelector.reasoningSupported")} (${reasoning.levelsLabel})`
			: t("chat:modelSelector.reasoningSupported")
		: t("chat:modelSelector.reasoningNotSupported")

	return (
		<div className="flex flex-col gap-2 p-0.5 min-w-[210px]" data-testid="model-capability-tooltip">
			<div className="flex flex-col gap-0.5">
				<span className="font-semibold text-xs text-vscode-foreground break-words">{title}</span>
				{hasSeparateId && (
					<span className="text-[10px] text-vscode-descriptionForeground font-mono break-all">{modelId}</span>
				)}
			</div>
			{specRows.length > 0 && (
				<div
					className="flex flex-col gap-1 border-t border-vscode-dropdown-border/60 pt-1.5"
					data-testid="model-tooltip-pricing">
					{specRows.map((row) => (
						<SpecMetricRow key={row.label} label={row.label} value={row.value} />
					))}
				</div>
			)}
			<div className="flex flex-col gap-1 border-t border-vscode-dropdown-border/60 pt-1.5">
				<CapabilityLine
					supported={Boolean(modelInfo.supportsImages)}
					icon={Image}
					label={
						modelInfo.supportsImages
							? t("chat:modelSelector.imagesSupported")
							: t("chat:modelSelector.imagesNotSupported")
					}
				/>
				<CapabilityLine supported={reasoning.supported} icon={Brain} label={reasoningLabel} />
				<CapabilityLine
					supported={Boolean(modelInfo.supportsPromptCache)}
					icon={Database}
					label={
						modelInfo.supportsPromptCache
							? t("chat:modelSelector.cacheSupported")
							: t("chat:modelSelector.cacheNotSupported")
					}
				/>
				{modelInfo.supportsToolCalling !== undefined && (
					<CapabilityLine
						supported={modelInfo.supportsToolCalling}
						icon={Wrench}
						label={
							modelInfo.supportsToolCalling
								? t("chat:modelSelector.toolsSupported")
								: t("chat:modelSelector.toolsNotSupported")
						}
					/>
				)}
			</div>
		</div>
	)
}
