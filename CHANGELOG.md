# 0.9.5 — Evidence-only attribution maintenance revision

- Retired active human-confirmation commands and ownership projection; retained historical assertions and storage compatibility.
- Use AI only / Multi-AI for fully attributed lines, Possible human–AI mix for partial coverage, and no label for wholly unknown text. Preserve explicit conflict and matched-edit unresolved notices.
- Recover matched insertion-only groups using exact editor offsets; ambiguous replacements remain conservative.
- 44/44 headless suites passed; native and live provider qualification pending.

---

# 0.9.5 — Human–AI co-evolution (milestone 1)

- Added a separate durable journal for verified AI transitions, including overwritten/deletion-only operations.
- Added developer-confirmed human spans, mixed human/AI markers and file-level contribution history.
- Extended bounded observation reconciliation, exact editor coordinates and transcript reuse. Retained the working 0.9.4 native hooks and existing features.
- 41/41 headless suites and SDK/production build passed; live editor and full release validation pending.

---

# 0.9.4 — Fine-grained live provenance

- Added bounded native Claude PreToolUse/PostToolUse checkpoints and failed-tool cleanup; recover supported verified changes when editor observations are insufficient.
- Track surviving observed-text spans with source-specific decorations and mixed/unknown provenance. Legacy history remains available.
- Retained the existing feature and integration surface. SDK/build and 39/39 headless suites passed; live verification pending.

---

# 0.9.3 — Fresh capture rebuild (milestone 1)

- Reworked Cursor insertion capture, added explicit native Claude hooks and corroborated successful transcript results.
- Added bounded observation reconciliation, per-file active capture guard, separate cross-source ownership, safer known runner refresh and combined setup.
- Added ordinary workspace file inventory with filters and native theme picker-only appearance settings.
- Preserved 0.9.2 extension identity, history and existing features. 36/36 headless suites and SDK/production build passed with uploaded dependencies; live editor validation pending.

---

# 0.9.2 — Publish All (development candidate)

- Added an independent Publish All action in Publish & Review. It previews all current annotations and full annotated-file changes, then commits if needed and atomically pushes the code branch and Review Capsule notes after explicit approval.
- Added Select all and Clear selection to the existing package workflow. Preserved selective publishing, GitHub PR comments, and the original capsule schema.
- Added safeguards for staged changes, stale previews, remote divergence, duplicate records, unresolved ranges, sensitive details and failed pushes. No automatic reset or force-push.
- Rewrote the README as a feature-oriented quick start and user guide. Retained the 0.9.1 README as a historical guide.

---

# 0.9.1 — Universal Attribution Update (candidate 1)

- Added experimental Cursor Agent/Tab replacement and Cline macOS/Linux hook adapters with bounded exact matching and ownership checks.
- Added supported Copilot snake_case event parsing and Codex add-only patch replay; retained older capture paths.
- Added typed selected/requested/completed-request/response/legacy model evidence, explicit turn and subagent boundaries, failed-request invalidation and additive annotation persistence.
- Updated model labels in Studio, Stats, sidebar and hover; old Git Capsule format retained.
- Added a new regression suite and expanded installer and persistence tests; all 34 headless suites passed in fallback environment.
- Full locked SDK compile, live agents, telemetry/checkpoint engine and additional integrations remain pending.

---

# 0.9.0 — Context, review and analytics (development candidate)

- Added grouped Review Center with filters and revision-linked inspection notes.
- Added filtered Stats dashboard and hotspot navigation, retaining classic stats.
- Added scoped manual VibeContext preparation and local receipts.
- Centralized provider config and adapter factory; preserved arbitrary metadata labels.
- Added five regression suites and cross-platform validation workflow.
- Full production build, live provider testing and dependency audit remain pending.

---

# 0.8.0 — Decision-aware AI code tracking (source candidate)

- Added VibeGuard decision lineage, multi-contribution links, optional rejected revision references, explicit review checkpoints, amendments, retirement, reactivation and local context preview/copy.
- Separated hook provider identities, model identifiers, event schemas, operation normalization and bounded multi-file update patch handling; strengthened session isolation and per-file event consumption.
- Added historical Git Capsule exploration, safer capsule validation, native Workflow Actions and contribution review navigation.
- Added searchable, theme-aware Decisions panel and active-file status indicator; retained legacy commands, settings, annotations, contracts and capsule schema.
- Added five headless suites including 230 synthetic attribution cases and a compatibility manifest. All 28 suites passed with local fallback dependencies; full production build and live integration remain pending.

