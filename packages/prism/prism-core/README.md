---
description: "The Prism family's Host-side core bundle: the family status service with the /prism command, the scheduled curator passes for the memory and wiki plugins, the About settings section, and the official brand client, for users running the Prism family on a dsh profile."
kind: "package-reference"
---

# @prism/prism-core

English | [中文](README.zh.md)

## Summary

Prism core is the Prism family's Host-side core package. The `ctx.prismCore` service reports which family members are loaded and owns the curator scheduling that runs the memory and wiki hygiene passes once a day on the host schedule service, furnishing the reserved curator sessions with report frames. The `/prism` operator command prints the family report. The client face carries the family's About settings section and the official brand surfaces. The [feature document](../../../docs/compose/specs/prism-core.md) records the design; the [subsystem page](../../../docs/subsystems/prism-core.md) records the Service Definition.

## Table of Contents

- [Configuration](#configuration)
- [The `/prism` command](#the-prism-command)
- [Installation](#installation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="configuration"></a>
## Configuration

| Field | Default | Meaning |
|---|---|---|
| `curatorEnabled` | `true` | Whether the daily curator passes run at all. Turning this off deletes both owned rows and creates none. |
| `curatorHour` | `4` | Hour of day (0–23, host time zone) the daily curator passes run at. |
| `wikiCuratorAutoReview` | `false` | Whether a wiki curator pass that reports lint findings dispatches one lint review by itself. Candidates are never dispatched automatically. |
| `wikiPromotion` | `true` | Whether the memory pass files each claim it promoted as one pending wiki review candidate with the `memory` origin, for the operator's usual hand approval. |

Every field is volatile: a change re-arms the scheduling without a restart. The Daily patrol tab on the memory page reads and writes these fields through this package's `/api/prism-core` browser routes.

<a id="the-prism-command"></a>
## The `/prism` command

`/prism` prints one line per known family member with its presence and role, plus the curator state. It is inspection a person runs deliberately: it costs no tool schema and the model has no way to invoke it.

<a id="installation"></a>
## Installation

The shipped web composition mounts `@prism/prism-core` through the web-app bundle: one row for the service, one for the `./commands` entry, and the client face rides the service row's `dsh.client` declaration. Source runs resolve the workspace package through the same rows.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the reserved curator sessions this package furnishes: the Host half schedules sibling hygiene passes and appends their reports as one notice frame per delivered pass, and it issues no model request of its own.

#### KV Cache effect

The frames live only in the dedicated curator sessions; ordinary conversations never carry them. The About settings section and the brand surfaces are browser presentation and add no model input.

## Known Limitations and Deferred Work

- Family presence is probed through Host service names, so family members that expose no service (the privacy, progress, guardrails, and session-autoarchive bundles) are not listed.
- The curator passes and the client surfaces are delivered under [prism-core](../../../docs/compose/specs/prism-core.md); this README documents each surface as it lands.

<a id="dev-note"></a>
### Dev Note

- The package ships through the web-app bundle rows, so the About section, the brand surfaces, and the curator scheduling load identically in source runs and installed compositions — no out-of-tree mirror and no profile-bundle copy step.
- Cross-plugin calls stay structural: the schedule service, the memory plugin's dream pass, and the wiki vault's lint are narrowed to structural views declared in `src/schedule.ts` and `src/passes.ts`, so a composition without any of them loses only its rows.
- The cordis Service Definition is recorded on the [subsystem page](../../../docs/subsystems/prism-core.md); the generated catalog section is hand-projected while `pnpm run gen-cordis-catalog` fails on the thirteen pre-existing `ctx.wikiVault` type-link violations.
