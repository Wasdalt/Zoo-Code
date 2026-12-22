// npx vitest run core/task/__tests__/Task.retry-policy.spec.ts

import * as os from "os"
import * as path from "path"

import type { GlobalState, ProviderSettings } from "@roo-code/types"
import { providerIdentifiers } from "@roo-code/types/provider-identifiers"
import { TelemetryService } from "@roo-code/telemetry"

import type { ApiStreamChunk } from "../../../api/transform/stream"
import { Task } from "../Task"
import { ClineProvider } from "../../webview/ClineProvider"

const { mockSaveTaskMessages, mockSaveApiMessages } = vi.hoisted(() => ({
	mockSaveTaskMessages: vi.fn().mockResolvedValue(undefined),
	mockSaveApiMessages: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("delay", () => ({ __esModule: true, default: vi.fn().mockResolvedValue(undefined) }))
vi.mock("execa", () => ({ execa: vi.fn() }))
vi.mock("p-wait-for", () => ({ default: vi.fn().mockResolvedValue(undefined) }))

vi.mock("../../task-persistence", async (importOriginal) => {
	const mod = await importOriginal<typeof import("../../task-persistence")>()
	return {
		...mod,
		saveApiMessages: mockSaveApiMessages,
		saveTaskMessages: mockSaveTaskMessages,
		TaskHistoryStore: vi.fn().mockImplementation(function () {
			return {
				initialize: vi.fn().mockResolvedValue(undefined),
				dispose: vi.fn(),
				get: vi.fn(),
				getAll: vi.fn().mockReturnValue([]),
				upsert: vi.fn().mockResolvedValue([]),
				delete: vi.fn().mockResolvedValue(undefined),
				deleteMany: vi.fn().mockResolvedValue(undefined),
				reconcile: vi.fn().mockResolvedValue(undefined),
				initialized: Promise.resolve(),
			}
		}),
	}
})

vi.mock("../../mentions", () => ({
	parseMentions: vi
		.fn()
		.mockImplementation((text) =>
			Promise.resolve({ text: `processed: ${text}`, mode: undefined, contentBlocks: [] }),
		),
	openMention: vi.fn(),
	getLatestTerminalOutput: vi.fn(),
}))

vi.mock("../../../integrations/misc/extract-text", () => ({
	extractTextFromFile: vi.fn().mockResolvedValue(""),
}))

vi.mock("../../environment/getEnvironmentDetails", () => ({
	getEnvironmentDetails: vi.fn().mockResolvedValue(""),
}))

vi.mock("../../ignore/RooIgnoreController")

vi.mock("../../../utils/storage", () => ({
	getTaskDirectoryPath: vi
		.fn()
		.mockImplementation((base: string, id: string) => Promise.resolve(`${base}/tasks/${id}`)),
	getSettingsDirectoryPath: vi.fn().mockImplementation((base: string) => Promise.resolve(`${base}/settings`)),
}))

vi.mock("../../../utils/fs", () => ({
	fileExistsAtPath: vi.fn().mockReturnValue(false),
}))

vi.mock("../build-tools", () => ({
	buildNativeToolsArrayWithRestrictions: vi.fn().mockResolvedValue({
		tools: [],
		allowedFunctionNames: undefined,
	}),
}))

vi.mock("../../../services/code-index/code-index-manager-registry", () => ({
	CodeIndexManagerRegistry: {
		getOrCreate: vi.fn().mockReturnValue(undefined),
	},
}))

vi.mock("../../../i18n", () => ({
	t: (key: string) => key,
}))

function makeMockProvider() {
	return {
		log: vi.fn(),
		taskHistoryStore: { get: () => undefined },
		updateTaskHistory: vi.fn().mockResolvedValue([]),
		getState: vi.fn().mockResolvedValue({}),
		getMcpHub: vi.fn().mockReturnValue(undefined),
		getSkillsManager: vi.fn().mockReturnValue(undefined),
		postStateToWebviewWithoutTaskHistory: vi.fn().mockResolvedValue(undefined),
		flushPostStateToWebviewThrottled: vi.fn().mockResolvedValue(undefined),
		postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		postStateToWebview: vi.fn().mockResolvedValue(undefined),
		postStateToWebviewThrottled: vi.fn().mockResolvedValue(undefined),
		context: {
			globalStorageUri: { fsPath: path.join(os.tmpdir(), "test-storage-retry-policy") },
			globalState: {
				get: vi.fn().mockImplementation((_key: keyof GlobalState) => undefined),
				update: vi.fn().mockResolvedValue(undefined),
				keys: vi.fn().mockReturnValue([]),
			},
			workspaceState: {
				get: vi.fn().mockImplementation(() => undefined),
				update: vi.fn().mockResolvedValue(undefined),
				keys: vi.fn().mockReturnValue([]),
			},
			secrets: {
				get: vi.fn().mockResolvedValue(undefined),
				store: vi.fn().mockResolvedValue(undefined),
				delete: vi.fn().mockResolvedValue(undefined),
			},
			extensionUri: { fsPath: "/mock/extension" },
			extension: { packageJSON: { version: "1.0.0" } },
		},
	}
}

function makeFailingStream(error: unknown): AsyncGenerator<ApiStreamChunk> {
	return {
		// eslint-disable-next-line require-yield -- intentional error-only async source
		async *[Symbol.asyncIterator]() {
			throw error
		},
		async next() {
			throw error
		},
		async return() {
			return { done: true, value: undefined }
		},
		async throw(e: unknown) {
			throw e
		},
		async [Symbol.asyncDispose]() {},
	} as AsyncGenerator<ApiStreamChunk>
}

describe("Task API retry policy", () => {
	let mockApiConfig: ProviderSettings

	beforeEach(() => {
		vi.clearAllMocks()
		mockSaveTaskMessages.mockResolvedValue(undefined)

		if (!TelemetryService.hasInstance()) {
			TelemetryService.createInstance([])
		}

		mockApiConfig = {
			apiProvider: providerIdentifiers.anthropic,
			apiModelId: "claude-3-5-sonnet-20241022",
			apiKey: "test-api-key",
		}
	})

	it("asks user immediately on non-retryable 401 errors instead of auto-retrying", async () => {
		const mockProvider = makeMockProvider()
		mockProvider.getState = vi.fn().mockResolvedValue({
			apiConfiguration: mockApiConfig,
			autoApprovalEnabled: true,
			requestDelaySeconds: 3,
		})

		const task = new Task({
			provider: mockProvider as unknown as ClineProvider,
			apiConfiguration: mockApiConfig,
			task: "test task",
			startTask: false,
		})
		const access = task as unknown as {
			getSystemPrompt: () => Promise<string>
			backoffAndAnnounce: (retryAttempt: number, error: unknown) => Promise<void>
		}
		vi.spyOn(access, "getSystemPrompt").mockResolvedValue("mock system prompt")
		const backoffSpy = vi.spyOn(access, "backoffAndAnnounce")

		const authError = Object.assign(new Error("401 Unauthorized"), { status: 401 })
		vi.spyOn(task.api, "createMessage").mockImplementation(() => makeFailingStream(authError))
		const askSpy = vi.spyOn(task, "ask").mockResolvedValue({ response: "noButtonClicked" })

		await expect(task.attemptApiRequest(0).next()).rejects.toThrow("API request failed")
		expect(backoffSpy).not.toHaveBeenCalled()
		expect(askSpy).toHaveBeenCalledWith("api_req_failed", "401 Unauthorized")
	})

	it("stops auto-retrying after reaching max auto-retry attempts", async () => {
		const mockProvider = makeMockProvider()
		mockProvider.getState = vi.fn().mockResolvedValue({
			apiConfiguration: mockApiConfig,
			autoApprovalEnabled: true,
			requestDelaySeconds: 0,
		})

		const task = new Task({
			provider: mockProvider as unknown as ClineProvider,
			apiConfiguration: mockApiConfig,
			task: "test task",
			startTask: false,
		})
		const access = task as unknown as {
			getSystemPrompt: () => Promise<string>
			backoffAndAnnounce: (retryAttempt: number, error: unknown) => Promise<void>
		}
		vi.spyOn(access, "getSystemPrompt").mockResolvedValue("mock system prompt")
		const backoffSpy = vi.spyOn(access, "backoffAndAnnounce").mockResolvedValue(undefined)

		const transientError = new Error("terminated")
		vi.spyOn(task.api, "createMessage").mockImplementation(() => makeFailingStream(transientError))
		const askSpy = vi.spyOn(task, "ask").mockResolvedValue({ response: "noButtonClicked" })

		await expect(task.attemptApiRequest(0).next()).rejects.toThrow("API request failed")
		expect(backoffSpy).toHaveBeenCalledTimes(5)
		expect(askSpy).toHaveBeenCalledWith("api_req_failed", "terminated")
	})
})
