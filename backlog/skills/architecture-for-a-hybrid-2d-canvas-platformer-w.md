---
id: architecture-for-a-hybrid-2d-canvas-platformer-w
kind: skill
status: ready
title: "2.5D layered platformer architecture skill (2D canvas + depth layers)"
created: "2026-12-22T03:06:43.065Z"
request: "Architecture for a hybrid 2D-canvas platformer with 3D depth layers (parallax/2…"
tags: []
---
## Requirement / gap
Architecture for a hybrid 2D-canvas platformer with 3D depth layers (parallax/2…

## Options found (links + verdict)
- **danielwh2/ply2d** — [https://github.com/danielwh2/ply2d](https://github.com/danielwh2/ply2d) · adapt — Zero-WebGL 2.5D pixel-art engine (~7 KiB gzip) with importers and a coding-agent skill that explicitly lists Pi — closest match to a canvas-based 2.5D platformer runtime.
- **xikhar/pixelcore** — [https://github.com/xikhar/pixelcore](https://github.com/xikhar/pixelcore) · install — Agent skill for pixel-art games/animations built on depth planes + shaped/material surfaces; useful art/rendering layer, but partially overlaps the installed pixel-game skill.
- **Harshal-Patel-In/interactive-2-5d-parallax** — [https://github.com/Harshal-Patel-In/interactive-2-5d-parallax](https://github.com/Harshal-Patel-In/interactive-2-5d-parallax) · mcp — WebGL/Three.js multiplane parallax engine with agent skill and MCP server — heavier renderer than a 2D canvas, but its layer-splitting/occlusion tooling is worth borrowing conceptually.
- **melonjs/melonJS** — [https://github.com/melonjs/melonJS](https://github.com/melonjs/melonJS) · install — Mature HTML5 2D/3D engine with physics, Tiled/glTF support and a bundled MCP server — a runtime fallback if you want engine-provided parallax and collision rather than hand-rolled canvas code.
- **New skill: 2.5d-layered-platformer** — no link · build — Authoring-only skill that teaches the architecture (layer model, parallax math, depth sorting, 2D-plane collision) and links to the engines above.

## Recommendation
Make this a **skill**, not an extension or MCP server. The gap is architectural knowledge — how to structure a game where gameplay and collision live on a flat 2D plane but rendering is composed from multiple depth layers with parallax, depth-sorted 3D props, and foreground occluders. No new runtime tools are needed to answer that, and the installed `pixel-game` skill covers art/production conventions but not scene-graph, camera, or layering architecture.

Recommended path: **build one focused skill** (`2.5d-layered-platformer`) that owns the architecture, and treat the search results as optional companions rather than the foundation:

1. **Core (build):** the skill's SKILL.md gives a decision tree — pure Canvas2D with manual depth sorting vs. Canvas2D + WebGL/Three background plates vs. full engine — then the layer model (background plates → mid props → gameplay plane → foreground occluders → FX/UI), parallax factor math, camera rig, depth-sort keys, and the rule that physics/collision stay strictly 2D while only *presentation* is layered. That separation is the single thing most 2.5D platformers get wrong.
2. **Adapt `ply2d`** as the concrete runtime reference inside the skill's `references/` folder: it is the only search hit that is explicitly zero-WebGL 2.5D *and* ships a coding-agent skill listing Pi, so its conventions can be lifted directly without pulling in a Three.js dependency. Vendor or link it, don't fork it.
3. **Borrow, don't install, `interactive-2-5d-parallax`:** its layer-splitting / occlusion / bleed-envelope ideas are good reference material for authoring layers, but it targets WebGL/R3F scenes, which contradicts a canvas-first platformer. If you later want programmatic scene scaffolding, wire its MCP server then.
4. **Keep `melonJS` as the escape hatch:** document it in the skill as "pick this if you want physics + Tiled + parallax out of the box," and note its bundled MCP server as the reason to revisit the `mcp` decision if the project grows past hand-rolled rendering.
5. **`pixelcore`** is worth an install only if the art side feels thin; it overlaps the installed `pixel-game` skill, so verify overlap before adding.

Rough effort: **~half a day** for a solid SKILL.md plus 3–4 reference files (layer/camera math, collision-on-2D-plane, asset naming and layer export conventions, engine comparison table). Add **1–2 hours** if you vendor `ply2d` notes and a minimal worked example (one scrolling level with three parallax bands and a depth-sorted prop). Total under a day, no code maintenance burden.

## Design sketch
**Skill folder:** `2.5d-layered-platformer/`

```
2.5d-layered-platformer/
  SKILL.md
  references/
    layer-model.md          # canonical layer stack + z-index / depth-key rules
    parallax-and-camera.md  # parallax factor math, camera follow/shake/deadzone
    collision-2d-plane.md   # AABB/tile collision that ignores depth
    depth-sorting.md        # painter's algorithm, y-sort vs z-sort, occluder cutouts
    engine-options.md       # canvas2d vs ply2d vs melonJS decision table
    asset-conventions.md    # layer export, tile sizes, atlas + padding, PSD/Aseprite split
  examples/
    level-scaffold/         # minimal 3-band parallax + one depth-sorted prop
```

**Frontmatter:** `name: 2.5d-layered-platformer`, `description:` triggers on "2.5D platformer", "parallax", "depth layers", "layered canvas game", "hybrid 2D/3D platformer" — worded to fire when the user asks to *design or restructure* the game, and to defer to `pixel-game` for art production and to `better-ui`/`apple-design` for HUD motion.

**Workflow taught by SKILL.md:**
1. Classify the project: pure 2D, 2.5D parallax-only, or 2.5D with 3D props — output a one-paragraph architecture decision.
2. Fix the invariant: gameplay/collision coordinates are 2D `(x, y)`; depth `z` is presentation-only and never participates in hit tests.
3. Define the layer stack with explicit parallax factors (`0.0` = infinitely far … `1.0` = gameplay plane … `>1.0` = foreground occluders) and per-layer scroll/repeat rules.
4. Specify the camera rig (follow target, deadzone, look-ahead, shake applied per-layer with attenuated amplitude).
5. Specify the render pass order and depth-sort key (y-sort within the gameplay plane; explicit z for props).
6. Specify asset pipeline: one file per layer, tileable bands, transparency for occluders, consistent pixel density.
7. Point at a runtime: hand-rolled Canvas2D, `ply2d`, or `melonJS`.

**Tools/commands/hooks:** none. This is a knowledge skill — no `registerTool`, no slash command, no event handlers, no permissions beyond reading the skill folder. That is deliberate: it stays useful regardless of which runtime the project picks, and it avoids a dependency on any MCP server.

**Optional later extension (only if scaffolding becomes repetitive):** a `scaffold-level` command or MCP call that emits a layer-stack config + placeholder parallax bands, either wrapping `ply2d`'s importers or the `interactive-2-5d-parallax` MCP server. Do not build this up front.

**Relationship to installed skills:** `pixel-game` → how to make the art; this skill → how to compose it into depth layers and drive it. Cross-reference in both directions, and note the `pixelcore` overlap explicitly so the agent does not double-apply art guidance.

## Open questions
- What is the target runtime — plain browser Canvas2D, an existing engine already in the repo, or a desktop wrapper? This decides whether the skill points at hand-rolled code, ply2d, or melonJS.
- Does '3D depth layers' mean parallax background plates only, or also genuinely 3D/rotated props and occluders that need depth sorting? The latter changes the render-pass design substantially.
- Is gameplay strictly on one 2D plane, or do characters move between depth lanes (beat-'em-up style)? Lane movement breaks the 'depth is presentation-only' invariant and needs a different collision model.
- Is physics hand-rolled or should the skill assume a library (matter.js, Planck, engine-provided)?
- What is the art pipeline — Aseprite/PSD layer exports, or separately authored per-layer PNGs? This determines how prescriptive `asset-conventions.md` should be.
- Should the skill ship a runnable example level, or stay documentation-only to avoid maintaining sample code?
- Do you want the optional scaffolding command/MCP path scoped in now, or deferred until the manual workflow proves repetitive?
