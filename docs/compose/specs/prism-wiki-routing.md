---
feature: prism-wiki-routing
status: delivered
updated: 2026-12-03
branch: feat/prism-wiki-routing
worktree: .worktrees/prism-wiki-routing
commits: 9c633368be..ae1d486437
---

# Prism Wiki Knowledge Routing, Agent Runtime Injection, and Review-Compiler Loop

English | [中文](prism-wiki-routing.zh.md)

## Report

**What was built** — Extended `@prism/prism-wiki` across the vault core, runtime agent integration, `/wiki` commands, Host Fetch API, and Web Knowledge page so accumulated wiki pages are actively routed into agent runs and compiled back under explicit human approval. `VaultFiles` now supports declarative `<vaultRoot>/routes.yml` rules, optimistic-revision `AGENTS.md` schema editing, page deletion, and page rename/move with automatic `[[wikilinks]]` and `contradicts` rewriting across referrers. A deterministic, zero-LLM-call four-signal Knowledge Router (`src/router.ts`) fuses `routes.yml` rules, structured metadata and short-token (<3 char) word-boundary matching, FTS5 BM25 hits, and 1-hop `[[wikilinks]]` neighbors into a strictly budget-bounded progressive-disclosure `<prism-wiki-context>` frame; `WikiVaultService.search()` shares the short-token fallback.

On `agent/pre-step`, `WikiVaultService` injects a single cache-safe tail message containing any owed `<prism-wiki-schema>` and matched `<prism-wiki-context>` when a human prompt (`source.kind === 'user'`) enters the step, deduplicated via the committed `prismWiki` `sessionProjections` fold (resetting on `compaction/summary`, with in-memory fallback when projections are absent). On `agent/turn-stopping`, substantive turns that did not write to the wiki queue as `pending` candidates in `<vaultRoot>/.wiki/candidates.json` without calling any LLM; explicit operator approval (`/wiki review` or `POST /api/prism-wiki/review-dispatch`) atomically claims the candidate and launches an independent Review-Compiler Agent session via `ctx.agents.create`. Thirteen new `POST` routes under `/api/prism-wiki/*` power an upgraded five-tab Web Knowledge UI (`Page`, `Routes` workbench with collapsible injection preview and `routes.yml` editor, `Sources & review`, `Search`, and `Health & schema`), and the freshly built `0.2.3-alpha.2` artifacts are mirrored into `plugins/prism-wiki`.

**Verification** —
- `npx vitest run packages/prism/prism-wiki --coverage --coverage.include="packages/prism/prism-wiki/src/**"`: PASS (11 test files, 328 tests, 100/100/100/100 per-file coverage across all 13 executable `src/` files).
- `pnpm run typecheck`: PASS (exit 0 across all 5 repository faces); `npx tsc -b packages/prism/prism-wiki/tsconfig.host.json packages/prism/prism-wiki/tsconfig.client.json`: PASS (0 errors).
- `cd packages/prism/prism-wiki && npx tsdown --env.DSH_BUILD_FACE host && npx tsdown --env.DSH_BUILD_FACE client && node scripts/smoke.mjs`: PASS (`prism-wiki smoke: ok`, host 149.53 kB, client 108.91 kB).
- `npx oxlint packages/prism/prism-wiki/src`: PASS (0 warnings, 0 errors across 18 files).
- `npx tsx scripts/verify-client-ui-i18n.ts`: PASS (0 findings in `prism-wiki`); `npx tsx scripts/verify-export-jsdoc.ts`: PASS; `npx tsx scripts/verify-package-dependencies.ts`: PASS (exit 0); `npx tsx scripts/verify-doc-budgets.ts`: PASS; `npx tsx scripts/verify-translation-pairing.ts`: PASS (3 named pairs consistent).
- Independent code review + re-review on `9c633368be..ae1d486437`: **Approve** (all 7 critical findings fixed and verified).

