import React, { useState, useRef, useLayoutEffect, memo } from "react"
import { useWindowSize } from "react-use"
import { X } from "lucide-react"
import { vscode } from "@src/utils/vscode"
import { getImageDisplayName } from "@src/utils/imageNames"
import { useAppTranslation } from "@src/i18n/TranslationContext"
import { cn } from "@/lib/utils"
import { StandardTooltip } from "@/components/ui"

interface ThumbnailsProps {
	images: string[]
	/** Edge length of each preview in px. */
	size?: number
	style?: React.CSSProperties
	className?: string
	setImages?: React.Dispatch<React.SetStateAction<string[]>>
	onHeightChange?: (height: number) => void
}

const Thumbnails = ({ images, size = 34, style, className, setImages, onHeightChange }: ThumbnailsProps) => {
	const { t } = useAppTranslation()
	const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
	const containerRef = useRef<HTMLDivElement>(null)
	const { width } = useWindowSize()

	useLayoutEffect(() => {
		if (containerRef.current) {
			let height = containerRef.current.clientHeight
			// some browsers return 0 for clientHeight
			if (!height) {
				height = containerRef.current.getBoundingClientRect().height
			}
			onHeightChange?.(height)
		}
		setHoveredIndex(null)
	}, [images, width, onHeightChange])

	const handleDelete = (index: number) => {
		setImages?.((prevImages) => prevImages.filter((_, i) => i !== index))
	}

	const isDeletable = setImages !== undefined

	const handleImageClick = (image: string) => {
		vscode.postMessage({ type: "openImage", text: image })
	}

	return (
		<div
			ref={containerRef}
			className={cn("py-1", className)}
			style={{
				display: "flex",
				flexWrap: "wrap",
				gap: 6,
				rowGap: 4,
				...style,
			}}>
			{images.map((image, index) => {
				const altText = getImageDisplayName(image, index)
				const isHovered = hoveredIndex === index

				return (
					<div
						key={index}
						data-testid="thumbnail-item"
						className={cn(
							"group/thumb relative inline-flex rounded-lg border bg-vscode-foreground/[0.04] transition-colors",
							isHovered
								? "border-vscode-focusBorder"
								: "border-transparent hover:border-vscode-focusBorder",
						)}
						onMouseEnter={() => setHoveredIndex(index)}
						onMouseLeave={() => setHoveredIndex(null)}>
						<StandardTooltip content={altText} delay={200}>
							<div
								className="relative overflow-hidden rounded-lg cursor-pointer"
								onClick={() => handleImageClick(image)}>
								<img
									src={image}
									alt={altText}
									style={{
										width: size,
										height: size,
										objectFit: "cover",
										borderRadius: size >= 48 ? 8 : 7,
										cursor: "pointer",
										display: "block",
									}}
								/>
								<span
									aria-hidden="true"
									className={cn(
										"pointer-events-none absolute inset-0 bg-black/10 transition-opacity",
										isHovered ? "opacity-100" : "opacity-0 group-hover/thumb:opacity-100",
									)}
								/>
							</div>
						</StandardTooltip>
						{isDeletable && (
							<button
								type="button"
								aria-label={t("chat:removeAttachment", { defaultValue: "Remove attachment" })}
								data-testid="remove-thumbnail-button"
								onClick={(e) => {
									e.stopPropagation()
									handleDelete(index)
								}}
								className={cn(
									"absolute -top-1.5 -right-1.5 z-10 inline-flex size-4 items-center justify-center rounded-full bg-vscode-badge-background text-vscode-badge-foreground shadow-sm transition-all cursor-pointer",
									"hover:brightness-110",
									isHovered ? "opacity-100" : "opacity-90 group-hover/thumb:opacity-100",
								)}>
								<X className="size-2.5 stroke-[2.5]" />
							</button>
						)}
					</div>
				)
			})}
		</div>
	)
}

export default memo(Thumbnails)
