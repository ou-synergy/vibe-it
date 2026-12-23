# Provider integration boundary

## Existing model, new identifier

`src/providers/registry.ts` separates provider names from model IDs. `reportedModel()` accepts nonempty strings of at most 180 characters with no ASCII control characters. No model allowlist is required. An ID is provider-reported evidence, not independently authenticated model identity. Missing model evidence remains unknown. See `src/agents/eventCore.ts` for same-session prompt/model evidence and exact before/after matching. The manual metadata editor has convenience model shortcuts, not a detection allowlist; arbitrary model names are accepted.

## Existing provider, new operation

1. Collect representative provider payloads with no real secrets; distinguish success/failure and capture version.
2. Add deterministic normalization to `src/agents/fileToolCore.ts` or supply a provider-specific function to `createHookAdapter()` in `src/providers/adapters.ts`.
3. Validate paths and before/after replay, including ambiguous parallel sessions, unsupported shell operations, no-ops and human edits.
4. Add fixture-driven tests under `scripts/test-*.cjs`; retain exact matching and fail-closed behavior.

## New provider

Register its identity and config path in `registry.ts`; implement safe install/removal and runner normalization in `AgentCaptureService.ts` and `media/agents/hook.cjs` (or an independent adapter). The generic factory handles normalized hook envelopes only. Do not register an unsupported provider until installer/runner and operation semantics are implemented. Run strict compilation, cross-platform installation and actual provider version tests. Claude Code retains transcript capture and additionally supports experimental native project hooks and verified checkpoints; see `src/providers/claudeSetup.ts` and `src/agents/claudeCheckpoints.ts`. No hook API, model alias or attribution claim should be inferred solely from an application name.


## 0.9.1 model identity evidence

`modelIdentity.ts` independently validates `selected`, `requested`, `completed-request`, `response`, and `unqualified` identifiers. A request or completed request is not a response model. The old `model` slot remains available for legacy labels or explicit response evidence, and new typed evidence is optional. `eventSchema.ts` allows turn, agent, and failed-model-attempt fields. `eventCore.ts` uses the tuple (application, session, turn, agent) for strict matching when present. Missing or mismatched IDs may reduce detection recall; do not join by timestamp alone. Older logs are still readable, but re-run provider setup to obtain new evidence semantics.

Cursor config transformation lives in `cursorSetup.ts`; Cline fixed-file setup/removal lives in `clineSetup.ts`. Other existing installers remain in `AgentCaptureService.ts`; hook payload normalization remains in `media/agents/hook.cjs`. Add an independently testable provider-specific module rather than extending the legacy activation file. Hook runner dependencies must be installed with the runner if introduced. Do not claim that a new model family requires a new parser when the existing compatible application already reports its identifier.

The provider lifecycle remains partly centralized in AgentCaptureService. For a new integration, add a provider definition, a verified configuration and removal path, raw-payload fixtures from the installed version, a normalized operation parser, and real-editor tests. Never attribute from installation metadata alone.
