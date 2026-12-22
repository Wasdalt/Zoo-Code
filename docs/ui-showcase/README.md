# Zoo Code Fork (`Wasdalt/Zoo-Code`) — Before / After UI Showcase

Side-by-side comparison of **`upstream/main` (`Zoo-Code-Org/Zoo-Code`)** vs **`Wasdalt/Zoo-Code` (`ux-upgrade` / `main`)** rendered on synthetic demo data (`demo-app`, VS Code Dark Modern theme, no personal history or credentials).

---

## 1. Chat Feed, Step Grouping, Subagents, Status Bar & Prompt Navigator

- **Before (`upstream/main`):** separate ungrouped read/command/edit rows, no live `Worked for …` timeline collapsing, no inline `TodoChecklist`, no `SubagentGroupCard`, no `PromptNavigator`, and no composer status popover.
- **After (`ux-upgrade`):** `Worked for 9s · 3 steps` collapsible groups, merged `Files changed +11 -2` (`Review`), live `Task progress` checklist, inline `PlanCard` / `SubagentGroupCard` (with git worktree badges & summaries), `ComposerStatusBar` popover above the input, and `PromptNavigator` quick-jump list.

| Before (`upstream/main`)                                                              | After (`ux-upgrade`)                                                                                          |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| <img src="./before/01-chat-workflow-before.png" alt="Before chat feed" width="380" /> | <img src="./after/01-chat-workflow-after.png" alt="After chat workflow with ComposerStatusBar" width="380" /> |

**Prompt Navigator & Parallel Subagent Group (`After`):**

<img src="./after/01b-prompt-navigator-after.png" alt="Prompt Navigator and SubagentGroupCard" width="420" />

---

## 2. Rich `PlanCard` & Dedicated Preview Tab (`Copy` + `Source .md`)

- **Before (`upstream/main`):** standard markdown reply only; no `present_plan`, no target-mode badge, no interactive `widget` blocks, and no standalone preview tab.
- **After (`ux-upgrade`):** collapsible inline `PlanCard` (`PLANNING`, `-> code`, copy as markdown, open preview) plus full `MarkdownPreviewApp` tab rendering checklists, GitHub alerts (`[!TIP]`, `[!WARNING]`), Mermaid flowcharts, inline SVGs, interactive HTML/JS widgets, highlighted code blocks with copy button, tables, and KaTeX math.

| Before (`upstream/main`)                                                                  | After — Inline `PlanCard`                                                     | After — Preview Tab                                                                          |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| <img src="./before/02-plan-output-before.png" alt="Before markdown output" width="280" /> | <img src="./after/02-plan-card-after.png" alt="After PlanCard" width="280" /> | <img src="./after/02b-preview-tab-after.png" alt="After Markdown Preview Tab" width="320" /> |

---

## 3. Redesigned Composer, `+` Menu, Project Selector & Outside-Workspace Auto-Approve

- **Before (`upstream/main`):** basic bottom bar (`Mode`, `Profile`, `Model`, `3 auto-approved`), emoji mode icon, no `+` menu, no project/worktree selector, and no explicit warning/toggles when running without an open workspace.
- **After (`ux-upgrade`):** compact toolbar with `ProjectSelector` (`demo-app`), `+` menu (`Files`, `Folder`, `Mentions`, `Actions`, `Enhance prompt`, `Browser`, `Sandbox`, `Index status`), and `Auto-approve` showing explicit `Outside project: risky` guardrails (`Read`, `Write`, `Execute`, `Browser`).

| Before (`upstream/main`)                                                                         | After — `+` Menu & Toolbar                                                                  | After — `No project` Risk Guardrails                                                                           |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| <img src="./before/03-composer-before.png" alt="Before composer and auto-approve" width="290" /> | <img src="./after/03-composer-plus-after.png" alt="After composer plus menu" width="290" /> | <img src="./after/03b-autoapprove-outside-after.png" alt="After auto-approve outside workspace" width="290" /> |

---

## 4. Model & Profile Picker, Capabilities, Pinned Models & `Auto` Reasoning

- **Before (`upstream/main`):** no pinned profiles/models in the composer popover, no capability icons with hover details, and no adaptive per-request `Auto` reasoning level.
- **After (`ux-upgrade`):** pinned profiles and models right in the quick selector, vision/reasoning/cache capability badges with hover tooltips, shared `models.dev` catalog metadata, expanded provider support, and unified `Auto` per-request reasoning effort.

| Before (`upstream/main`)                                                                        | After — Quick Model & Profile Popover                                                                       | After — Provider & Model Settings                                                                |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| <img src="./before/04-models-profiles-before.png" alt="Before provider settings" width="310" /> | <img src="./after/04-model-popover-after.png" alt="After pinned profiles and models popover" width="280" /> | <img src="./after/04b-settings-providers-after.png" alt="After provider settings" width="310" /> |

---

## 5. Terminal Sandbox, Browser Automation (`Playwright`) & Unified Mode Icons

- **Before (`upstream/main`):** `Terminal` settings without OS sandboxing, no dedicated `Browser` automation settings section, and mixed emoji/Lucide mode icons.
- **After (`ux-upgrade`):** OS terminal sandbox (`bwrap` on Linux / `sandbox-exec` on macOS, writable paths & allowed hosts), Playwright `browser_action` settings (SSRF private-network blocking & credential/query redaction), and consistent Lucide mode icons across Settings and Composer.

| Before — Terminal (`upstream/main`)                                                              | After — Terminal OS Sandbox                                                                           | After — Playwright Browser Settings                                                          |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| <img src="./before/05-sandbox-settings-before.png" alt="Before terminal settings" width="300" /> | <img src="./after/05-sandbox-settings-after.png" alt="After terminal sandbox settings" width="300" /> | <img src="./after/06-browser-settings-after.png" alt="After browser settings" width="300" /> |

| Before — Prompts & Modes (`upstream/main`)                                                   | After — Unified Modes (`Lucide`)                                                         |
| -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| <img src="./before/06-prompts-modes-before.png" alt="Before prompts settings" width="360" /> | <img src="./after/07-modes-settings-after.png" alt="After modes settings" width="360" /> |
