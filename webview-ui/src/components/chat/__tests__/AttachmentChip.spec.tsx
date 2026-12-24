import { render, screen, fireEvent } from "@/utils/test-utils"
import { vscode } from "@src/utils/vscode"
import { clearImageNameCacheForTests, getImageDisplayName, registerImageNames } from "@src/utils/imageNames"
import { AttachmentChip, extractTextMentions, parseAttachmentInfo, removeTextMentionAt } from "../AttachmentChip"
import { Mention } from "../Mention"
import Thumbnails from "../../common/Thumbnails"

vi.mock("@src/utils/vscode", () => ({
	vscode: { postMessage: vi.fn() },
}))

vi.mock("@src/i18n/TranslationContext", () => ({
	useAppTranslation: () => ({
		t: (key: string) => key,
	}),
}))

describe("AttachmentChip & Mention & Thumbnails", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		clearImageNameCacheForTests()
	})

	it("parses extension badges, folders, URLs, and special tokens", () => {
		expect(parseAttachmentInfo("/docs/CODE_OF_CONDUCT.md")).toEqual({
			kind: "file",
			label: "CODE_OF_CONDUCT.md",
			fullTarget: "docs/CODE_OF_CONDUCT.md",
			ext: "MD",
		})
		expect(parseAttachmentInfo("/src/components/")).toEqual({
			kind: "folder",
			label: "components/",
			fullTarget: "src/components/",
		})
		expect(parseAttachmentInfo("problems").kind).toBe("problems")
		expect(parseAttachmentInfo("https://example.com/docs").label).toBe("example.com/docs")
	})

	it("extracts and cleanly removes @mentions from composer text", () => {
		const text = "Check @/CODE_OF_CONDUCT.md and @/src/app.ts please"
		const mentions = extractTextMentions(text)
		expect(mentions).toHaveLength(2)
		expect(mentions[0]?.value).toBe("/CODE_OF_CONDUCT.md")
		expect(mentions[1]?.value).toBe("/src/app.ts")

		const afterRemoveFirst = removeTextMentionAt(text, mentions[0]!.start, mentions[0]!.end)
		expect(afterRemoveFirst).toBe("Check and @/src/app.ts please")
	})

	it("renders tray attachment chip with extension badge and remove handler", () => {
		const onClick = vi.fn()
		const onRemove = vi.fn()
		render(
			<AttachmentChip
				value="/CODE_OF_CONDUCT.md"
				variant="tray"
				onClick={onClick}
				onRemove={onRemove}
				removeLabel="Remove attachment"
			/>,
		)

		expect(screen.getByText("MD")).toBeInTheDocument()
		expect(screen.getByText("CODE_OF_CONDUCT.md")).toBeInTheDocument()

		fireEvent.click(screen.getByTestId("remove-attachment-chip"))
		expect(onRemove).toHaveBeenCalledTimes(1)
		expect(onClick).not.toHaveBeenCalled()

		fireEvent.click(screen.getByTestId("composer-attachment-chip"))
		expect(onClick).toHaveBeenCalledTimes(1)
	})

	it("renders inline mention chips inside chat messages and posts openMention on click", () => {
		render(<Mention text="See @/README.md for details" />)

		expect(screen.getByText("MD")).toBeInTheDocument()
		expect(screen.getByText("README.md")).toBeInTheDocument()

		fireEvent.click(screen.getByTestId("chat-mention-chip"))
		expect(vscode.postMessage).toHaveBeenCalledWith({ type: "openMention", text: "/README.md" })
	})

	it("renders Thumbnails with real filename or MIME fallback, click-to-open, and remove button when editable", () => {
		const setImages = vi.fn()
		const dataUrl = "data:image/png;base64,AAA"
		registerImageNames([dataUrl], ["architecture.png"])

		const { rerender } = render(<Thumbnails images={[dataUrl]} size={32} setImages={setImages} />)

		expect(screen.getByAltText("architecture.png")).toBeInTheDocument()
		fireEvent.click(screen.getByAltText("architecture.png"))
		expect(vscode.postMessage).toHaveBeenCalledWith({ type: "openImage", text: dataUrl })

		fireEvent.click(screen.getByTestId("remove-thumbnail-button"))
		expect(setImages).toHaveBeenCalledTimes(1)

		clearImageNameCacheForTests()
		rerender(<Thumbnails images={["data:image/webp;base64,BBB"]} size={32} setImages={setImages} />)
		expect(getImageDisplayName("data:image/webp;base64,BBB", 0)).toBe("image-1.webp")
		expect(screen.getByAltText("image-1.webp")).toBeInTheDocument()
	})
})
