import * as os from "node:os"
import * as path from "node:path"

/**
 * Resolves a directory path for read-only listing/search tools.
 * Supports explicit absolute paths when no workspace folder is open (`taskCwd === ""`),
 * while rejecting relative paths like "." when no workspace is open.
 */
export function resolveDirectoryToolPath(
	taskCwd: string,
	rawPath: string,
): { absolutePath: string } | { error: string } {
	const trimmed = rawPath.trim()
	if (path.isAbsolute(trimmed)) {
		return { absolutePath: path.resolve(trimmed) }
	}
	if (!taskCwd) {
		return {
			error: `No workspace folder is open. Pass an absolute directory path (e.g., "${os.homedir()}") instead of relative "${trimmed}".`,
		}
	}
	return { absolutePath: path.resolve(taskCwd, trimmed) }
}
