// npx vitest run __tests__/single-open-invariant.spec.ts

import { describe, it, expect, vi, beforeEach } from "vitest"
import { type OutputChannel } from "vscode"
import { ClineProvider } from "../core/webview/ClineProvider"
import { TaskRegistry } from "../core/task/TaskRegistry"
import { TaskScheduler } from "../core/task/TaskScheduler"
import { type Task } from "../core/task/Task"
import { API } from "../extension/api"
import * as ProfileValidatorMod from "../shared/ProfileValidator"
import { providerIdentifiers } from "@roo-code/types/provider-identifiers"
import { makeClineProviderFactory } from "../test-utils/provider"

type PrivateClineProviderMethods = {
	createTask: (
		this: unknown,
		text?: string,
		images?: string[],
		parentTask?: Task,
		options?: Parameters<ClineProvider["createTask"]>[3],
	) => ReturnType<ClineProvider["createTask"]>
	createTaskWithHistoryItem: (
		this: unknown,
		...args: Parameters<ClineProvider["createTaskWithHistoryItem"]>
	) => ReturnType<ClineProvider["createTaskWithHistoryItem"]>
	evictCurrentTask: (this: unknown) => ReturnType<ClineProvider["evictCurrentTask"]>
}

const privateClineProvider = ClineProvider.prototype as unknown as PrivateClineProviderMethods

// Mock Task class used by ClineProvider to avoid heavy startup
vi.mock("../core/task/Task", () => {
	class TaskStub {
		public taskId: string
		public instanceId = "inst"
		public parentTask?: unknown
		public apiConfiguration: unknown
		public rootTask?: unknown
		public abort = false
		public abandoned = false
		public abortTask = vi.fn().mockResolvedValue(undefined)
		constructor(opts: {
			historyItem?: { id: string }
			parentTask?: unknown
			apiConfiguration?: unknown
			onCreated?: (t: TaskStub) => void
		}) {
			this.taskId = opts.historyItem?.id ?? `task-${Math.random().toString(36).slice(2, 8)}`
			this.parentTask = opts.parentTask
			this.apiConfiguration = opts.apiConfiguration ?? { apiProvider: providerIdentifiers.anthropic }
			opts.onCreated?.(this)
		}
		start() {}
		run() {
			return Promise.resolve()
		}
		on() {}
		off() {}
		emit() {}
	}
	return { Task: TaskStub }
})

