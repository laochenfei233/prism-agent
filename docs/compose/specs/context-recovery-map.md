---
feature: context-recovery-map
status: in-progress
updated: 2026-12-15
branch: feat/context-recovery-map
commits: none
---

# Context Recovery Ledger And Incremental Code Map

English | [中文](context-recovery-map.zh.md)

## Report

Design approved; implementation in progress. Worktree: `.worktrees/context-recovery-map` (branch `feat/context-recovery-map`, based on master `0baab89c68`).

## [S1] Problem

`compose-next`, `ponytail`, and DSH session compaction preserve different parts of task state. The prompts put the complete workflow, approval gates, delegation handoff, and anti-drift rules into the active context. Long tasks therefore pay the input cost repeatedly. After compaction, the model usually sees only a summary. If the current phase, completed tasks, key files, or next action are omitted, a new conversation or agent repeats repository discovery or asks the same questions.

Projects also lack a reusable code map for agents. Entry points, module relationships, test locations, and unknowns found by one agent are not structured for the next agent to reuse.

The goal is to reduce resident prompt and repeated discovery cost while keeping DSH sessions recoverable. A small durable recovery ledger will hold task state. A project-level incremental code map will hold discovery results. Compaction summaries will reference both instead of copying them.

## [S2] Design

### S2.1 Layered prompts

Reduce the resident `compose-next` content to a short kernel containing phase selection, ledger updates, verification requirements, stop conditions, and the recovery entry point. Load detailed phase rules only for the active phase and stop injecting completed phases. `lite` loads only the rules for Orient, Spec, Implement, Verify, and Review. `full` also loads Grill, Workspace, Finalize, and Finish.

`ponytail` owns minimal implementation, reuse, and avoidance of unrequested work. The shared Compose flow owns impact analysis, the recovery ledger, and the code map. Remove duplicate rules from both prompts. Record a one-line closing note only when an item remains unverified or a known risk exists.

### S2.2 Durable recovery ledger

The ledger reuses the existing event surface and adds no SessionEventMap member: the persistence catalog scans only packages sources, so a plugin-declared event type never enters the known set, and experimental plugin records are callable only from packages/experimental. Each update appends a `user/message` carrying the plugin's own source kind and shadows the previous ledger node with a `surfaceOp: replace`, so the surface holds exactly one current snapshot. A host-only session projection (`prismRecoveryLedger`) folds those messages. Keep the ledger small and stable. It contains the feature, current phase, current task, completed tasks, next action, user constraints, recent verification results, active agent state, and code-map references. Store only facts that can change the next decision. Do not store full conversation text, raw tool output, or reasoning.

Ledger updates are written to the session log: the snapshot is an ordinary durable user message, so model-visible-implies-logged holds by construction. Recovery injects no separate summary — the compose section re-renders the active phase rules from the projection each assembly, and the model reads details from the surface snapshot, file reads, or map queries when needed.

The ledger does not replace the original session log. Unknown write results, invalid projections, and incompatible versions preserve the original events and mark affected fields for confirmation instead of continuing from stale state.

### S2.3 Project-level incremental code map

Maintain `.dsh/context/code-map.md` as the current project index, with optional partition maps under `.dsh/context/maps/`. Use stable project-relative paths, symbol names, and verified line numbers. Record entry points, key modules, call directions, configuration entry points, tests, generated-file boundaries, known limitations, and unresolved questions. Attach a file hash or commit baseline to each fact so staleness can be detected.

After valuable repository discovery, a Compose task, or a code change, update the affected partitions and the root index. Do not rewrite unchanged map entries. A new conversation or agent reads the root index first, then only files and partitions relevant to the task and still-valid entries. The map is a navigation index. Source and tests remain the authority.

Prefer deterministic scanning for map generation. Extract entry points, exports, configuration, tests, and dependency direction from existing indexes or static analysis. The agent adds module responsibilities, important constraints, and unknowns. When the map reaches its budget, keep the summary and references in the root index and load detailed partitions on demand.

### S2.4 Compaction and recovery

Before compaction, prioritize pruning large tool results and repeated discovery text already covered by the map. The compaction summary itself does not embed the ledger: summary augmentation is a compaction-backend responsibility (the only code seam is its summarize subclass), so this round leaves the backend untouched and defers that work. Ledger recovery rides the projection — it folds the committed log and is unaffected by surface shadowing, and the compose section re-renders from it every assembly, so recovery survives compaction. Do not copy the full map, full skill text, raw large tool output, or source files into the summary.

Use a fixed recovery order. Read the workflow recovery projection, the code-map root index, the partition map for the current task, then source files and tests. If a map commit baseline or file hash is stale, mark that entry stale and rediscover only the smallest affected file set.

### S2.5 Compatibility and boundaries

The new projection and message source kind follow DSH persistence and merge-extension rules. No SessionEventMap member is added, so the persistence catalog and SDK expected outputs are unchanged. Older sessions without a ledger hold an empty projection state; the compose section renders the kernel plus the first phase's rules, and the tool fills the ledger at the next task boundary. Maps are project workspace data. They must not contain secrets, full raw tool output, private user data, or large source excerpts.

This work first addresses session recovery and repository-discovery reuse. It does not change model providers, add model calls, keep full history in prompts, or treat a map as execution authorization.

### S2.6 Context budget allocation

Budgets are enforced by fixed capacity caps and the existing pruning machinery; a per-category measuring allocator is a separate subsystem and is deferred. Ledger fields have hard caps that the tool rejects at the boundary. The code-map root index has a write cap. Tool results are evicted by the `compaction-tool-result-pruner` thresholds and `prism-microcompact` step-time cleanup. The eviction semantics preserve the current task, constraints, blockers, failure evidence, and next action. Verification compares the actual input length before and after.

