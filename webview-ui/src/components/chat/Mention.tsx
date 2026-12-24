import { mentionRegexGlobal } from "@roo/context-mentions"

import { vscode } from "../../utils/vscode"
import { AttachmentChip } from "./AttachmentChip"

interface MentionProps {
	text?: string
	withShadow?: boolean
}

export const Mention = ({ text, withShadow = false }: MentionProps) => {
	if (!text) {
		return <>{text}</>
	}

	const parts = text.split(mentionRegexGlobal).map((part, index) => {
		if (index % 2 === 0) {
			// This is regular text.
			return part
		} else {
			// This is a mention rendered as a compact attachment chip.
			return (
				<AttachmentChip
					key={index}
					value={part}
					variant="inline"
					className={withShadow ? "shadow-[0_0_0_0.5px_rgba(255,255,255,0.14)]" : undefined}
					onClick={() => vscode.postMessage({ type: "openMention", text: part })}
				/>
			)
		}
	})

	return <>{parts}</>
}