---

# 0.7.0 — Change Contracts, Codex hook capture, and safer Git review (source candidate)

- Added **Change Contracts**, a workspace-local, explicitly approved record of literal and manual-review requirements associated with an existing AI contribution. Included review checkpoints, code-change reminders, and an opt-in context-handoff preview/copy flow. No automatic semantic verifier or external model call is claimed.
- Added a beta **OpenAI Codex project-hook adapter** (`.codex/hooks.json`) that preserves unrelated hooks and requires explicit Codex trust. Recorded model names come only from provider events; unsupported operations are not attributed.
- Added bounded **single-file apply_patch replay** to the deterministic multi-agent matching engine; shell and multi-file operations fail closed.
- Improved Git check diagnostics and added **exact, unique, developer-approved relinking** of one contiguous code range. Original annotation prompts and revision histories are preserved.
- Disabled Save Capsule when an existing HEAD check reports failures, and added a **human-readable Capsule Explorer** for local/fetched Git notes.
- Moved agent setup commands out of the legacy activation monolith; new contract logic, patch replay, Git relinking, and capsule presentation are independently testable modules.
- Existing annotation storage, all legacy behaviors, local history, Git note schema, and GitHub PR summary contract intentionally remain compatible.
- All available headless suites pass; a strict TS/webpack build, VSIX packaging, and live cross-agent tests still require dependency access and a full VS Code environment.

---

# 0.6.0 — Unified VS Code theme and clearer settings

- Unified Light Mode with VS Code's `workbench.colorTheme` user setting. Studio, Publish & Review, sidebar and annotation dialogs inherit the active theme. No auto-changing colors on extension activation.
- Added confirmation before a global light-theme switch, remembered the previous non-light theme for restoration, and added a shortcut to VS Code's native theme picker.
- Kept the existing marker/detection settings and surfaced two existing preferences: whether detected AI edits open the annotation form, and whether Local History / idle captures are enabled.
- Removed visible legacy SourceDoc branding in Settings and other user-facing messages; retained `sourcedoc` internal identifiers and stored state for compatibility.
- Preserved Git Capsules, GitHub PR publication, annotation capture and the existing data formats without changing the corresponding business logic.
- Added settings/theme tests, updated guides and a full source release.

## 0.5.0-preview.3 — Git sharing UI and onboarding (November 2026)

- Consolidated the old **Connect to Git** and new Git-sharing interface into one Share-tab panel with clear steps: save a capsule, optionally share Git notes, and optionally publish a GitHub PR comment.
- Preserved **Open VS Code Source Control** and **Link current HEAD reference** under **Other Git tools (optional)**, with a clear explanation that linking HEAD does not publish or verify anything.
- Removed the subtitle “Select the work, inspect evidence, then choose what to share.”
- Added disabled-state guidance and a step-by-step `GIT_INTEGRATION_README.md`, and corrected outdated release documentation.
- Left all underlying Git/PR operations, annotation capture, storage formats, command IDs, and data migration behavior unchanged. Expanded the Share-tab regression test to protect those original actions.

## 0.5.0-preview.2 — Opt-in GitHub PR Summaries (November 2026)

- Added **Publish to GitHub PR…** to Publish & Review → Share. The action uses a saved Review Capsule; developers preview and approve the exact Markdown comment before it is uploaded.
- GitHub PR checks require an open PR, matching HEAD commit, selected paths in the PR changed-file list, and a GitHub remote associated with either the PR head or base repository (including forks).
- Uses VS Code's GitHub sign-in on demand (`repo` OAuth scope) and GitHub issue comments API. It does not store credentials or edit the PR description.
- Publishing is idempotent: repeat publication keeps the same comment; updates only Vibe-It comments owned by the signed-in user; manually edited comments are never overwritten.
- PR comments include **only** the approved package title/purpose, review focus, file paths, and recorded metadata. Raw prompts and earlier code snapshots are never copied into the comment even if they exist in Git notes.
- Git notes sharing remains separate. Users choose when to push notes, and publication never stages, commits, or pushes source files.
- New offline tests cover URL/remote safety, authorization and permission errors, PR validation, fork PRs, commit mismatches, changed-file mismatches, preview-only behavior, create/update/retry, tamper detection, and UI message wiring.

