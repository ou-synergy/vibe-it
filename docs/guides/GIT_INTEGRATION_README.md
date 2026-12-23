> **0.9.2 update:** See [Publish All in the current README](../../README.md#publish-all-with-one-approved-action) for the new one-action commit and push option. The selective workflow described below remains available.

# Vibe-It — Git and GitHub Sharing Guide

This guide is for developers using **Vibe-It 0.5.0 Preview 3** in VS Code. You do not need Git or GitHub to use Vibe-It's normal annotations, prompts, or local revision history.

## What can I share?

Vibe-It has three separate sharing options under **Publish & Review → 3 · Share**:

| Option | What it shares | Where it appears | Needs a GitHub PR? |
| --- | --- | --- | --- |
| **Export Markdown** | A local review summary or, if you choose, a detailed prompt report | A file you save or text you copy | No |
| **Git Review Capsule** | Selected annotation metadata, linked code locations, recorded revision counts and optional prompts/older code | Local Git notes (`refs/notes/vibeit`); only reaches a remote when you explicitly push notes | No |
| **Publish to GitHub PR…** | An approved short comment with file names, counts, source/evidence labels and review-package text | The **Conversation** tab of an existing GitHub pull request | **Yes** |

The PR comment does **not** contain the raw prompts or earlier source-code snapshots, even if you included them in a Git Review Capsule. **Publishing a PR comment does not push the Git notes.** These are separate actions.

## Start here: create a Review Capsule

### 1. Open the right Git project

Open a **trusted local Git project folder** in VS Code (one workspace folder is supported for Git sharing). The extension reads the first folder. The project needs at least one commit.

In VS Code's terminal, check:

```sh
git rev-parse --show-toplevel
git status
git log -1 --oneline
```

If the project is not yet under Git, initialize it through VS Code Source Control or with `git init`. Review the files you stage before committing; don't commit secrets, local agent hook configurations, or private logs.

You can use **Other Git tools (optional) → Open VS Code Source Control** inside Vibe-It to open VS Code's normal Git interface.

### 2. Save the code you want to share

Save your changed files in VS Code, then **commit** them using Source Control or your usual Git commands. For example:

```sh
git add math_utils.py
git diff --cached
git commit -m "Update math utilities"
```

**Commit before checking HEAD.** HEAD is the latest local commit. A push to GitHub is *not required* just to perform the local check. If your working files are already committed and clean, do not make an extra commit.

### 3. Choose annotations in Vibe-It

1. Open **Vibe-It → Publish & Review → 1 · Prepare**.
2. Create or select a Review Package.
3. Select the annotations relevant to this code change, enter a purpose, and click the **Save locally** button at the top. This saves the *Review Package*, not yet a Git Capsule.
4. Optionally review the warnings in **2 · Check**.

### 4. Check the saved code and choose what to include

Open **3 · Share → Share through Git or GitHub → 1 · Save a Review Capsule**.

1. Click **Check against HEAD**. Every selected code region must match the committed file at its recorded location **and** the current working file.
2. If you see **Unmatched** or **Unresolved**, inspect the affected annotation in Annotation Studio and fix the recorded code/range if possible. A push to GitHub does not fix a mismatch. You can leave an outdated annotation out of a new Review Package rather than delete its local history.
3. Leave **Include raw prompts** and **Include earlier code snapshots** **unchecked** for your first test. Both are off by default.
4. Click **Preview exact data**. Read the full JSON, including file paths, review notes and source labels.
5. Click **Save capsule locally** and confirm. The capsule is now linked to your local HEAD commit in a Git note; **nothing has been uploaded**.

**What Match HEAD means:** the selected recorded code is present at the expected location in the committed file. It **does not prove who wrote it, which commit introduced it, or that tests passed**.

## Option A — Publish a summary on GitHub (no installation for reviewers)

1. Push your **code branch** with your normal Git workflow. For example, after committing on your feature branch, use `git push -u origin YOUR_BRANCH` on the first push, or `git push` if already tracking a remote.
2. On GitHub, create an **open pull request** from that feature branch. Copy its URL, such as `https://github.com/USERNAME/PROJECT/pull/1`. A repository URL alone is **not** a PR URL.
3. In Vibe-It, make sure you saved a Review Capsule at the **same HEAD commit as the PR's latest head commit**.
4. Go to **3 · Share → 3 · Post a summary on a GitHub pull request (optional)** and click **Publish to GitHub PR…**.
5. Choose the saved capsule, paste the PR URL, and sign in through VS Code if asked. Your GitHub account needs permission to comment. The extension uses VS Code GitHub authentication with the `repo` scope.
6. Vibe-It checks the GitHub remote, the open PR, its head commit, and whether the selected files appear in the PR's list of changed files. It does **not** claim those particular annotated lines were introduced by the PR.
7. **Read the exact proposed Markdown comment** and approve. The summary appears in the PR's **Conversation** tab. Reviewers can read it without installing Vibe-It.

**Already published once?** Republishing the *same* unchanged capsule should not create a duplicate. A new capsule gets a new identifier and may create a separate comment. Vibe-It only updates its own comments and will not overwrite a comment that has been edited manually.

**No Git-note push is required for the PR summary.** To let teammates retrieve the full selected history, follow Option B as well.

## Option B — Share selected detailed history through Git notes

1. After **Save capsule locally**, open **2 · Share detailed history with teammates (optional)**.
2. Click **Push capsules to remote…**, choose the remote (often `origin`), and approve the warning. **This pushes the entire local `refs/notes/vibeit` collection**, not just your newest capsule. Inspect what you have saved before using it.
3. A teammate opens a local clone of the same repository at the relevant commit and installs Vibe-It.
4. The teammate opens **Publish & Review → 3 · Share → 2 · Share detailed history**, chooses **Fetch shared capsules…**, then **View capsules at HEAD**.
5. **Merge fetched notes…** is an optional action for people who need to combine fetched notes with their own local capsule notes. Fetching alone does not change the source branch or merge notes automatically.

A normal `git clone` does **not** fetch custom Git notes by default. GitHub also does **not** display these notes as code annotations on its website. People with repository access may still retrieve the notes with Git tools; **Git notes are not secret or encrypted storage**.

## What is “Other Git tools (optional)”?

The older **Connect to Git** panel has been folded into one place to reduce confusion:

- **Open VS Code Source Control** opens VS Code's own Git interface for commits and code pushes.
- **Link current HEAD reference** merely saves a *commit reference* in the local Review Package. It does **not** verify annotations, create a capsule, push anything, or post a PR comment. **You do not need to click it** to publish a capsule or a GitHub PR summary.

These controls are in an expandable **Other Git tools (optional)** area of the same Git sharing panel.

## Quick troubleshooting

| What you see | What it means / next action |
| --- | --- |
| **No usable Git repository** | Open a trusted local Git project in the first VS Code workspace folder and make a commit. Reload the Extension Development Host if you changed folders or initialized Git. |
| **Save capsule locally is disabled** | Save the Review Package in **1 · Prepare** with at least one selected annotation and no unsaved selection changes. |
| **Some annotations do not match HEAD** | Some recorded code or locations differ from the current commit or file. Inspect the **Commit checks** shown in the Share tab. A Git push does not repair stale annotations. |
| **Selection contains contributions that are not available** | A saved package refers to annotation IDs that are no longer available. Re-select the current annotations in a new package; do not delete older records just to make the error disappear. |
| **Add a github.com Git remote** | Run `git remote -v` in the *same workspace* Vibe-It is using. The project needs a GitHub remote to post a PR comment. Do not add a duplicate remote if one exists. |
| **PR HEAD differs from the capsule** | Commit and push the latest code on the PR branch, then create and check a capsule for its current HEAD. |
| **Reviewers see the comment but not detailed history** | The Git notes must be pushed separately, and teammates must explicitly fetch them through Vibe-It. |
| **Notes push rejected** | Don't force-push notes. Fetch existing notes, review and merge them with **Merge fetched notes…**, then try again. |

## Privacy and current limits

- No background publishing. No automatic source commits, code pushes, Git-note pushes, or PR comments.
- A saved Git note may include file names, hashes, review notes, and recorded source labels even with the two raw-content options off. Inspect the preview.
- If you enable raw prompts or old code, they can contain credentials or confidential material. Once you push notes to a remote, another person may retain copies; deleting notes cannot guarantee removal.
- Public GitHub PR comments are visible to everyone who can see the PR. Vibe-It shows the exact comment before you approve it.
- The current Git check requires exact recorded locations; renames, broad rewrites, and rebases may require a fresh capsule or annotation repair.
- It does not write inline GitHub code-review comments or prove AI authorship, code quality, or test coverage.
- GitHub PR integration has been tested live on a test PR, but this UX-focused source release still needs a full build and interactive confirmation on the developer's machine.

## Build from source and test

In a terminal opened at the extracted project root (where `package.json` is):

```sh
npm ci
npm run test:git
npm run test:github
npm run test:publish
npm run test:agents
npm run test:history
npm run test:lineage
npm run test:ranges
npm run test:compare
npm run lint
npm run compile
```

Press **F5** to launch an Extension Development Host, or use `npm run vsix` after the build passes. See the [0.9.5 validation report](../validation/0.9.5-evidence-only.md) for the current source-release testing status.
