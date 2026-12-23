# Vibe-IT 0.2.0-preview.1 — Local History and Studio

## Why this feature exists

Developers often revise source files several times before committing. Vibe-IT Local History preserves useful **local, private restore points without requiring Git initialization, commits, or pushes**. It is a *working-file timeline*, not a distributed version-control system or a reliable automatic attribution oracle.

Git AI and Tracybot already use local/working snapshots for attribution. Vibe-IT's product direction is to expose local file history directly in an annotation-centric workspace, with native comparisons, recovery, and linked review context.

## Getting started

1. Extract the archive and open the project folder in VS Code (version compatible with `package.json`).
2. Run `npm ci` and `npm run compile` in the project folder.
3. Press **F5** to open the Extension Development Host.
4. In the new VS Code window, open a workspace source file. A baseline checkpoint is recorded when the file is opened. Make edits, pause briefly, and save.
5. Open the Command Palette and choose **Vibe-IT: Open Local History in Studio** (command ID `sourcedoc.openLocalHistory`).
6. Select a file in the left navigator. Each checkpoint offers **Diff vs current**, **Diff vs prior**, and **Restore…**.
7. For an important milestone, run **Vibe-IT: Create Local Restore Point** in a source editor or **Vibe-IT: Create Project Restore Point**. The latter creates a named *set of independent file checkpoints*, not a Git commit.

## What is saved and when?

| Trigger | Behavior |
|---|---|
| Open supported source file | Records baseline if its content differs from the last saved checkpoint |
| Pause after editing (~2.6 seconds) | Records the current editor text; this may include unsaved edits |
| Save a file | Records the new text if it differs from the last checkpoint |
| External file change or creation | Records the eligible on-disk contents, after a brief debounce |
| Named restore point | Records a bookmark even when the file is unchanged |
| Named project checkpoint | Saves snapshots for up to 200 eligible files as a named group |
| Rename through VS Code | Moves existing file and annotation history to the new path; a rename marker is added |
| Restore | Creates a safety checkpoint, applies a VS Code editor edit, and records the restored contents when safe |

**Deduplication:** Source content is SHA-256 hashed and gzip-compressed. Identical snapshots share one object. Automatic checkpoints do not create duplicates for identical content. Snapshot metadata and content are stored separately, outside the repository, under VS Code's extension global-storage directory.

**Retention:** Default maximum is **40 retained checkpoints per file**, with a global cap of **2,000 checkpoint records** for this local store. Orphaned objects are periodically pruned; the saved index is written atomically. Configurable maximum source-file size defaults to **512 KB** (hard limit 4 MB).

## Design: a useful history, not an endless event log

The Studio shows a searchable file list, clear labels (Saved, Editing checkpoint, Named restore point, Changed on disk, Restored revision), times, file sizes, links to related AI annotations, and native VS Code diffs. This is intended to answer three questions quickly:

1. **What changed?** Compare a checkpoint with the current version or its predecessor.
2. **When was the last working state?** Inspect the timeline and named restore points.
3. **Which AI contribution is related?** Follow links back to the Annotation Story when one exists.

Checkpoints **do not claim an AI or human author** merely because a file was changed, pasted, or saved. Accurate provenance still requires operation-level evidence and dedicated benchmarks.

## Recovery and safety

- **Automatic full-file restore is blocked for files containing tracked AI annotations.** A whole-file replacement may invalidate annotation ranges. Use the diff to recover those changes manually until annotation-aware restore is implemented.
- Unannotated files can be restored after explicit confirmation. Existing files receive a **Before restore** safety checkpoint; the restored content is applied through a VS Code workspace edit. Inspect and save deliberately.
- A deleted unannotated file may be recovered if its original parent directory still exists. Directory recreation is not yet implemented.
- If an editor buffer has unsaved changes, automated restore is refused to avoid overwriting it.
- Snapshots are integrity-checked by hash when opened. Corrupt or oversized snapshots are refused rather than silently accepted.
- **Delete history…** removes checkpoints for the selected file after confirmation. **Vibe-IT: Delete All Local History for This Workspace** deletes all checkpoints managed by the current local store. Neither action modifies the source files or AI annotations.

