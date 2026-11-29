# Lineup Reading Parity Implementation Plan

> Use superpowers:executing-plans and the focused regression checks below.

**Goal:** Explain heroes' combat value and show the same lineup overview and navigation in both reading modes.

**Design:** [Approved plan](https://chatgpt.com/space/page_a792ecf76b8881918946bd8a68007a7c)

## Workflow

- [x] Add a replay test covering seasonal card details, supported overview IDs, and absent or explicit modes.
- [x] Draw on the same season's card data for hero writing. Generate a sourced lineup overview in the existing schema with a separate workflow stage. Preserve existing curated overviews and confirm replay of the prior v1 snapshots.

## Storage and reading

- [x] Keep `modes` across canonical save, export, import and new-note proposal review. Report unsupported structural changes in existing per-field proposals. Validate the overview's entity IDs against the note's season.
- [x] Reuse the database overview, card rendering and quick navigation for file notes. Show the same subtitle and mobile section controls in both modes.

## Verification

- [x] Update the existing v1 bundle and its paired trace using the same video and stable field IDs. Confirm known S2 applicability and show the approved unknown-mode label where evidence is missing.
- [x] Run frontend and backend regression tests and verify 11 registered images and navigation against the same v1 in the file and isolated database readers at desktop and mobile widths. The same IDs with no verified image show a text placeholder.
