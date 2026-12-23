# Changelog

All notable changes to `dsh-worker-profiles` are documented in this file.

## [0.4.1] - 2026-12-23

### Added
- Simplified Chinese (`zh`) localization across host prompts, UI, and `locale/zh.json`.
- Automated i18n parity and placeholder checks (`en`, `it`, `zh`) in `test/regression.mjs`.

## [0.4.0] - 2026-12-22

### Added
- Search/filter input inside `FieldSelect` menus with more than 8 options.
- Quick `effort` selector (`default`, `low`, `medium`, `high`) in the role editor.
- Quick JSON Schema preset buttons (`Plan`, `Review`, `Explore`, `Clear`) above the `outputSchema` field.
- **Read-only role** toggle that automatically denies write/edit/delete/shell tools for pinned workers.
- `outputSchema` validation inside the role **Test** button (`schemaCheck` with inline pass/fail feedback).
- In-memory **Recent `role_run` executions** history panel (collapsible, last 50 runs) in Settings.
- Additional optional templates under **New profile**: `Code Review`, `Research`, and `Writing`.
- GitHub Actions CI workflow (`.github/workflows/test.yml`).

### Changed
- Bumped `API_VERSION` to `3`.

## [0.3.0] - 2026-12-22

### Added
- **Generate from description** (`POST /dsh-worker-profiles/generate`) to build a tailored profile using an LLM and the live model catalog, with role-name deduplication and route validation fallback.
- **Template: Classic Developer** option inside **New profile** (`profile.createTemplate`).
- Dynamic `en` / `it` localization for host prompts, tool descriptions, templates, and errors.
- Unsaved-draft role testing with `reasoningEffort` forwarding.
- `API_VERSION` mismatch banner, `dirty` confirmation guards on create/duplicate/generate, and live selector sync via `notifyProfiles()`.
- Explicit validation for `LIMITS.profiles` (40), `LIMITS.roles` (16), and `preset` + `fork` conflicts.
- Automatic cleanup of `assignments.sessions` on `agent/disposed`.
- Scrollable `FieldSelect` and overlay menus with upward flip positioning.
- Awaited atomic disk writes in `persist()`.

## [0.2.0]

### Added
- Global worker profile library, `role_run` and `worker_profile` tools, generic delegation guard, `fork` context, agent presets, JSON `outputSchema` support, Settings page, hero picker, header menu overlay, and `v1 → v2` storage migration.
