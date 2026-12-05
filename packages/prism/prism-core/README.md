---
description: "The Prism family's Host-side core bundle: the family status service with the /prism command, the scheduled curator passes for the memory and wiki plugins, the About settings section, and the official brand client, for users running the Prism family on a dsh profile."
kind: "package-bundle"
---

# @prism/prism-core

English | [中文](README.zh.md)

## Summary

Prism core is the Prism family's Host-side core package. The `ctx.prismCore` service reports which family members are loaded and owns the curator scheduling that runs the memory and wiki hygiene passes once a day on the host schedule service, furnishing the reserved curator sessions with report frames. The `/prism` operator command prints the family report. The client face carries the family's About settings section and the official brand surfaces. The [feature document](../../docs/compose/specs/prism-core.md) records the design; the [subsystem page](../../docs/subsystems/prism-core.md) records the Service Definition.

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
| `curatorHour` | unset | Hour of day (0–23, host time zone) the daily curator passes run at. Unset keeps scheduling off; the family surfaces stay usable. |
| `wikiCuratorAutoReview` | `false` | Whether a wiki curator pass that reports lint findings dispatches one lint review by itself. Candidates are never dispatched automatically. |

Every field is volatile: a change re-arms the scheduling without a restart.

<a id="the-prism-command"></a>
## The `/prism` command

`/prism` prints one line per known family member with its presence and role, plus the curator state. It is inspection a person runs deliberately: it costs no tool schema and the model has no way to invoke it.

<a id="installation"></a>
## Installation

The shipped web composition mounts `@prism/prism-core` through the web-app bundle: one row for the service, one for the `./commands` entry, and the client face rides the service row's `dsh.client` declaration. Source runs resolve the workspace package through the same rows.

<a id="model-experience"></a>
## Model Experience

The service adds model context only indirectly: the Host half schedules sibling hygiene passes and appends their reports as notice frames in the reserved curator sessions, and it issues no model request of its own.

### Curator report frames

#### What the model sees

One `<notice>`-sourced message per delivered pass in a curator session, stating the pass result with counts and denominators.

#### Token effect

One short frame per daily pass, in one dedicated session.

#### KV Cache effect

None outside the curator sessions; ordinary conversations never carry these frames.

### About and brand surfaces

#### What the model sees

Nothing. The About settings section and the sidebar mark, home whale, and their dictionaries are browser presentation only and contribute no model input.

#### Token effect

Zero.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

- Family presence is probed through Host service names, so family members that expose no service (the privacy, progress, guardrails, and session-autoarchive bundles) are not listed.
- The curator passes and the client surfaces are delivered under [prism-core](../../docs/compose/specs/prism-core.md); this README documents each surface as it lands.

<a id="dev-note"></a>
### Dev Note

- The package ships through the web-app bundle rows, so the About section, the brand surfaces, and the curator scheduling load identically in source runs and installed compositions — no out-of-tree mirror and no profile-bundle copy step.
- Cross-plugin calls stay structural: the schedule service, the memory plugin's dream pass, and the wiki vault's lint are narrowed to structural views declared in `src/schedule.ts` and `src/passes.ts`, so a composition without any of them loses only its rows.
- The cordis Service Definition is recorded on the [subsystem page](../../docs/subsystems/prism-core.md); the generated catalog section is hand-projected while `pnpm run gen-cordis-catalog` fails on the thirteen pre-existing `ctx.wikiVault` type-link violations.