### S2.7 Tool-result projections and reference deduplication

Tool-result projection reuses the existing machinery: `compaction-tool-result-pruner` keeps head and tail with full output recoverable from the log, and `prism-microcompact` clears stale tool results at step time. Section and surface do not inject the same content twice: the ledger snapshot appears once on the surface, and the compose section carries only phase rules and pointers. Cross-message reference deduplication is deferred.

### S2.8 Agent handoff packet

The handoff packet lands as a fixed convention in the compose rules: a delegation requires the child to return a small packet (task id, status, changed files, verification commands and results, open items, next action, map updates), and the lead records it in the ledger's agents field through the ledger tool. The full process remains available through the child session reference. A failed handoff preserves the failed command, first error location, and paths already ruled out. Schema-enforced packets via delegation outputSchema are a later candidate.

### S2.9 Stable prefix and dynamic suffix

Put DSH fixed rules, project constraints, the Compose short kernel, and tool protocols in a stable prefix. Put the current task, ledger, working set, recent verification, and map references in a dynamic suffix. Keep prefix content and ordering stable to reduce repeated assembly and leave a reusable prefix for provider prompt caching.

## [S3] Scope

- In scope: layered Compose and Ponytail prompts; a workflow recovery projection and session events; compaction replacement and recovery injection; project-level root and partition maps; incremental staleness checks; context budget allocation; tool-result projections and reference deduplication; a standard agent handoff packet; stable prefixes and dynamic suffixes; the read order for new conversations and agents; unit, persistence, compaction-recovery, and real-agent workflow tests; README and persistence-change documentation.
- Out of scope: rewriting the DSH compaction algorithm; changing provider or model routing; automatic business-code edits; putting full history, raw tool output, or complete source files in maps; map-driven execution or permission grants; a web map UI.

## Tasks

- [ ] T1: Inspect DSH session events, projections, compaction, skill loading, and existing Prism memory/task capabilities. Select the smallest owning packages and event compatibility strategy (depends: none) covers: S2.2, S2.5
- [ ] T2: Convert Compose and Ponytail prompts to layered short kernels, remove shared duplication, and preserve the complete constraints in explicit full mode (depends: T1) covers: S2.1
- [ ] T3: Implement the recovery-ledger service (self-replacing user-message snapshot + host-only projection + `workflow_update` tool) and the empty-ledger path for older sessions (depends: T1) covers: S2.2, S2.5
- [ ] T4: Implement the project root map, partition maps, file-hash staleness checks, and incremental update entry point (depends: T1) covers: S2.3
- [ ] T5: Connect the map and recovery ledger to compaction, recovery, new conversations, and the minimal new-agent read path (depends: T3, T4) covers: S2.4
- [ ] T6: Connect the ledger and map to fixed capacity caps and the existing tool-result pruning (pruner and microcompact configuration), and keep the stable-prefix and dynamic-suffix section ordering (depends: T1, T2) covers: S2.6, S2.7, S2.9
- [ ] T7: Land the standard handoff-packet convention in the compose rules and connect failure evidence and map updates to the ledger's agents field (depends: T3, T4) covers: S2.8
- [ ] T8: Add prompt-budget, tool-projection, handoff-recovery, projection-rebuild, post-compaction recovery, incremental-map, and cross-agent reuse tests, then update documentation (depends: T5, T6, T7) covers: S2.1, S2.4, S2.6, S2.7, S2.8, S2.9

## [S4] Acceptance

- [ ] A1: A default Compose request carries only the short kernel. Detailed rules for inactive phases are absent from model context. `lite` and `full` preserve their current phase behavior.
- [ ] A2: Ponytail and Compose do not duplicate recovery, code-map, or equivalent anti-drift rules. Minimal-implementation requirements still cover reuse, root cause, verification, and security boundaries.
- [ ] A3: The recovery ledger can be rebuilt from the session log and projection. After compaction it preserves the current phase, incomplete tasks, next action, blockers, verification results, active agents, and map references.
- [ ] A4: An older session without a recovery ledger continues to run and creates a reconstructable ledger at the next task boundary.
- [ ] A5: After one discovery or task boundary, a project has a root map and affected partition maps. A new agent can locate the current task's entry point, implementation files, tests, and open questions from the index without reading unrelated partitions.
- [ ] A6: A changed commit baseline or file hash marks affected map entries stale and triggers rediscovery only for affected partitions. Unchanged partitions remain reusable.
- [ ] A7: Compaction summaries exclude the full map, full skill text, large raw tool output, and source files. Recovery follows ledger, root index, partition map, source, and test order.
- [ ] A8: Projection rebuild, restart after compaction, map invalidation, cross-agent reads, and existing Compose/Ponytail regression tests pass. The verification records actual token budget or input-length change.
- [ ] A9: Ledger and map writes carry fixed capacity caps that the tool rejects at the boundary; tool results are evicted by the existing pruner thresholds with semantics that preserve the current task, constraints, blockers, failure evidence, and next action.
- [ ] A10: Large tool results enter context as the pruner's head-and-tail compact projection, with full output recoverable from the log by reference; the ledger snapshot appears once on the surface and the compose section does not inject the ledger content twice.
- [ ] A11: A new agent can recover task state, failure evidence, map updates, and the next action from the fixed handoff packets in the ledger's agents field without reading the previous agent's full process.
- [ ] A12: Fixed rules and tool protocols form a stable prefix, while the task ledger, working set, verification, and map references form a dynamic suffix. Verification records the actual input-length change.