**Journey log** —
1. Short ASCII tokens using plain substring matching caused `"in"` to match `"routing"`; switching ASCII token matching to alphanumeric word boundaries while keeping substring matching for CJK eliminated false hits and restored clean 1-hop wikilink expansion.
2. Independent review caught `latestHumanPromptText` selecting `agent-loop`'s trailing `runtime-context` message instead of the human `source.kind === 'user'` message, plus empty-step workspace-only injection; filtering strictly on `source.kind === 'user'` resolved both.
3. Exact wrapper overhead accounting in `formatRouteFrame` replaced a fixed 80-char estimate so `previewText.length <= maxChars` holds strictly and zero-fit budgets emit an empty string rather than an empty `<prism-wiki-context paths="">` wrapper.
4. Claiming pending candidates via serialized `markDispatched` before `ctx.agents.create` with `revertDispatch` rollback closed a concurrent double-dispatch TOCTOU race.
5. `tsdown` 0.22 minifies `factory: (require) =>` to `factory:require=>`, requiring `scripts/smoke.mjs` to accept optional whitespace/parentheses around `require`.

## [S1] Problem

`@prism/prism-wiki` currently stores a Karpathy-style LLM wiki under `<DSH home>/knowledge` with five model tools, `/wiki`, six Host Fetch routes, and a three-tab Web page, but the vault remains passive during normal agent runs. The static system prompt gives only six protocol sentences, `AGENTS.md` is delivered only after the model already decides to call a `wiki_*` tool, and the plugin never routes or recalls relevant pages into a turn. As a result, everyday conversations do not use accumulated wiki knowledge unless the operator explicitly reminds the model.

Retrieval and vault operations also have four concrete gaps. First, SQLite FTS5 `trigram` returns zero hits for terms shorter than three characters (such as `Go`, `DB`, or two-character Chinese words) and has no way to bind workspaces, keywords, or tags to explicit entry pages. Second, the Web Knowledge page exposes only six read/edit/search/lint routes and cannot list or upload `raw/` sources, test knowledge routing, edit `AGENTS.md`, delete or rename pages with wikilink updates, or dispatch an agent to compile knowledge. Third, there is no user-gated workflow to capture substantive conversation conclusions as review candidates and have an independent reviewer agent evaluate whether they belong in `wiki/` before compiling them. Fourth, the prebuilt desktop mirror at `plugins/prism-wiki` lags behind `packages/prism/prism-wiki` (`0.1.0` vs `0.2.3-alpha.2`).

## [S2] Design

### S2.1 Vault Extensions: `routes.yml`, Page Delete/Rename, and Schema Editing

`VaultFiles` in `packages/prism/prism-wiki/src/vault.ts` gains four atomic, revision-checked operations while keeping `raw/` immutable and `index.md` / `log.md` plugin-owned:

- **Declarative route table (`<vaultRoot>/routes.yml`)**: optional human-, model-, and Web-editable YAML file parsed and serialized deterministically with zero new runtime dependencies. Each rule declares `id`, `description`, `enabled` (boolean), `workspace` (string array of case-insensitive posix path substrings or `*` wildcards), `keywords` (string array of case-insensitive substrings), `tags` (lowercase tag array), `pages` (vault-relative page paths or directory prefixes such as `concepts/`), `mode` (`'full' | 'summary'`), and `priority` (integer, default `0`). An absent `routes.yml` yields an empty rule list and revision `null`; malformed syntax raises `WIKI_ROUTES_INVALID` on explicit reads/writes and never crashes an agent turn. `writeRoutes(rules, expectedRevision?)` validates every rule, rejects stale revisions with `WIKI_REVISION_CONFLICT`, writes atomically, and appends a `routes` log line.
- **Page deletion (`deletePage(path, expectedRevision?)`)**: validates the page exists, checks `expectedRevision` when supplied (refusing stale deletes with `WIKI_REVISION_CONFLICT` carrying the current page), removes `wiki/<path>`, regenerates `index.md`, and appends a `delete` log line.
- **Page rename/move (`renamePage(fromPath, toPath, expectedRevision?)`)**: validates `fromPath` exists, checks `expectedRevision` when supplied, validates `toPath` is legal and does not already exist (refusing overwrite with `WIKI_REVISION_CONFLICT`), derives or validates `frontmatter.type` from `toPath`'s directory so path and type stay aligned, adds the old slug to `aliases` when not already present, atomically writes `toPath` and removes `fromPath`, rewrites incoming `[[wikilinks]]` and `contradicts` references across every referencing page in `wiki/` (preserving `|display` and `#heading` suffixes), regenerates `index.md`, appends a `rename` log line, and returns `{ page, updatedReferrers }`.
- **Schema editing (`readSchemaWithRevision()`, `writeSchema(text, expectedRevision?)`)**: computes the SHA-256 revision of `<vaultRoot>/AGENTS.md`, refuses stale writes with `WIKI_REVISION_CONFLICT`, writes atomically (enforcing `maxPageChars`), and appends a `schema` log line.