## Privacy and performance

- No data is uploaded by this feature. It works offline and does not require a Git remote or account.
- History is stored **unencrypted** in the local extension-storage directory; normal OS file protections apply. Avoid storing secrets in source files. The built-in exclusion rules catch common secret filenames and dependency/build folders but **cannot detect all sensitive content**.
- Settings (`Settings → Extensions → Vibe-IT`):
  - `vibeit.history.enabled`: stop new snapshots without deleting existing ones.
  - `vibeit.history.captureIdleEdits`: disable capture of unsaved work after idle periods (save and external-file checkpoints remain).
  - `vibeit.history.maxFileKB`: cap captured file sizes.
  - `vibeit.history.maxSnapshotsPerFile`: cap retained entries per file.
  - `vibeit.history.excludedPaths`: workspace-relative excluded file or directory prefixes.
- Binary and generated artifacts are skipped. The watcher ignores common vendor/build directories.
- Large projects should use appropriate exclusions. Creating a project checkpoint scans a bounded number of workspace files and requires confirmation.

## Limitations: what this does NOT replace

This is **not a Git replacement**. There are no branches, merges, remote backups, collaborative syncing, commits, atomic multi-file restoration, or line-level Git blame. Grouped project restore points are not transactionally consistent across files (files are scanned sequentially). History tied to a workspace identity is local to that workspace environment; changes to workspace composition may alter the history location. IDE-driven renames are handled; terminal-level or external directory moves are not guaranteed to be recognized as renames. A file that changes externally before it has ever been checkpointed has no recoverable pre-change baseline.

Tests and manual status labels in the existing annotation system do not establish semantic correctness or test coverage. The Git AI and Tracybot capture systems remain considerably more mature for Git-native attribution.

## Validation

Executed successfully in this delivery:

- `npm run compile-tests` (TypeScript checks)
- `npm run compile` (webpack extension build)
- `npm run lint` (clean)
- `node --check media/studio/studio.js` (webview JS syntax)
- `npm run test:history` (headless unit and integration-style tests for content deduplication, storage persistence, external changes, rename tracking, and protected recovery)

**Not yet validated:** Full VS Code Extension Host end-to-end behavior with a live editor, coding agents, and multiple OSes. The runtime test runner needs a VS Code binary that this environment cannot retrieve. This archive is a **preview for manual QA**, not a certified stable release.

### Recommended manual QA sequence

1. Open and edit a source file; verify baseline, idle, and save checkpoints.
2. Compare an earlier checkpoint to the current document and to the previous checkpoint.
3. Create both a named file checkpoint and a project checkpoint.
4. Close/reopen VS Code; verify history persists.
5. Rename a file and a folder inside VS Code; verify old file history follows and annotations remain associated.
6. Change a source file using an external coding agent, and check the on-disk watcher captures its new state without claiming the actor.
7. Verify restore works for an unannotated file and refuses to replace a file with tracked annotations.
8. Verify deleted-file recovery in a disposable project.
9. Use Delete history and Delete All History in a disposable workspace.
10. Repeat with Windows paths, large projects, multi-root workspaces, and your C++/Java study projects.

## Next product and research upgrades

1. **Operation-aware checkpoint linking:** Integrate proven agent operation IDs and capture pre/post state for each AI edit, rather than just matching timestamps.
2. **Annotation-aware selective restoration:** Restore diff hunks with an explicit migration of annotation ranges, without deleting provenance.
3. **Real Git interoperability:** Allow local checkpoints to link to Git commits and explore Git AI metadata without requiring Git for everyday snapshots.
4. **Impact-aware verification:** Associate code revisions with relevant, observable test evidence and highlight changes that invalidate recorded evidence.
5. **File and content search:** Index checkpoint text and symbol locations so developers can find old implementations quickly.
6. **Evaluation:** Compare the tool against standard VS Code history, Git AI, and Tracybot on accuracy, search/recovery time, task completion, and developer preference.