## 0.5.0-preview.1 — Git Review Capsules (November 2026)

- Built on the full Vibe-It 0.4.0-preview.1 source without replacing annotation, prompt, history, or agent adapters.
- Opt-in Git Review Capsules in the existing Publish & Review Share tab.
- Strict committed-code range checks, explicit privacy preview, local Git notes storage, separate remote push/fetch/merge, and read-only teammate inspection.
- Never automatically commit source, push code, stage files, or upload raw prompts/revisions.
- Changed the visible product name to **Vibe-It**, leaving `sourcedoc.*` commands and stored `vibeit.*` keys in place for compatibility.

## 0.4.0-preview.1 — Opt-in multi-agent evidence adapters (November 2026)

- Added local-only, **opt-in** hook setup/status/removal commands for **GitHub Copilot (VS Code Copilot harness / compatible VS Code AI Chat sessions)**, **Gemini CLI**, and **OpenCode**. Existing Claude capture remains unchanged.
- Added a bounded, per-workspace private event stream and deterministic operation replay, requiring a same-session prompt and exact before/after file match before automatic attribution.
- Record the correct **agent**, and **model only when the provider provides it**. Prevent accidental cross-agent/session attribution, avoid duplicate consumed operations, and refuse ambiguous parallel matches.
- Corrected an earlier confidence label: log-text similarity does not prove an AI file edit, so that path is now `inferred-by-correlation` rather than `verified-by-adapter`.
- Added safe, idempotent per-provider setup, Gemini settings backups, preservation of unrelated existing hooks, and refusal to overwrite or delete customized OpenCode plugins.
- Kept all existing Annotation Studio, prompt history, revision comparisons, Local History, Publish & Review, note and review status, Claude capture, and study export paths.
- Added 13 multi-agent headless capture cases plus installer/cleanup regression coverage; all previous headless suites remain available. **Live agent-host testing is not yet performed**; unsupported tools/legacy chat/remote edits remain unattributed.
- See `Vibe-It-MULTI-AGENT-CAPTURE-GUIDE.md` for exact scope, privacy and compatibility limits.

## 0.3.1-preview.1 — Choose any two revisions in Studio (local-first)

- Added a two-sided revision picker in **Evolution**. Compare original capture, any saved annotation revision, or current tracked code against each other using VS Code's native diff viewer. Both selected endpoints are immutable snapshots for the duration of the comparison.
- Added a two-sided checkpoint picker in **Local history**. Compare any two retained file snapshots, or a checkpoint with the current file, without Git.
- Added a **Swap sides** action, validation for identical/stale selections, and clear labels distinguishing tracked annotations from the current file.
- Preserved every previous one-click **Compare with current**, **Diff vs current**, and **Diff vs prior** action, and added a Story shortcut to the expanded comparison view.
- Fixed empty snapshots being displayed as unavailable. Diff snapshots now retain the source file extension so syntax-aware rendering can work in VS Code.
- Added pure comparison tests, mocked Studio message-handler tests, and a browser-driven UI interaction check. All pre-existing headless capture/range/prompt/history/publish tests passed.
- No changes to capture, attribution, storage, snapshot restoration, review, Publish & Review, or export logic. Full live VS Code/Claude integration remains unverified.

## 0.3.0-preview.1 — Publish & Review (local-first)

- Added a separate **Publish & Review** editor window; Studio and all previous tracking features remain available.
- Added developer-curated Review Packages linking existing annotation IDs, purpose, constraints and recorded content hashes. No automatic attribution of unrelated Git changes.
- Added a three-step Prepare → Check → Share workflow with VS Code theme and accessible controls.
- Added conservative evidence checks for stale selections, uncertain attribution/ranges, unresolved review work and passing-task snapshots (task coverage not established).
- Added optional **read-only** local Git branch/HEAD/working-tree context and developer-confirmed local commit association. No Git commands that modify repositories, and no upload/push.
- Added privacy-first Markdown summaries and a one-click **Copy summary for PR** action; raw prompts require a separate detailed-export choice and confirmation.
- Added serialized, workspace-local package persistence and explicit baseline refresh so title edits cannot erase staleness warnings.
- Added headless Review Package tests, HCI rationale and manual acceptance checklist.
- Known limit: No live VS Code host or Claude-agent end-to-end validation in this build environment.