describe("Single-open-task invariant", () => {
	beforeEach(() => {
		vi.restoreAllMocks()
	})

	it("User-initiated create: keeps existing session open in background when creating new", async () => {
		// Allow profile
		vi.spyOn(ProfileValidatorMod.ProfileValidator, "isProfileAllowed").mockReturnValue(true)

		const removeClineFromStack = vi.fn().mockResolvedValue(undefined)
		const addClineToStack = vi.fn().mockResolvedValue(undefined)
		const schedulespy = vi.fn().mockResolvedValue(undefined)

		const existingTask = { taskId: "existing-1", abort: false, abandoned: false }
		const registry = new TaskRegistry()
		registry.push(existingTask as unknown as Task)
		const provider = {
			taskRegistry: registry,
			taskScheduler: { schedule: schedulespy },
			getCurrentTask: vi.fn(() => existingTask),
			taskHistoryStore: { get: vi.fn(() => undefined) },
			markDelegatedChildInterrupted: vi.fn().mockResolvedValue(undefined),
			get evictCurrentTask() {
				return privateClineProvider.evictCurrentTask.bind(this)
			},
			setValues: vi.fn(),
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.anthropic, consecutiveMistakeLimit: 0 },
				organizationAllowList: "*",
				enableCheckpoints: true,
				checkpointTimeout: 60,
				cloudUserInfo: null,
			}),
			removeClineFromStack,
			addClineToStack,
			setProviderProfile: vi.fn(),
			log: vi.fn(),
			getStateToPostToWebview: vi.fn(),
			providerSettingsManager: { getModeConfigId: vi.fn(), listConfig: vi.fn() },
			customModesManager: { getCustomModes: vi.fn().mockResolvedValue([]) },
			taskCreationCallback: vi.fn(),
			contextProxy: {
				extensionUri: {},
				setValue: vi.fn(),
				getValue: vi.fn(),
				setProviderSettings: vi.fn(),
				getProviderSettings: vi.fn(() => ({})),
			},
		} as unknown as ClineProvider

		await privateClineProvider.createTask.call(provider, "New task")

		expect(removeClineFromStack).not.toHaveBeenCalled()
		expect(addClineToStack).toHaveBeenCalledTimes(1)
		expect(schedulespy).toHaveBeenCalledTimes(1)
	})

	it("Subtask create: keeps existing task open when parentTask is provided", async () => {
		vi.spyOn(ProfileValidatorMod.ProfileValidator, "isProfileAllowed").mockReturnValue(true)

		const removeClineFromStack = vi.fn().mockResolvedValue(undefined)
		const addClineToStack = vi.fn().mockResolvedValue(undefined)
		const parentTask = { taskId: "parent-1", abort: false, abandoned: false }
		const registry2 = new TaskRegistry()
		registry2.push(parentTask as unknown as Task)

		const provider = {
			taskRegistry: registry2,
			taskScheduler: new TaskScheduler(),
			setValues: vi.fn(),
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.anthropic, consecutiveMistakeLimit: 0 },
				organizationAllowList: "*",
				enableCheckpoints: true,
				checkpointTimeout: 60,
				cloudUserInfo: null,
			}),
			removeClineFromStack,
			addClineToStack,
			setProviderProfile: vi.fn(),
			log: vi.fn(),
			getStateToPostToWebview: vi.fn(),
			providerSettingsManager: { getModeConfigId: vi.fn(), listConfig: vi.fn() },
			customModesManager: { getCustomModes: vi.fn().mockResolvedValue([]) },
			taskCreationCallback: vi.fn(),
			contextProxy: {
				extensionUri: {},
				setValue: vi.fn(),
				getValue: vi.fn(),
				setProviderSettings: vi.fn(),
				getProviderSettings: vi.fn(() => ({})),
			},
		} as unknown as ClineProvider

		await privateClineProvider.createTask.call(provider, "Subtask", undefined, parentTask as unknown as Task)

		expect(removeClineFromStack).not.toHaveBeenCalled()
		expect(addClineToStack).toHaveBeenCalledTimes(1)
	})

	it("History resume keeps unrelated open sessions intact and replaces only an existing instance of the same task", async () => {
		const removeTaskById = vi.fn().mockResolvedValue(undefined)
		const addClineToStack = vi.fn().mockResolvedValue(undefined)
		const updateGlobalState = vi.fn().mockResolvedValue(undefined)
		const schedulespy = vi.fn().mockResolvedValue(undefined)

		const unrelatedTask = { taskId: "other-1", abort: false, abandoned: false }
		const bgExisting = { taskId: "hist-1", abort: false, abandoned: false }
		const registry = new TaskRegistry()
		registry.push(bgExisting as unknown as Task)
		registry.push(unrelatedTask as unknown as Task)

		const provider = {
			getCurrentTask: vi.fn(() => unrelatedTask),
			taskRegistry: registry,
			taskHistoryStore: { get: vi.fn(() => undefined) },
			removeTaskById,
			addClineToStack,
			updateGlobalState,
			log: vi.fn(),
			customModesManager: { getCustomModes: vi.fn().mockResolvedValue([]) },
			providerSettingsManager: {
				getModeConfigId: vi.fn().mockResolvedValue(undefined),
				listConfig: vi.fn().mockResolvedValue([]),
			},
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.anthropic, consecutiveMistakeLimit: 0 },
				enableCheckpoints: true,
				checkpointTimeout: 60,
				experiments: {},
				cloudUserInfo: null,
				taskSyncEnabled: false,
			}),
			// Methods used by createTaskWithHistoryItem for pending edit cleanup
			getPendingEditOperation: vi.fn().mockReturnValue(undefined),
			clearPendingEditOperation: vi.fn(),
			taskScheduler: { schedule: schedulespy },
			context: { extension: { packageJSON: {} }, globalStorageUri: { fsPath: "/tmp" } },
			contextProxy: {
				extensionUri: {},
				getValue: vi.fn(),
				setValue: vi.fn(),
				setProviderSettings: vi.fn(),
				getProviderSettings: vi.fn(() => ({})),
			},
			postStateToWebview: vi.fn(),
		} as unknown as ClineProvider

		const historyItem = {
			id: "hist-1",
			number: 1,
			ts: Date.now(),
			task: "Task",
			tokensIn: 0,
			tokensOut: 0,
			totalCost: 0,
			workspace: "/tmp",
		}

		const task = await privateClineProvider.createTaskWithHistoryItem.call(provider, historyItem)
		expect(task).toBeTruthy()
		expect(removeTaskById).toHaveBeenCalledWith("hist-1")
		expect(removeTaskById).toHaveBeenCalledTimes(1)
		expect(addClineToStack).toHaveBeenCalledTimes(1)
		expect(schedulespy).toHaveBeenCalledTimes(1)
	})

	it("History resume path wires scheduler in rehydrating (in-place) case", async () => {
		const schedulespy = vi.fn().mockResolvedValue(undefined)
		const removeClineFromStack = vi.fn().mockResolvedValue(undefined)
		const historyId = "hist-rehydrate-1"

		const existingTask = {
			taskId: historyId,
			instanceId: "old-inst",
			abort: false,
			abandoned: false,
			abortTask: vi.fn().mockResolvedValue(undefined),
			emit: vi.fn(),
		}

		const registry = new TaskRegistry()
		registry.push(existingTask as unknown as Task)

		const provider = {
			getCurrentTask: vi.fn(() => existingTask),
			taskRegistry: registry,
			taskHistoryStore: { get: vi.fn(() => undefined) },
			markDelegatedChildInterrupted: vi.fn().mockResolvedValue(undefined),
			get evictCurrentTask() {
				return privateClineProvider.evictCurrentTask.bind(this)
			},
			removeClineFromStack,
			addClineToStack: vi.fn().mockResolvedValue(undefined),
			log: vi.fn(),
			customModesManager: { getCustomModes: vi.fn().mockResolvedValue([]) },
			providerSettingsManager: {
				getModeConfigId: vi.fn().mockResolvedValue(undefined),
				listConfig: vi.fn().mockResolvedValue([]),
			},
			getState: vi.fn().mockResolvedValue({
				apiConfiguration: { apiProvider: providerIdentifiers.anthropic, consecutiveMistakeLimit: 0 },
				enableCheckpoints: true,
				checkpointTimeout: 60,
				experiments: {},
				cloudUserInfo: null,
				taskSyncEnabled: false,
			}),
			getPendingEditOperation: vi.fn().mockReturnValue(undefined),
			clearPendingEditOperation: vi.fn(),
			taskScheduler: { schedule: schedulespy },
			taskEventListeners: new WeakMap(),
			performPreparationTasks: vi.fn().mockResolvedValue(undefined),
			context: { extension: { packageJSON: {} }, globalStorageUri: { fsPath: "/tmp" } },
			contextProxy: {
				extensionUri: {},
				getValue: vi.fn(),
				setValue: vi.fn(),
				setProviderSettings: vi.fn(),
				getProviderSettings: vi.fn(() => ({})),
			},
			postStateToWebview: vi.fn(),
		} as unknown as ClineProvider

		const historyItem = {
			id: historyId,
			number: 1,
			ts: Date.now(),
			task: "Task",
			tokensIn: 0,
			tokensOut: 0,
			totalCost: 0,
			workspace: "/tmp",
		}

		await privateClineProvider.createTaskWithHistoryItem.call(provider, historyItem)

		expect(schedulespy).toHaveBeenCalledTimes(1)
		// evictCurrentTask must NOT have been called — in-place replace, no stack pop
		expect(removeClineFromStack).not.toHaveBeenCalled()
	})

	it("serializes concurrent history resumes before mutating the task registry", async () => {
		let releaseFirstResume!: () => void
		const firstResumeGate = new Promise<void>((resolve) => {
			releaseFirstResume = resolve
		})
		const registry = new TaskRegistry()
		const schedulespy = vi.fn().mockResolvedValue(undefined)
		const statePayload = {
			apiConfiguration: { apiProvider: providerIdentifiers.anthropic, consecutiveMistakeLimit: 0 },
			enableCheckpoints: true,
			checkpointTimeout: 60,
			experiments: {},
			cloudUserInfo: null,
			taskSyncEnabled: false,
		}
		const getState = vi.fn().mockImplementation(async () => {
			if (getState.mock.calls.length === 1) {
				await firstResumeGate
			}
			return statePayload
		})

		const provider = {
			historyTaskCreationQueue: Promise.resolve(),
			getCurrentTask: vi.fn(() => registry.current),
			taskRegistry: registry,
			taskHistoryStore: { get: vi.fn(() => undefined) },
			removeTaskById: vi.fn().mockResolvedValue(undefined),
			addClineToStack: vi.fn().mockImplementation(async (task: Task) => registry.push(task)),
			log: vi.fn(),
			customModesManager: { getCustomModes: vi.fn().mockResolvedValue([]) },
			providerSettingsManager: {
				getModeConfigId: vi.fn().mockResolvedValue(undefined),
				listConfig: vi.fn().mockResolvedValue([]),
			},
			getState,
			getPendingEditOperation: vi.fn().mockReturnValue(undefined),
			clearPendingEditOperation: vi.fn(),
			taskScheduler: { schedule: schedulespy },
			taskEventListeners: new WeakMap(),
			performPreparationTasks: vi.fn().mockResolvedValue(undefined),
			context: { extension: { packageJSON: {} }, globalStorageUri: { fsPath: "/tmp" } },
			contextProxy: {
				extensionUri: {},
				getValue: vi.fn(),
				setValue: vi.fn(),
				setProviderSettings: vi.fn(),
				getProviderSettings: vi.fn(() => ({})),
			},
			postStateToWebview: vi.fn(),
		} as unknown as ClineProvider

		const historyItem = {
			id: "hist-concurrent-1",
			number: 1,
			ts: Date.now(),
			task: "Task",
			tokensIn: 0,
			tokensOut: 0,
			totalCost: 0,
			workspace: "/tmp",
		}

		const firstResume = privateClineProvider.createTaskWithHistoryItem.call(provider, historyItem)
		const secondResume = privateClineProvider.createTaskWithHistoryItem.call(provider, historyItem)

		await vi.waitFor(() => expect(getState).toHaveBeenCalledTimes(1))
		expect(provider.addClineToStack).not.toHaveBeenCalled()

		releaseFirstResume()
		const [firstTask, secondTask] = await Promise.all([firstResume, secondResume])

		expect(firstTask).not.toBe(secondTask)
		expect(firstTask.abortTask).toHaveBeenCalledWith(true)
		expect(registry.taskIds).toEqual([historyItem.id])
		expect(registry.current).toBe(secondTask)
		expect(schedulespy).toHaveBeenCalledTimes(2)
	})

	it("switches live session tabs instantly in showTaskWithId and supports openNewSessionTab/closeSessionTab", async () => {
		const task1 = {
			taskId: "t1",
			instanceId: "i1",
			abort: false,
			abandoned: false,
			clineMessages: [],
			emit: vi.fn(),
			abortTask: vi.fn().mockResolvedValue(undefined),
		} as unknown as Task
		const task2 = {
			taskId: "t2",
			instanceId: "i2",
			abort: false,
			abandoned: false,
			clineMessages: [],
			emit: vi.fn(),
			abortTask: vi.fn().mockResolvedValue(undefined),
		} as unknown as Task
		const registry = new TaskRegistry()
		registry.push(task1)
		registry.push(task2)

		const createTaskWithHistoryItem = vi.fn()
		const postStateToWebviewWithoutTaskHistory = vi.fn().mockResolvedValue(undefined)
		const postStateToWebview = vi.fn().mockResolvedValue(undefined)
		const provider = {
			taskRegistry: registry,
			taskHistoryStore: { get: vi.fn(() => undefined) },
			sessionStatusByTaskId: new Map(),
			unreadSessionTaskIds: new Set(["t1"]),
			isDraftSessionTabOpen: false,
			taskEventListeners: new WeakMap(),
			_postStateToWebviewThrottled: { cancel: vi.fn() },
			getCurrentTask: () => registry.current,
			updateActiveTaskContext: vi.fn(),
			diagnosticsRecorder: { record: vi.fn() },
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
			postStateToWebviewWithoutTaskHistory,
			postStateToWebview,
			get postTabSwitchStateToWebview() {
				return (
					ClineProvider.prototype as unknown as { postTabSwitchStateToWebview: () => Promise<void> }
				).postTabSwitchStateToWebview.bind(this)
			},
			createTaskWithHistoryItem,
			get showTaskWithId() {
				return ClineProvider.prototype.showTaskWithId.bind(this)
			},
			get switchSessionTab() {
				return ClineProvider.prototype.switchSessionTab.bind(this)
			},
			get openNewSessionTab() {
				return ClineProvider.prototype.openNewSessionTab.bind(this)
			},
			get closeSessionTab() {
				return ClineProvider.prototype.closeSessionTab.bind(this)
			},
			get removeTaskById() {
				return ClineProvider.prototype.removeTaskById.bind(this)
			},
		} as unknown as ClineProvider

		await provider.showTaskWithId("t1")
		expect(createTaskWithHistoryItem).not.toHaveBeenCalled()
		expect(registry.current).toBe(task1)
		expect(task2.emit).toHaveBeenCalledWith("taskUnfocused")
		expect(task1.emit).toHaveBeenCalledWith("taskFocused")
		expect(postStateToWebviewWithoutTaskHistory).toHaveBeenCalledTimes(1)
		expect(postStateToWebview).not.toHaveBeenCalled()

		await provider.openNewSessionTab()
		expect(registry.current).toBeUndefined()
		expect(registry.taskIds).toEqual(["t1", "t2"])
		expect(postStateToWebviewWithoutTaskHistory).toHaveBeenCalledTimes(2)
		expect(postStateToWebview).not.toHaveBeenCalled()

		await provider.closeSessionTab("t2")
		expect(registry.taskIds).toEqual(["t1"])
		expect(task2.abortTask).toHaveBeenCalledWith(true)
		expect(postStateToWebviewWithoutTaskHistory).toHaveBeenCalledTimes(3)
		expect(postStateToWebview).not.toHaveBeenCalled()
	})

	it("IPC StartNewTask path closes current before new task", async () => {
		const removeClineFromStack = vi.fn().mockResolvedValue(undefined)
		const createTask = vi.fn().mockResolvedValue({ taskId: "ipc-1" })
		const provider = {
			context: {} as unknown,
			getCurrentTask: vi.fn(() => undefined),
			taskHistoryStore: { get: vi.fn(() => undefined) },
			markDelegatedChildInterrupted: vi.fn().mockResolvedValue(undefined),
			get evictCurrentTask() {
				return privateClineProvider.evictCurrentTask.bind(this)
			},
			removeClineFromStack,
			postStateToWebview: vi.fn(),
			postMessageToWebview: vi.fn(),
			createTask,
			getValues: vi.fn(() => ({})),
			providerSettingsManager: { saveConfig: vi.fn() },
			on: vi.fn((ev: unknown, _cb: unknown) => {
				if (ev === "taskCreated") {
					// no-op for this test
				}
				return provider
			}),
		} as unknown as ClineProvider

		const output = { appendLine: vi.fn() } as unknown as OutputChannel
		const api = new API(output, provider, makeClineProviderFactory(), undefined, false)

		const taskId = await api.startNewTask({
			configuration: {},
			text: "hello",
			images: undefined,
			newTab: false,
		})

		expect(taskId).toBe("ipc-1")
		expect(removeClineFromStack).toHaveBeenCalledTimes(1)
		expect(createTask).toHaveBeenCalled()
		// API tasks have no reachable hard stop, so the soft repetition tier
		// must be disabled rather than soft-blocking forever.
		expect(createTask).toHaveBeenCalledWith(
			"hello",
			undefined,
			undefined,
			expect.objectContaining({ consecutiveMistakeLimit: Number.MAX_SAFE_INTEGER, toolRepetitionSoftLimit: 0 }),
			{},
		)
	})
})
