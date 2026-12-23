# Vibe-It 0.9.5 — Evidence-only attribution

This is the evidence-only maintenance revision of version 0.9.5, built from the previous Ownership Rework. Back up the existing workspace and extension state. Extract into a separate development directory and load only one copy of the extension. No user repository or existing installation was modified during development.

## Revised design and reviewed plan

The initial idea of labeling all non-AI text as human was rejected: editor changes have no reliable author identity, and missed AI events would become false human claims. A line is instead classified by the surviving AI spans covering its non-whitespace text. A possible mix is partial attribution, not a confirmed combination of human and AI work. Multi-AI is kept for fully attributed text with distinct recorded sources; it is not evidence of human work. Exact source/model evidence remains available on span hover. Same-source continuity is inferred, not exact operation or prompt attribution. A matched edit with unresolved character boundaries may display a notice, but does not gain ownership. Historical human assertions and their previous stored spans are retained for backwards readability; the active host no longer reads, projects or writes those spans. The commands are removed from the palette and menu; old command IDs only show retirement information if invoked while the host is active. No destructive migration. Do not downgrade expecting the old live human records to remain current.

## Scenario matrix

| Scenario | Expected display after settling |
|---|---|
| Human types or pastes untracked code | No label |
| AI creates new complete line and operation matches | AI only |
| AI adds standalone comment into an untracked function | AI only on new comment; old code unlabeled |
| AI adds inline comment to untracked line | Possible human–AI mix; only matched addition highlighted |
| AI edits previously untracked text | Possible mix if unknown text survives; AI only if full surviving coverage established |
| Human inserts new text into AI line | Possible mix; added text remains unclaimed |
| Human removes all AI-attributed text | No live label if no other evidence; earlier AI history retained |
| Same recorded AI source edits a fully attributed line | AI only if full coverage survives; otherwise possible mix |
| Other AI source replaces part of fully attributed line | Multi-AI if both sources survive and coverage is complete |
| Other source adds text on partially attributed line | Possible mix; hover reports available sources |
| AI-generated line has no matched evidence | No ownership label; inspect Capture output |
| Ambiguous matched edit with exact supported line context | AI edit · span unresolved; not ownership |
| Competing live AI spans | Attribution conflict; overlap unclaimed |
| Whitespace-only edit | No new ownership credit for whitespace |
| Undo/redo, formatting, repeated text, full rewrite | Preserve only supported surviving spans; no automatic human inference |
| Legacy human confirmation overlapping an AI span | Legacy assertion is inert; cannot mask AI attribution |

Legacy approximate/manual annotations remain neutral range markers, not automatic AI-only claims. The normal capture path still requires supported replay evidence. Model identity is the provider's reported evidence, not independently verified backend identity.

## Install and test

Use the compatible VS Code API requirement in the unchanged manifest (^1.110.0). With Node 22, run `npm ci`, `npm run compile-tests`, `npm run test:headless`, `npm run package`, then F5. Alternatively use the installed compatible editor's extension development path. Use a fresh test workspace, and configure the intended agent. Native execution was not validated in the build environment; VSIX packaging was not performed. Keep a separate copy of your existing working state.

### Live qualification sequence (math_utils.py)

1. Type a small factorial function yourself. No confirmation is needed and no ownership label should appear.
2. Ask Claude to insert a standalone unique comment above the accumulator. Check that only the inserted comment is AI-only if captured.
3. Ask the same agent to add an inline comment to `result = 1.0`. Expect possible mix with the new comment highlighted if captured.
4. Ask Claude to create a separate function. If captured, verify AI-only. Ask it to modify the same function, then have a second agent change part of a line. Full surviving AI coverage must not be classified as human–AI mix merely because two sources contributed.
5. Manually add text to an AI line. Expect possible mix if some AI span survives. Replace all AI text and expect no label if nothing attributable survives.
6. Inspect File Contribution History and Capture output. Check that every matched operation has appropriate metadata and no new human assertions. Reload and inspect again. Repeat independently in VS Code and Cursor.

If a generated comment remains unlabeled, do not mark it manually or change the figure to imply a successful match. Collect Vibe-It Capture output, agent capture status, before/after snapshots and the relevant provider evidence (redact sensitive data). A missing AI operation in the user's earlier journal is still not diagnosed without that evidence. The new exact-insertion group fix addresses a separately reproduced defect; it is not proof that this caused the live failure.

## Paper language

Vibe-It associates observed edits with supported agent-operation evidence and projects attributable spans through subsequent changes. A partially attributed line is marked as a possible human–AI mix because the remaining text may originate from a developer, an uncaptured agent or another tool. Unknown text is not classified as human-authored. The journal retains matched AI operations independently of surviving code. Old developer assertions, if present, are historical records only. Update the architecture figure to remove the human-confirmation input and live human-span storage; replace confirmed-human screenshots and statements. This package is a distinct 0.9.5 research revision, not the original frozen archive.