### S2.2 Deterministic Multi-Signal Knowledge Router (`src/router.ts`)

A pure, zero-LLM-call router evaluates `(entries, rules, request, ftsHits)` and returns ranked hits with an explainable trace (`WikiRouteResult`):

1. **Signal 1 — Declarative rules (`routes.yml`)**: for every enabled rule whose declared non-empty predicates all match (`workspace` matches normalized `request.workspace`; `keywords` has at least one match in `request.query`; `tags` matches either a query token or targets pages carrying those tags), resolves `rule.pages` (exact page paths or directory prefixes) and adds score `100 + rule.priority`, setting the requested `mode` (`'full' | 'summary'`) and recording `{ kind: 'rule', ruleId, detail }`.
2. **Signal 2 — Structured metadata match**: extracts normalized tokens from `request.query` (ASCII words of length >= 2, plus CJK runs of length >= 2 and their 2-char bigrams) and `request.workspace` basename; scores exact `title` or `aliases` matches (`+60`), `tags` or path-slug matches (`+35`), and short-token (<3 char) body matches (`+20`). This closes the SQLite FTS5 `trigram` blind spot for short terms.
3. **Signal 3 — FTS5 BM25 hits**: adds precomputed ranked `WikiSearchHit` matches (`+40` decaying by rank down to `+15`), preserving the hit excerpt and recording `{ kind: 'fts', detail }`.
4. **Signal 4 — 1-hop `[[wikilinks]]` expansion**: from the top primary hits (rules/metadata/FTS), expands resolved outgoing links and backlinks one hop (`+12`, forced `mode: 'summary'`, `{ kind: 'link', from }`).

Status rules: pages with `status === 'superseded'` are excluded unless explicitly named by a matched `routes.yml` rule; pages with `status === 'disputed'` or non-empty `contradicts` carry `disputed: true` and their `contradicts` list in the routed output. Pages in `excludePaths` (already delivered in the session) are skipped so turns do not repeat injected content.

**Progressive disclosure packing (`formatRouteFrame`)**: respects `maxPages` (clamped to `autoRouteMaxPages`) and `maxChars` (clamped to `autoRouteMaxChars`). Pages promoted to `mode: 'full'` (an explicit `full` rule, or the highest-scoring primary hit when score >= 60) include frontmatter metadata and body (bounded to fit remaining budget); remaining hits and 1-hop linked pages render as compact catalog cards (`path`, `title`, `type`, `status`, `tags`, `reasons`, and a 160-char lead/excerpt). Every block is wrapped in `<prism-wiki-context paths="...">...</prism-wiki-context>` so session projections can extract injected paths deterministically.

`WikiVaultService.search()` also uses the short-token metadata/body fallback whenever the query contains terms shorter than three characters that FTS5 `trigram` cannot index, so `wiki_search` and Web Search both benefit.

### S2.3 Agent Runtime Auto-Injection and Durable Session Tracking (`src/service.ts`)

