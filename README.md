# Vibe-It

**Understand AI-written code long after the chat ends.**

Vibe-It is a local-first Visual Studio Code extension for developers who work with AI coding agents. It keeps the history of individual code contributions beside the code itself, so you can see where a change came from and how it evolved. Record decisions you want to preserve, revisit them when the implementation changes, and share the relevant history with your team.

Unlike a simple AI-line counter, Vibe-It lets you inspect the work behind a contribution. You can use it before committing code, even in a project without Git.

> **Version 0.9.5 — evidence-only attribution maintenance revision.** AI spans are tracked automatically when supported evidence matches. Partially attributed lines display Possible human–AI mix; unknown text is not human credit. Human confirmation is retired from the live workflow. See [current setup, semantics and validation](docs/guides/attribution.md).

[Quick start](#quick-start) · [Features](#what-you-can-do) · [AI integrations](#ai-integrations) · [Git sharing](#share-with-your-team) · [Research](#for-researchers) · [Privacy](#privacy-and-limits)

## What you can do

| Feature | Why it matters |
| --- | --- |
| **Code annotations** | See recorded AI contributions in the editor. Inspect the available source, model information, and linked prompt on hover. |
| **Annotation Studio** | Explore the history of a contribution without leaving VS Code. |
| **Prompt Archive** | Recover earlier prompts linked to the recorded code and its revisions. |
| **Evolution** | Compare any two retained versions of a contribution in a read-only editor. |
| **FixTrail** | Record why you made a correction. |
| **Local History** | Compare or restore saved whole-file checkpoints, even without Git. |
| **Change Contracts** | Keep explicit requirements beside code. Check required or forbidden text and flag requirements for manual review. |
| **VibeGuard** | Record developer-approved decisions, rejected approaches, and rationale. Revisit a decision when its linked implementation changes. |
| **VibeContext** | Prepare relevant reviewed decisions for a later AI task. Inspect the context before copying it. |
| **Context Receipts** | See what was prepared or copied and which decision versions were selected. |
| **Review Queue** | Find related contribution, contract, and decision concerns in one place. Inspect a specific revision and record your review. |
| **Stats** | Explore retained contribution activity, source/model information, revision counts, and files needing attention. |
| **Publish & Review** | Prepare a local handoff, share selected annotations, or commit and push all current annotations with one approved action. |
| **Review Capsules** | Attach selected records to a Git commit and browse shared or historical capsules. |
| **Exports** | Save annotation data and review summaries. Existing PDF export and classic chart preferences remain available. |

## Quick start

### 1. Build the extension

You need VS Code 1.110 or later, Node.js 22, npm access, and Git if you want to share annotations. Clone this repository (or extract its source ZIP) into a new folder. Open that folder itself in VS Code. Keep your previous installation and back up VS Code workspace storage before upgrading.

Open a terminal in the extracted folder:

```sh
npm ci
npm run compile-tests
npm run compile
npm run test:headless
npm run lint
npm run package
npm audit --omit=dev
```

Stop if a command fails. The headless test runner is useful but does not replace the TypeScript and production build checks.

After the checks pass, open the project in VS Code and press `F5`. This opens an Extension Development Host. Start with a disposable workspace.

To install in your regular VS Code after local validation:

```sh
npm run vsix
```

Open Extensions → `…` → **Install from VSIX** and select the generated file. This source repository does not include a prebuilt VSIX or claim a Marketplace listing. The `sourcedoc` internal identifier is intentionally retained for compatibility with existing settings and storage.

### 2. Open Vibe-It

Click the Vibe-It icon in the activity bar. You can also open the Command Palette (`Ctrl+Shift+P` on Windows/Linux, `Cmd+Shift+P` on macOS) and run **Vibe-It: Open Workflow Actions**.

To annotate code yourself, select the code and run **Vibe-It: Annotate Selected Code**. Enter the source information you know. Manual labels remain distinct from automatically matched evidence.

### 3. Connect your coding agent

Open a trusted local project folder. Run **Vibe-It: Set Up Multi-Agent Capture**, choose an agent, and review the configuration notice before approving it. Restart the agent or editor. For Codex, use `/hooks` to review and trust the updated hooks.

Ask the agent to make a small change. Run **Vibe-It: Show Multi-Agent Capture Status**, then open Studio to inspect the resulting contribution. Check a manual edit separately. Installing a hook does not establish that it is recording edits.

For an existing setup, run setup again after upgrading if you need to refresh the hook runner. Remove hooks through **Vibe-It: Remove Multi-Agent Capture**. Existing local records remain.

## AI integrations

| Application | Capture path | Current limits |
| --- | --- | --- |
| Claude Code | Transcript reader and experimental native project hooks | Correlation-based evidence and supported verified file checkpoints; live qualification remains pending. |
| OpenAI Codex | Project hooks | Explicit writes, supported replacements, bounded update-only and add-only patches. |
| GitHub Copilot / VS Code AI Chat | Supported Copilot hook formats | Model information may be unavailable. Not all chat or completion modes are covered. |
| Gemini CLI | Project hooks | Reported request model is not necessarily the response model. |
| OpenCode | Local plugin | Existing reported model labels; no new upstream model resolver. |
| Cursor | Experimental Agent and Tab hooks | Separate editor; limited to supported exact replacements and bounded insertion matching. Live qualification remains pending. |
| Cline | Experimental workspace hooks | macOS/Linux only. Windows setup is refused; exact model identification is not established. |

New model identifiers from a compatible provider are accepted without a fixed list of model names. A new application or changed event format still needs a tested adapter.

Automatic attribution is not universal. The newer capture paths replay supported operations against observed code changes and reject ambiguous matches. The older Claude path uses a separate mechanism. An unknown source does not mean the edit was made by a human. A requested or selected model does not prove which backend produced a response.

Read the [attribution guide](docs/guides/attribution.md) for current semantics and live qualification, and the [provider integration guide](docs/architecture/PROVIDER-INTEGRATION.md) for implementation details.

## Follow the history of your code

Select an annotation and open **Annotation Studio**. Its prompt and revision views help you recover the context of a change. In **Evolution**, choose the two versions you want to compare. The comparison does not modify your working file.

Use **FixTrail** to record a correction. If a large rewrite makes the current location uncertain, repair the annotation in Studio rather than attaching its history to a guessed code range.

**Local History** is separate from contribution history. It retains bounded whole-file checkpoints and offers comparison and restore actions. Configure history retention or disable automatic checkpoints in Settings.

### Keep decisions visible as code changes

Suppose an agent adds automatic payment retries. You decide that a retry must require an idempotency key. Open **Vibe-It: Remember a Development Decision** and link the decision to the payment code. Add your rationale if it will help during a later review.

When the linked code changes, VibeGuard can mark the earlier review as outdated. Inspect the new revision before recording another review. For an explicit literal requirement, use **Open Change Contracts**. Neither an inspection nor a matching literal proves that the program behaves correctly.

### Reuse a reviewed decision

Open **Vibe-It: Prepare Task Context (VibeContext)** and select the contributions involved in your next task. Vibe-It retrieves directly linked active decisions with current review records. It excludes changed, retired, or unresolved decisions.

Preview the text and approve the copy. You can paste it into your preferred agent. **Browse Context Receipts** lets you inspect the preparation and clipboard-copy records. The extension does not send this text to an agent automatically or establish that an agent received it.

## Review and understand your project

Open **Review Queue** to search grouped concerns by file, source, or priority. Open the affected contribution in Studio, or navigate to the related decision or contract. Recording an inspection saves a revision-specific note without changing the test status.

Open **Stats** for a project-level view. Filter contribution activity by period and recorded source. Inspect revision counts and hotspots, then jump to the corresponding Review Queue. The dashboard does not infer human authorship from unknown revisions or measure productivity. The original statistics remain available under **Classic stats / export chart preferences**.

## Share with your team

Use **Vibe-It: Open Publish & Review** → **3 · Share**. Git is optional for the rest of the tracker.

| Choose | What happens |
| --- | --- |
| **Publish all annotations** | Preview every current workspace annotation and the complete changes in its annotated files. After approval, commit those files if needed, save a capsule, and push the branch and Git notes together. |
| **Share selected annotations** | Choose individual contributions and save a Review Package. Check them against HEAD, preview their capsule, and choose when to share it. |
| **Export Markdown / copy summary** | Save a local report or copy it without uploading anything. |
| **Publish to GitHub PR** | Post a short approved comment to an existing PR. This is separate from pushing code or Git notes. |

### Publish all with one approved action

Use this when you want to share the whole workspace's current annotations instead of selecting each record. It does not require a saved Review Package.

1. Save your open workspace files. Open one trusted local Git folder on a named branch that is already synchronized with its remote. The local Vibe-It notes must also match that remote. Clear any existing staged changes yourself.
2. In **Share**, find **Publish all annotations** and click **Preview commit & push all…**. Choose the Git remote and how much history to include. Summary-only is the recommended choice; raw prompts and previous code are optional.
3. Inspect the proposed code diff and exact capsule contents. The preview shows the destination and branch. Click **Commit and push all** in the confirmation only if you approve them.
4. Vibe-It rechecks the preview, commits changed annotated files if needed, and verifies every annotation against the commit. It saves a Review Capsule in Git notes and uses a single atomic push for the branch and notes. If the code is already committed, it reuses HEAD and pushes only the new note commit alongside the unchanged branch.

**Important:** Git commits complete files, including human edits in those files. Changes in unrelated unstaged files are not included. The action does not create or merge a PR. There is no background publishing, recurring upload, force-push, or automatic reset. A remote that rejects atomic pushes cannot use this shortcut.

Every current annotation must match the candidate code. Missing or unresolved annotations, paths outside the repository, symlinks, nested repositories, staged changes, or a changed preview stop the operation. The capsule is limited to 250 annotations and 256 KB; the code preview is limited to 1 MB. Identical capsules already on the synchronized remote do not need another push.

If the branch or notes are not synchronized, use normal Source Control and the existing Git-note fetch/merge/push actions first. Review any unpublished code or notes before sharing. If a step fails after staging or a local commit, the completed local work remains. Inspect Source Control and local capsules before retrying. A failed or timed-out push requires checking the remote; do not assume it was received.

### Share just the contributions you choose

In **1 · Prepare**, create a Review Package. Select individual annotations, or use **Select all annotations** as a starting point and deselect the ones you do not want to share. Save locally. The package references existing records; it does not delete or move them.

Commit the relevant source code using Git or VS Code Source Control. In **3 · Share**, choose **Check against HEAD**. If a range needs repair, inspect and approve an exact relink when available. Preview the capsule and save it locally. Raw prompts and earlier snapshots remain off unless you explicitly include them.

Use **Push capsules to remote…** to share Git notes. This older action can publish every saved record in the local notes reference, so inspect the records first. Teammates can use **Fetch shared capsules…** and browse historical capsules without checking out earlier commits.

### Where does the data go?

| Location | Contents |
| --- | --- |
| Source branch | Source code committed by you or the new approved Publish All action. No new annotation JSON is inserted into source files. |
| `refs/notes/vibeit` | Review Capsules attached to Git commits. Other Vibe-It users can fetch them; they are not ordinary files in the GitHub Code view. |
| Pull request conversation | A readable summary, when you separately choose to publish one. Raw prompts and historical code are excluded. |
| VS Code storage | Original annotation histories, local decisions, receipts and other local records. These are not automatically included in capsules. |

To post a summary, first create a PR in GitHub and copy its URL (for example, `https://github.com/OWNER/REPO/pull/42`). Open **Publish to GitHub PR…**, choose a capsule linked to the PR head, preview the comment, and approve it. Authentication and repository permissions are required. The PR action does not push notes. See the [Git guide](docs/guides/GIT_INTEGRATION_README.md) and [PR guide](docs/guides/GITHUB_PR_PUBLISHING_GUIDE.md) for the original selective workflow.

## Privacy and limits

Vibe-It keeps its development records locally by default. Local prompts and code snapshots are not encrypted by the extension. They may contain sensitive information, so review what you capture and keep your workspace storage private.

Git sharing is always a developer-approved action. Anyone with access to the remote may be able to read the shared notes, and removing a note later does not guarantee removal of older copies. Inspect the complete code diff and the capsule before publishing. The sensitive-text warning is a best-effort aid, not a guarantee of redaction. Do not commit private hook configurations containing machine-specific paths or credentials.

Vibe-It does not automatically infer authorship from installed extensions or timing alone. Shell-generated edits, unsupported patch formats, general cross-file refactorings, and many inline completions remain limitations. There is no telemetry receiver or automatic context injection in this candidate. Git capsules retain their original schema and do not include typed model evidence, all VibeGuard data, context receipts, or full local history. Annotation counts and review checks are not evidence of code correctness.

## For researchers

Vibe-It is developed at the University of Oklahoma's School of Computer Science. It provides an inspectable record of AI-assisted development at the contribution level and supports investigation of how developer decisions relate to later code changes.

Use annotation exports, recorded prompts and revision history to examine the available evidence. The existing opt-in research logging and local export commands are retained. Obtain appropriate consent before collecting or sharing another person's code or prompts. The extension has not established real-world attribution precision, recall, or productivity effects for this candidate.

The code is maintained in the [Vibe-It repository](https://github.com/ou-synergy/vibe-coding-tracker). Repository access may be restricted. Cite a specific version or commit when using it in research. Identify this evidence-only maintenance revision separately from other archives carrying version 0.9.5. No DOI or published paper is assumed here.

## Development and contributing

The project is written in TypeScript. Most new features live in independent modules rather than the extension activation file.

```text
src/
  agents/                 Capture and operation matching
  providers/              Provider adapters and model evidence
  git/                    Capsule storage and Publish All workflow
  github/                 Pull request summaries
  features/decisions/     VibeGuard
  features/context/       Context preparation and receipts
  features/review/        Review aggregation and inspection records
  features/analytics/     Development statistics
  ui/                     VS Code panels and commands
media/                    Theme-aware interface assets
scripts/                  Headless regression tests
```

Keep existing state keys and command identifiers compatible. Add provider fixtures for new capture formats. Use a disposable repository for Git tests; never test publishing on a valuable branch first.

See the [0.9.5 attribution and live qualification guide](docs/guides/attribution.md), [original 0.9.5 validation report](docs/validation/0.9.5-evidence-only.md), and [changelog](CHANGELOG.md). The [local history guide](docs/guides/VIBE-IT-LOCAL-HISTORY-GUIDE.md) and selective Git guides are retained as background documentation; follow this README for current navigation. The regression suite also uses compatibility manifests in `docs/architecture/`.

## Troubleshooting

| Issue | What to do |
| --- | --- |
| No AI contribution appears | Check agent setup and received events; use a supported explicit edit. Manual annotation remains available. |
| Model says unknown | The provider may not report a usable model identifier. Do not replace it with a guessed model. |
| Annotation no longer matches code | Inspect its history and repair the location in Studio. |
| Publish All stops before commit | Save editors, inspect staged changes, resolve mismatched annotations, and synchronize branch and notes. |
| Publish All stops after a local commit | Inspect Git status and the saved capsule. Use the normal reviewed Git workflow to recover. Do not reset or force-push blindly. |
| GitHub PR publication fails | Check authentication, permissions and whether the PR head matches the saved capsule. |
| GitHub Actions checks fail | Open the failed job and inspect the first failed step. Do not disable validation merely to hide a failure. |

---

**Your code changes. Its history should stay useful.**
# vibe-it
# vibe-it
