---
id: 2d-platformer-level-design-and-physics-collision
kind: skill
status: ready
title: "2D platformer level design & physics/collision tuning skill"
created: "2026-12-22T03:08:40.010Z"
request: "2D platformer level design and physics/collision tuning specifics"
tags: []
---
## Requirement / gap
2D platformer level design and physics/collision tuning specifics

## Options found (links + verdict)
- **gamedev-skills/awesome-gamedev-agent-skills — genres/platformer** — [https://github.com/gamedev-skills/awesome-gamedev-agent-skills/blob/main/skills/genres/platformer/SKILL.md](https://github.com/gamedev-skills/awesome-gamedev-agent-skills/blob/main/skills/genres/platformer/SKILL.md) · install — Closest match: jump feel (coyote time, jump buffering, variable height, fall gravity, corner correction), wall jumps, hazards, tiled levels — plus a references/feel-tuning.md.
- **awesome-gamedev-agent-skills — platformer/references/feel-tuning.md** — [https://github.com/gamedev-skills/awesome-gamedev-agent-skills/blob/main/skills/genres/platformer/references/feel-tuning.md](https://github.com/gamedev-skills/awesome-gamedev-agent-skills/blob/main/skills/genres/platformer/references/feel-tuning.md) · install — Companion reference on fixed physics ticks, latched input edges, and binding contact detection to the project's collision system.
- **XeldarAlz/helm — genre-platformer-2d** — [https://skills.lc/XeldarAlz/helm/xeldaralz-helm-claude-skills-genre-platformer-2d-skill-md](https://skills.lc/XeldarAlz/helm/xeldaralz-helm-claude-skills-genre-platformer-2d-skill-md) · adapt — Alternative/secondary source with concrete numbers (e.g. 0.2–0.3s one-way platform drop-through cooldown); merge useful specifics if the primary skill is thin.
- **melonJS** — [https://github.com/melonjs/melonJS](https://github.com/melonjs/melonJS) · adapt — Reference for engine-specific mapping (built-in physics, Tiled maps) if the project targets HTML5/TS; cite as docs, not a dependency.

## Recommendation
This gap is pure knowledge and procedure — it adds no new tools or commands — so a **skill** is the right shape, not an extension or MCP server. There is already a well-matched open skill set: `awesome-gamedev-agent-skills` ships a `platformer` genre skill with a `feel-tuning.md` reference covering exactly the missing surface (coyote time, jump buffering, variable jump height, fall gravity, corner correction, wall jumps, hazards, tiled level construction).

Recommended path: **install** that skill (copy the `skills/genres/platformer/` folder into `3rdparty/`), then do a light **adapt** pass: (1) cross-check the numeric guidance against the `helm` platformer-2d skill and fold in any missing constants (one-way platform drop-through window, ground-snap tolerance); (2) add an engine-mapping reference section so the agent emits working code for the project's actual runtime (Godot `CharacterBody2D`/`move_and_slide`, Unity, Phaser/melonJS, or hand-rolled AABB); (3) add a level-design metrics sheet (jump height/distance in tiles, tile-size normalization, difficulty pacing, safe-teach-then-test cadence, checkpoint spacing).

Relationship to the installed `3rdparty/mengto-design/game-development/pixel-game` skill: that one is about pixel-art production and game look; this one is about mechanics feel and level layout. They are complementary — cross-link them in the description so the agent reaches for both on a platformer task.

Effort: roughly 1–2 hours. ~30 min to install and read, ~45 min to merge constants and write the engine-mapping + level-metrics references, ~15 min to verify the frontmatter description triggers on 'jump feel', 'coyote time', 'platformer level', 'collision tuning'.

## Design sketch
**Package layout** (`3rdparty/gamedev-skills/genres/platformer/`):
- `SKILL.md` — frontmatter `name: platformer`, description mentioning 2D platformer, jump feel, coyote time, jump buffering, variable jump height, wall jumps, hazards, tiled levels, physics/collision tuning, and explicitly pointing to `pixel-game` for art.
- `references/feel-tuning.md` (upstream) — fixed physics ticks, latched input edges, contact detection bound to the project's collision system.
- `references/jump-feel-constants.md` (new, adapted) — a tunable table: gravity up/down, fall-gravity multiplier (~1.5–2.0x), max fall speed, jump velocity, apex hang window, coyote time (~0.08–0.12s), jump buffer (~0.1–0.15s), variable-height velocity cut on release, corner correction nudge (~2–4 px), ground-snap tolerance, one-way platform drop-through cooldown (~0.2–0.3s), wall-jump slide/exit impulse.
- `references/collision.md` (new) — swept AABB vs discrete, resolve-axis order (X then Y) to avoid corner snagging, tile-grid quantization, sub-pixel accumulation, fixed-timestep accumulator pattern, tunneling guard for high speeds.
- `references/level-design.md` (new) — express everything in tiles: measured max jump height/distance, gap widths that are safely clearable, 'teach then test then twist then combine' beat structure, hazard introduction cadence, checkpoint and rest-beat spacing, difficulty curve notes.
- `references/engines.md` (new) — mapping to Godot `CharacterBody2D` (`move_and_slide`, `is_on_floor`), Unity `Rigidbody2D`/`Kinematic`, Phaser arcade physics, melonJS, and hand-rolled loops.

**Workflow taught by SKILL.md:** (1) identify engine and existing physics setup; (2) extract current constants; (3) propose tuned values with the table as a starting point; (4) implement input latching + fixed tick; (5) implement collision resolution order; (6) build/validate level segments against measured jump metrics; (7) produce a playtest checklist (does the jump feel snappy, can I recover from a mistimed jump, does a corner ever snag, does a drop-through ever fail).

**Hooks/commands:** none. No new pi tools, no slash commands, no event handlers.

**Permissions/data:** read-only knowledge skill. Reads/writes only files inside the project; no network access, no credentials, no subprocess execution beyond whatever the agent already uses to run the game.

## Open questions
- Which runtime/engine should the engine-mapping reference target first (Godot, Unity, Phaser, melonJS, or a hand-rolled canvas/TS loop)?
- Should the tuning constants be opinionated defaults (Celeste-like snappy) or presented as ranges with a recommended starting point per genre feel (floaty vs. heavy)?
- Does the user want the skill to also emit runnable reference code (e.g. a minimal AABB + coyote-time controller) or stay purely advisory documentation?
- Is there an existing project in the repo whose physics constants should be captured into the skill as a baseline, and should the skill cross-link `pixel-game` explicitly?
- Do we want a small validation harness (a headless script measuring jump height/distance in tiles) — which would push part of this into an extension — or keep it a pure skill for now?