`WikiVaultService` keeps `DEFAULT_PROTOCOL` byte-stable in `ctx.systemPrompt.section` (order `2550`) so the cached prompt prefix never churns across turns. New validated `Config` fields (all `Volatile`):

- `autoRouteEnabled: boolean` (default `true`)
- `autoRouteMaxPages: number` (integer >= 1, default `5`)
- `autoRouteMaxChars: number` (integer >= 500, default `6000`)
- `captureCandidatesOnTurnEnd: boolean` (default `true`)
- `candidateMinChars: number` (integer >= 50, default `400`)
- `maxPendingCandidates: number` (integer >= 1, default `50`)
- `maxCandidateChars: number` (integer >= 200, default `8000`)

**Durable per-session state**: binds optional `ctx.sessionProjections` via `ctx.inject(['sessionProjections'], ...)` (registering key `'prismWiki'`, `stateVersion: 1`, folding `user/message` events with `source.kind === 'prism-wiki'` to record `{ injectedPages: string[], schemaDelivered: boolean }` while clearing prior tracking after compaction summary events). When `sessionProjections` is absent (minimal unit harnesses), falls back to a process-local `WeakMap<Agent, SessionWikiState>`.

**`agent/pre-step` tail injection**: calls `await next()` first; when accepted and not aborted, extracts the latest user prompt text from `decision.messages` and `workspace = agent.session.header.cwd`. If `autoRouteEnabled` is true and the vault exists on disk with at least one page, runs `route()` excluding already-injected pages (without creating an empty vault directory on unrelated sessions when `vaultRoot` is unset or absent). When routed hits exist (or `schemaPending` is set from a wiki tool call), delivers at most one tail `user/message` with `source: { kind: 'prism-wiki', form: 'snapshot', sections }` containing any owed `<prism-wiki-schema>` (once per session) and `<prism-wiki-context>`. Vault-level errors (`WikiError`, `WikiVaultError`) inside auto-routing are contained so a malformed `routes.yml` or unconfigured root never fails a turn; unexpected errors still surface.

### S2.4 User-Gated Review Candidates and Independent Review-Compiler Agent (`src/candidates.ts`, `src/service.ts`)

**Candidate store (`<vaultRoot>/.wiki/candidates.json`)**: atomic temp-file + rename JSON store inside plugin-private `.wiki/`. Each `WikiReviewCandidate` records `id`, `title`, `sourceKind` (`'turn' | 'raw-source' | 'manual'`), `sourceRef` (session id or raw path), `workspace`, `summary` (bounded by `maxCandidateChars`), `createdAt`, `status` (`'pending' | 'dispatched' | 'rejected'`), `reviewSessionId`, and `note`. Adding a pending candidate beyond `maxPendingCandidates` evicts the oldest `pending` entry.

**Turn-end candidate capture (`agent/turn-stopping`)**: zero LLM calls and zero writes to `wiki/` or `raw/`. When `captureCandidatesOnTurnEnd` is true, inspects the just-completed turn's user message and final assistant text; skips sessions tagged as wiki-review sessions, skips turns whose combined text is shorter than `candidateMinChars`, and skips turns that already executed `wiki_write` during that turn. Records a deterministic `pending` candidate in `.wiki/candidates.json` awaiting explicit human approval. Storage/vault errors on turn-end capture are contained and logged rather than breaking turn teardown.

**Explicit user approval and Review-Compiler Agent dispatch (`dispatchReview`)**: runs ONLY when explicitly invoked by the operator (Web button `POST /api/prism-wiki/review-dispatch` or `/wiki review`). Binds optional `ctx.agents` and `ctx.agentDefaultModel` via `ctx.inject(...)`. If `ctx.agents` is unavailable, throws `WikiError('PRISM_WIKI_AGENTS_UNAVAILABLE')`. Otherwise mints a fresh `SessionId`, marks it in the active wiki-review session set so it never self-captures, calls `ctx.agents.create({ sessionId, agentOptions, meta: { cwd } })`, and enqueues a structured **Review-then-Compile** prompt via `agent.followup(createUserMessage(...))`:

- For `'candidate'` or `'source'`: instructs the reviewer agent to read `AGENTS.md`, run `wiki_search` and `wiki_read` on related pages, judge whether the material contains durable, non-duplicate knowledge worth compiling, **refuse without writing** if it is ephemeral or redundant, and if approved archive the material into `raw/` (for candidates), compile/update pages with `wiki_write` (maintaining `[[wikilinks]]`, `sources`, `contradicts`), and run `wiki_source integrate`.
- For `'lint'`: instructs the agent to run `wiki_lint`, inspect reported findings, and resolve safe defects according to `AGENTS.md`.
- For `'query'`: instructs the agent to answer the operator's question from the specified or routed wiki pages and optionally file a synthesis page when warranted.

When dispatching a candidate, marks its status `'dispatched'` with `reviewSessionId` and returns `{ sessionId, candidateId }`. Operators can also dismiss a pending candidate (`dismissCandidate(id, note?)`) without launching any agent.

### S2.5 Model Tools and `/wiki` Operator Command

- **Tools (`src/tools.ts`)**: keep the five-tool cap (`wiki_search`, `wiki_read`, `wiki_write`, `wiki_source`, `wiki_lint`) so the cached tool-schema prefix does not grow. `wiki_search` gains short-token (<3 char) recall through `WikiVaultService.search()`. Calling `wiki_write` records the calling `Agent` in a per-turn set so `agent/turn-stopping` does not re-queue the same turn as a pending candidate.
- **Commands (`src/commands.ts`)**: extend `/wiki` (zero tool-schema cost) with:
  - `route <query>` — runs the Knowledge Router using `invocation.agent.session.header.cwd` and prints ranked hits, modes, and signal reasons.
  - `candidates` — lists pending review candidates awaiting operator approval.
  - `review <id-or-raw-path>` — explicitly approves and dispatches a Review-Compiler Agent session for that candidate ID or raw source path.
  - `delete <page>` — deletes a wiki page.
  - `rename <from> <to>` — renames/moves a wiki page and reports updated referring pages.

### S2.6 Host Fetch Routes (`/api/prism-wiki/*`)

All existing six `POST` routes (`list`, `read`, `search`, `save`, `source`, `lint`) remain unchanged and backward-compatible. Add thirteen `POST` exact Fetch routes on `ctx.connection.fetch` under `/api/prism-wiki`, each body-validated with `zod` and answering `WikiResponse<T>`:

- `/route` — `{ query, workspace?, maxPages?, maxChars? }` -> `{ hits, previewText, truncated }`
- `/routes-get` — `{}` -> `{ rules, revision }`
- `/routes-save` — `{ rules, expectedRevision? }` -> `{ rules, revision }`
- `/sources` — `{}` -> `{ sources }`
- `/source-add` — `{ path, text }` -> `{ source }`
- `/candidates` — `{}` -> `{ candidates }`
- `/candidate-add` — `{ title, summary, workspace? }` -> `{ candidate }`
- `/candidate-dismiss` — `{ id, note? }` -> `{ candidate }`
- `/review-dispatch` — discriminated union `{ kind: 'candidate', candidateId } | { kind: 'source', path } | { kind: 'lint' } | { kind: 'query', query, pages? }` -> `{ sessionId, candidateId? }`
- `/delete` — `{ path, expectedRevision? }` -> `{ deleted: true, path }`
- `/rename` — `{ fromPath, toPath, expectedRevision? }` -> `{ page, updatedReferrers }`
- `/schema-get` — `{}` -> `{ text, revision }`
- `/schema-save` — `{ text, expectedRevision? }` -> `{ text, revision }`

### S2.7 Web Knowledge Page Upgrade (`src/client/*`)

