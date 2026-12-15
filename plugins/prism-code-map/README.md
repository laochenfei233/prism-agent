# prism-code-map

English | [中文](README.zh.md)

A project-level code map for agents: a durable navigation index that lets a new conversation or agent start from recorded discovery instead of re-deriving the repository's structure.

## Why this exists

One agent's repository survey — entry points, module relationships, test locations, open questions — dies with its conversation. The next agent searches from zero, and after a compaction even the same session re-reads files it already understood. This bundle keeps that discovery in the project workspace, updates it incrementally, and proves which parts of it are still true.

## What it keeps

The state lives beside the code, not in the session log:

| File | Meaning |
|---|---|
| `.dsh/context/code-map.md` | The root index: partitions, their summaries, and the open questions |
| `.dsh/context/maps/<name>.md` | One partition: entry points, key modules, call directions, tests, generated-file boundaries, limitations |
| `.dsh/context/maps/<name>.meta.json` | The sha256 of every file the partition covers, for staleness checks |

The plugin never injects a map file into a prompt. The model reads them with the ordinary `read` tool — those reads are logged like any other — so the map reaches the model only when it is actually consulted.

## Tools

| Tool | Effect |
|---|---|
| `code_map_update` | Writes the root index or one partition (content replaces the target); a partition write records the sha256 of every listed file |
| `code_map_verify` | Re-hashes one partition's files and reports changed, missing, and still-fresh paths |

The system-prompt section tells the model when to read the index, when to update a partition, and to re-survey only the files `code_map_verify` reports stale.

## Configuration

Every bound is **validated at load**, and a value that is present but unusable **fails plugin load**.

| Key | Type | Meaning | Default |
|---|---|---|---|
| `rootMaxChars` | integer ≥ 1 | Character cap on the root index; over-cap writes are rejected so the index stays readable | `12000` |
| `partitionMaxChars` | integer ≥ 1 | Character cap on one partition's markdown | `24000` |
| `maxFilesPerPartition` | integer ≥ 1 | File cap on one partition's hashed set; a larger partition must be split | `100` |

## Boundaries

The map is a navigation index, not an authority: source and tests decide what is true, and a stale entry is re-surveyed, never trusted. Paths are accepted only inside the session's workspace, so an update cannot touch files outside the project. The map never grants execution authority and must not contain secrets, full raw tool output, private user data, or large source excerpts.

## Tests

```sh
npm test            # 10 composed unit tests
```

`vitest.config.ts` reuses the checkout's `tsconfig.base.json` paths facade, so the spec composes the **real** tool runtime — the production registry, the native executor, and a detached session rooted at a temp workspace — rather than a hand-built stand-in.
