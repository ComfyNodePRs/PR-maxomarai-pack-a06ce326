# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- **TLMS: inline LoRA stack.** New collapsible LoRA section between the prompts and the width/height fields. Dynamic add/remove slots via chevron + `+` / trash icons. Each slot has: filename combo (from ComfyUI's `loras/` folder), `strength_model`, `strength_clip`. State persists in a hidden `loras_json` widget; expanded/collapsed preference in `localStorage["tlms.lorasExpanded"]`.
- **TLMS: `GET /the_last_model_switcher/list_loras` endpoint** — returns available LoRA filenames for the frontend slot combos.

### Changed

- `TheLastModelSwitcher.execute()` now parses `loras_json` and chains each configured LoRA onto the loaded model/clip via `comfy.sd.load_lora_for_models` (in declared order, before ModelSamplingFlux and prompt encoding). Existing workflows without LoRAs are unaffected — default `loras_json="[]"` is a no-op. Missing files, invalid strengths, and zero-strength rows are skipped non-fatally and logged as warnings.

## [0.1.0] — 2026-04-18

### Added

- Initial MVP release of the **Maxomarai Pack**, bundling two tools:
  - **The Last Model Switcher** (TLMS)
  - **Wayfinder**

#### The Last Model Switcher

- One-click model switching with auto-configured CLIP / VAE / resolution /
  sampler settings across SDXL, SD 1.5, Flux 1, Flux 2, SD 3.5, and more.
- Auto-detection of model architecture from safetensors tensor keys.
- AI-powered **Identify Model** flow (preview → Apply/Discard) that proposes
  sampler / scheduler / steps / CFG / guidance / negative-prompt support.
  Nothing is written to `presets.json` until the user confirms. Includes a
  warning when the configured provider is local or AI confidence is
  low/medium.
- AI-powered **Enhance Prompt** — rewrites the positive prompt in the
  selected style (enhance / detailed / concise / creative / fix) or per a
  custom instruction. Apply / Discard flow keeps the original intact until
  the user accepts.
- Four AI providers supported: Anthropic (Claude), OpenAI (GPT), Ollama
  (local), or a custom OpenAI-compatible endpoint.
- Preact + htm + Lucide-icon toolbars replace ~11 stacked buttons with 4
  compact pill-shaped segmented rows (Model / Prompt / Seed / Admin).
- Collapsible enhance options — the `enhance_style` combo and
  `enhance_instruction` textarea are hidden behind a chevron by default,
  with state remembered in `localStorage`.
- Pop-out prompt editor modal for positive/negative prompt editing with
  larger textareas.
- Drag-to-resize (vertical) on all prompt/info textareas with a custom
  purple-gradient grip in the corner, and wheel-scroll isolation so
  hovering a textarea scrolls it instead of zooming the graph.
- AI Provider, AI Model, API Key, and Base URL exposed as first-class
  ComfyUI Settings under **Maxomarai → The Last Model Switcher**.

#### Wayfinder

- Type-colored drag links — when dragging a new connection, the in-progress
  line uses the socket's type color instead of ComfyUI's default green.
- Drag highlight — while dragging a link, unconnected nodes dim and the
  source/target nodes glow in their own color, with the primary link
  pulsing.
- Idle breathing glow on palette-colored nodes (toggleable, adjustable
  intensity + pulse speed).
- Optional glow-color and untyped-link-color overrides, both exposed as
  ComfyUI Settings under **Maxomarai → Wayfinder**.

### Known issues

- Older workflows saved before this refactor may have drifted widget
  indices that land values in wrong slots (e.g. width's `1024` showing up
  in `negative_prompt`). Fix: re-add the TLMS node from the menu and
  re-connect.