All product copy lives in `src/client/locales.ts` (`en` and `zh`); no hardcoded strings. Design stays grounded in the host's `--dsw-alias-*` token system and UI primitives (`Button`, `Input`, `SegmentedTabs`, `DisclosureRow`, `Pill`, `Tag`, `StateDot`, `PathLabel`, `MarkdownText`, `Toast`), with the **Knowledge Routing Workbench** as the signature visual surface:

- **Five center-column tabs**: `Page` | `Routes` | `Sources & Review` | `Search` | `Health & Schema`.
- **Page tab**: keeps the existing tree, reader, wikilinks, backlinks, in-place source viewer, and conflict side-by-side editor; adds inline **Rename/Move** control (target path input + referrer-update toast), two-step **Delete** confirmation, and **"Ask Agent"** handoff on the active page.
- **Routes tab**: top **Live Route Tester** (query + optional workspace input, ranked hit cards showing color-coded signal tags `rule`/`title`/`alias`/`tag`/`fts`/`link`, `full`/`summary` mode pill, `disputed` indicator, and collapsible injected `<prism-wiki-context>` preview); bottom **Declarative Rules Editor** (list of `routes.yml` rules with enable toggle, add/edit/remove form, and optimistic revision save).
- **Sources & Review tab**: top **Pending Review Candidates** queue (turn-captured and manually submitted items, summary preview, explicit **"Approve & Review with Agent"** button that dispatches the Review-Compiler session and reports the session ID, plus **"Dismiss"** and **"Submit Note for Review"**); bottom **Raw Sources** list (showing `integrated` vs `pending` state dot, in-place reader, **"Add Source"** paste/file-upload form, and **"Approve & Review with Agent"** on unintegrated sources).
- **Health & Schema tab**: keeps lint findings with a one-click **"Dispatch Lint Fix Agent"** action, plus an inline **`AGENTS.md` Schema Editor** with optimistic `expectedRevision` conflict display.

### S2.8 Packaging, Mirror Sync, Coverage, and Docs

- Update `packages/prism/prism-wiki/cordis.patch.yml` with the new config defaults.
- Maintain 100% per-file statement/branch/function/line coverage on every gated `packages/prism/prism-wiki/src/` file (`src/client/index.tsx` remains the sole existing exemption in `vitest.config.ts`).
- Build both faces (`tsc -b`, `tsdown` host + client), run `node scripts/smoke.mjs`, and mirror the built package (`lib/`, `cordis.patch.yml`, `package.json`, `LICENSE`, `README.{md,zh.md}`, `README.i18n.yaml`) into `plugins/prism-wiki` so desktop builds ship the latest `0.2.3-alpha.2` bundle.
- Update bilingual docs (`packages/prism/prism-wiki/README.{md,zh.md}`, `plugins/prism-wiki/README.{md,zh.md}`, and this spec pair) and record translation pairing.

## [S3] Scope

- **In scope**: `packages/prism/prism-wiki` (`types.ts`, `vault.ts`, `router.ts`, `candidates.ts`, `search.ts`, `service.ts`, `tools.ts`, `commands.ts`, `web-contract.ts`, `web.ts`, `client/api.ts`, `client/locales.ts`, `client/WikiPage.tsx`, `client/WikiPage.module.css`, `client/index.tsx`, `cordis.patch.yml`, `README.{md,zh.md}`, tests), built mirror `plugins/prism-wiki`, and this bilingual spec pair.
- **Out of scope**: vector embeddings or external rerankers; hidden LLM calls during automatic routing or turn-end capture; Rust/Tauri shell modifications (`setup.rs` already auto-loads `plugins/*`); changes to `@prism/prism-memory`; graph-canvas visualization; Playwright browser harness setup beyond existing jsdom + real Host Loader composition tests.

## Tasks