## 0.2.4-preview.1 — Claude prompt linkage and revision attribution

- Fixes missing prompt attribution for many Claude follow-up edits inside existing annotations by replaying bounded sequences of exact tool operations.
- Retains all associated operation prompts per captured burst; Studio shows them individually and allows copying each.
- Retries late transcript availability and prevents duplicate version snapshots when an unknown edit is subsequently matched.
- Reconciles disk-only external file changes before attributing source, including deletion-only changes.
- Adds user-confirmed prompt linkage for genuinely unknown revisions (not misrepresented as an automatically captured Claude operation).
- Preserves developer notes across AI revisions; fixes misleading inherited prompts in unknown-revision exports.
- Adds targeted prompt-lineage and provenance regression tests.

## 0.2.2-preview.1 — Claude follow-up capture regression fix

- Watch edits to already-existing and already-annotated files, not just newly created files.
- Handle empty-file creation, later external writes, file reopening, and delayed editor synchronization.
- Use deterministic operation replay to avoid attributing unmatched human changes to Claude.
- Include small edits in evidence matching and correct skipped-edit batch line offsets.
- Prevent unknown-editor revision timer from racing verified agent attribution.
- Add Vibe-It capture diagnostics command and 19 targeted headless regression scenarios.
- Preserve all Studio, Local History, prompt lineage, review, study and export functionality from 0.2.1.

**Not validated in a real Claude Code + VS Code session in this environment.** See `Vibe-It-CAPTURE-REGRESSION-GUIDE.md`.

# 0.2.1-preview.1 — Per-revision Prompt Lineage (November 2026)

- Made all stored per-revision prompts visible in Studio, paired with the exact captured code change.
- Added prompt-history search, prompt copy, native revision comparisons, and direct Story/Evolution links.
- Added project-wide searching of historical prompts, not just latest annotation metadata.
- Prevented unattributed editor edits from displaying inherited AI prompts as fresh instructions.
- Retained adapter operation IDs when present; preserved legacy data and existing Local History behavior.
- Added prompt-lineage headless tests and documentation.

# Changelog

## 0.2.0-preview.1 — Local History Studio (November 2026)

- Added automatic local source-file checkpoints on open, idle edit, save, and external file change.
- Added compressed SHA-256 content-addressed snapshot storage, deduplication, bounded history, integrity checks, safe index persistence, and periodic object cleanup.
- Added the **Local history** workspace in Annotation Studio with file search, two native diff actions, named restore points, and explicit safe restore.
- Added named, bounded project checkpoint sets (per-file snapshots; not atomic project rollback).
- Linked history entries to related AI annotations when known, without guessing who made file edits.
- Added history migration on VS Code file and directory renames and migration of existing annotation file URIs.
- Added a deletion workflow for selected file history and all checkpoints in the workspace.
- Added private-history settings and headless tests (unit and integration-style).
- Kept all legacy commands, existing annotation storage, study logging, and existing extension features intact.

**Safety limitations:** Automatic restore of annotated files is blocked; Git-native history, cross-machine sync, and real runtime agent verification remain future work. The extension-host test suite could not run in this environment.

---

# Change Log

All notable changes to the "sourcedoc" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [Unreleased]

- Initial release
## Multi-range annotation fix

- Added unlimited disjoint line ranges to a single annotation.
- Automatic Claude/VS Code Chat capture now keeps separate edit regions instead of expanding one range across unrelated code.
- Added Add another range / Remove controls to the annotation modal.
- Preserved backward compatibility with all previously stored single-range annotations.
- Updated decorations, statistics, export data, persistence, and edit tracking for multi-range annotations.


## 0.9.5 ownership maintenance candidate (same manifest version)

- Use exact observed spans rather than whole-file line ranges for capture eligibility.
- Distinguish human-confirmed, multi-AI, unknown and unresolved matched edits.
- Add bounded recent-edit human confirmation and conservative same-source continuity.
- Strengthen matching, model evidence reconciliation and stale ownership protection.
- Add controlled regression tests; native qualification remains pending.
