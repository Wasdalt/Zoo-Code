import * as vscode from "vscode"
import { Package } from "../../../shared/package"

const DEFAULT_TIMEOUT_SECONDS = 600
const MIN_TIMEOUT_SECONDS = 1
const MAX_TIMEOUT_SECONDS = 3600
export const DEFAULT_STREAM_CHUNK_IDLE_TIMEOUT_MS = 120_000

function isValidTimeout(value: unknown): value is number {
	return typeof value === "number" && !isNaN(value) && value >= MIN_TIMEOUT_SECONDS && value <= MAX_TIMEOUT_SECONDS
}

export function getApiRequestTimeout(): number {
	const configTimeout = vscode.workspace
		.getConfiguration(Package.name)
		.get<number>("apiRequestTimeout", DEFAULT_TIMEOUT_SECONDS)

	const seconds = isValidTimeout(configTimeout) ? configTimeout : DEFAULT_TIMEOUT_SECONDS
	return Math.round(seconds * 1000)
}

/**
 * Mid-stream per-chunk idle deadline: once the provider has started yielding
 * chunks, abort a silent/stalled stream after 120s instead of waiting the full
 * 600s first-chunk deadline (still respecting smaller user-configured timeouts).
 */
export function getStreamChunkIdleTimeout(apiRequestTimeoutMs: number): number {
	return Math.min(apiRequestTimeoutMs, DEFAULT_STREAM_CHUNK_IDLE_TIMEOUT_MS)
}