- [x] T1: Shared types and Vault core extensions (`routes.yml` parser/serializer, `deletePage`, `renamePage` with wikilink rewrite, `readSchemaWithRevision`/`writeSchema`) + unit tests (covers: S2.1; depends: none)
- [x] T2: Deterministic multi-signal Knowledge Router (`src/router.ts`) + short-token search fallback in `WikiVaultService.search()` + unit tests (covers: S2.2; depends: T1)
- [x] T3: Review candidate store (`src/candidates.ts`) + `WikiVaultService` runtime integration (`sessionProjections` dedupe, `agent/pre-step` progressive-disclosure auto-injection, `agent/turn-stopping` zero-LLM candidate capture, `dispatchReview` agent launcher) + config defaults in `cordis.patch.yml` + unit tests (covers: S2.3, S2.4; depends: T1, T2)
- [x] T4: Tools turn-write tracking (`src/tools.ts`) and `/wiki` new subcommands (`route`, `candidates`, `review`, `delete`, `rename`) + unit tests (covers: S2.5; depends: T3)
- [x] T5: Host Fetch routes (`src/web-contract.ts`, `src/web.ts`) for routing, `routes.yml`, sources, candidates, review dispatch, delete/rename, and `AGENTS.md` editing + route and real-Loader composition tests (covers: S2.6; depends: T3)
- [x] T6: Web Knowledge Page upgrade (`src/client/api.ts`, `locales.ts`, `WikiPage.tsx`, `WikiPage.module.css`, `index.tsx`) with Routes Workbench, Sources & Review queue, Page rename/delete/handoff, and Schema editor + client component tests (covers: S2.7; depends: T5)
- [x] T7: 100% per-file coverage audit on `packages/prism/prism-wiki/src`, build host/client artifacts, smoke test, mirror to `plugins/prism-wiki`, update bilingual READMEs and pairing records (covers: S2.8; depends: T4, T6)

## [S4] Acceptance

- [x] `routes.yml` rules parse, validate, serialize, and persist with optimistic `expectedRevision` checks; malformed `routes.yml` is rejected on explicit access without crashing agent turns.
- [x] Knowledge Router combines declarative rules, metadata exact/token matches (including <3-char short terms), FTS5 hits, and 1-hop `[[wikilinks]]`, excludes `superseded` pages unless rule-pinned, flags `disputed`/`contradicts` pages, and formats progressive-disclosure output within `autoRouteMaxChars`.
- [x] `agent/pre-step` injects a single cache-safe tail `<prism-wiki-context>` message when routes match, deduplicates across steps/resumes via `sessionProjections` (with in-memory fallback), and leaves `DEFAULT_PROTOCOL` byte-stable across requests.
- [x] `agent/turn-stopping` records eligible substantive turns as `pending` candidates without calling any LLM or modifying `wiki/`/`raw/`, skips turns that already ran `wiki_write` or are wiki-review sessions, and enforces `maxPendingCandidates`.
- [x] User-approved `dispatchReview` launches an independent Agent session with structured review-then-compile instructions, marks candidates `dispatched` with `reviewSessionId`, and fails cleanly with `PRISM_WIKI_AGENTS_UNAVAILABLE` when `ctx.agents` is absent.
- [x] `deletePage`, `renamePage` (rewriting incoming `[[wikilinks]]` and `contradicts` across referencing pages), and `writeSchema` enforce optimistic revisions and keep `index.md` and `log.md` consistent.
- [x] `/wiki` answers `route`, `candidates`, `review`, `delete`, and `rename` subcommands, and the five-tool cap is preserved.
- [x] All new `/api/prism-wiki/*` Host Fetch routes validate bodies, return `WikiResponse` envelopes, and pass real Loader composition tests.
- [x] Web Knowledge page provides `Page` (with rename/delete/ask), `Routes` (live tester + rules editor), `Sources & Review` (candidates approval/dismissal + raw source list/add/review), `Search`, and `Health & Schema` (lint dispatch + `AGENTS.md` editor), with zero hardcoded copy (`verify-client-ui-i18n` passes).
- [x] `packages/prism/prism-wiki` passes `vitest` with 100% per-file coverage, `tsc -b` on host and client faces, `oxlint`, `node scripts/smoke.mjs`, bilingual pairing checks, and `plugins/prism-wiki` mirrors the freshly built artifacts.
