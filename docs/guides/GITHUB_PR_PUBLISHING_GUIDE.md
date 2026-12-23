> **Updated navigation (0.5.0 Preview 3):** All Git and GitHub actions are in **Publish & Review → 3 · Share → Share through Git or GitHub**. The old Git reference buttons are under **Other Git tools (optional)**. For the complete current workflow, see [GIT_INTEGRATION_README.md](GIT_INTEGRATION_README.md).

# GitHub Pull Request Summaries — Vibe-It 0.5.0 Preview 2

This is an **opt-in PR comment publisher**, not a GitHub bot and not an automatic upload. It extends the existing Git Review Capsules workflow.

## Author workflow

1. Use Vibe-It locally as before. Open one trusted local Git workspace.
2. Make and push the code commit through your ordinary Git workflow. Open a GitHub PR whose **head SHA matches the local HEAD commit**.
3. In **Vibe-It → Publish & Review → 3 · Share**, prepare a Review Package. Check selected annotations against the committed file, preview, and save a **Git Review Capsule** locally.
4. Select **Publish to GitHub PR…**. Choose one capsule saved at HEAD and paste the PR URL (`https://github.com/owner/repo/pull/123`).
5. Approve using VS Code's built-in GitHub sign-in. Vibe-It requests the `repo` scope. Your account must be allowed to comment on the PR. The token remains in VS Code's authentication system; Vibe-It does not store it.
6. Vibe-It checks the PR's current head commit, verifies that the selected files are among its changed files, and displays the **exact Markdown comment** it would publish.
7. Read the comment. Click **Publish approved summary**. The new comment appears in the PR's conversation. If you publish the same capsule again unchanged, no duplicate is created. When content changes, Vibe-It updates only its own original comment (provided no one has manually edited it).

## Reviewer workflow

- **On GitHub:** Reviewers with access to the PR can see the approved summary without cloning or installing Vibe-It.
- **In VS Code (optional):** The detailed history requires a Git clone at the relevant commit, Vibe-It installed, and **Git Review Capsule notes** fetched from the remote's `refs/notes/vibeit` reference. The author must separately **Push capsules to remote…** for this to work. A comment does not upload those notes.

## Safety and limitations

- No background posting. No PR-description editing. Only one deliberate comment operation after approval.
- The comment includes the selected package's title, purpose, review questions, file paths, revision/prompt counts, agent labels, provenance labels, and commit link. It **never includes raw prompts, old source snapshots, or the full Git note JSON**. Package text and paths still require privacy review.
- The GitHub PR must be **open**. The PR's head SHA must equal the capsule commit, and each selected file must appear in the PR changed-file list. This does **not** prove that the selected code regions were modified in that PR; Vibe-It only validates that the recorded regions exist at the commit.
- Files moved or renamed, amended/rebased/squashed commits, or unmatched annotations may require a new capsule. GitHub Enterprise, GitLab, detached remote sessions, and PRs with exceptionally many changed files/comments are not yet supported.
- The service uses GitHub's PR REST APIs and **issue comments**, not inline review comments. It never posts an annotation for every line or requests GitHub Checks permissions.
- Vibe-It will not update a different account's comment or a comment someone has edited outside the extension. If publication times out after GitHub receives the request, check the PR; a retry searches for the capsule marker first.
- GitHub comments can be public or accessible to teammates according to the repository's permissions; deleting comments does not guarantee recipients have not copied the information.
- This feature is **not production validated**. Only offline mocked GitHub API tests and headless regression tests have run here; verify real OAuth sign-in and PR publication in a test repository first.

## Build and test on your Windows machine

From PowerShell in the extracted project directory:

```powershell
npm ci
npm run test:github
npm run test:git
npm run test:publish
npm run test:agents
npm run test:history
npm run test:lineage
npm run test:ranges
npm run test:compare
npm run lint
npm run compile
```

Press **F5** in VS Code to launch the Extension Development Host. Test the full PR flow with a disposable GitHub repository or PR before installing the preview into an important workspace. After confirming the UI works, `npm run vsix` packages the release.
