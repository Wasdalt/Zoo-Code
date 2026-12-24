const STORAGE_KEY = "zoo:imageNames:v1"
const MAX_ENTRIES = 200

const memoryCache = new Map<string, string>()
let hydrated = false

function computeImageFingerprint(image: string): string {
	if (!image) return ""
	if (image.length <= 160) return image
	return `${image.slice(0, 64)}:${image.length}:${image.slice(-64)}`
}

function hydrateFromSessionStorage(): void {
	if (hydrated) return
	hydrated = true
	try {
		if (typeof sessionStorage === "undefined") return
		const raw = sessionStorage.getItem(STORAGE_KEY)
		if (!raw) return
		const parsed = JSON.parse(raw) as unknown
		if (Array.isArray(parsed)) {
			for (const entry of parsed) {
				if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") {
					memoryCache.set(entry[0], entry[1])
				}
			}
		}
	} catch {
		// Ignore storage access errors in restricted environments
	}
}

function persistToSessionStorage(): void {
	try {
		if (typeof sessionStorage === "undefined") return
		const entries = Array.from(memoryCache.entries()).slice(-MAX_ENTRIES)
		sessionStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
	} catch {
		// Ignore quota or storage errors
	}
}

export function registerImageNames(images?: string[], names?: string[]): void {
	if (!images?.length || !names?.length) return
	hydrateFromSessionStorage()
	let updated = false
	for (let i = 0; i < images.length; i++) {
		const image = images[i]
		const name = names[i]?.trim()
		if (!image || !name) continue
		const fp = computeImageFingerprint(image)
		if (!fp) continue
		memoryCache.delete(fp)
		memoryCache.set(fp, name)
		updated = true
	}
	if (updated) {
		while (memoryCache.size > MAX_ENTRIES) {
			const oldest = memoryCache.keys().next().value
			if (oldest === undefined) break
			memoryCache.delete(oldest)
		}
		persistToSessionStorage()
	}
}

export function getImageDisplayName(image: string, index: number): string {
	hydrateFromSessionStorage()
	const fp = computeImageFingerprint(image)
	const cached = fp ? memoryCache.get(fp) : undefined
	if (cached) {
		return cached
	}

	if (!image.startsWith("data:")) {
		const withoutQuery = image.split(/[?#]/)[0] || image
		const lastSegment = withoutQuery.split(/[/\\]/).filter(Boolean).pop()
		if (lastSegment) {
			return lastSegment
		}
	}

	const mimeMatch = /^data:image\/([a-z0-9.+-]+);/i.exec(image)
	const rawExt = mimeMatch?.[1]?.toLowerCase() || "png"
	const ext = rawExt === "jpeg" ? "jpg" : rawExt.replace(/[^a-z0-9]/g, "") || "png"
	return `image-${index + 1}.${ext}`
}

export function clearImageNameCacheForTests(): void {
	memoryCache.clear()
	hydrated = false
	try {
		if (typeof sessionStorage !== "undefined") {
			sessionStorage.removeItem(STORAGE_KEY)
		}
	} catch {
		// Ignore
	}
}
