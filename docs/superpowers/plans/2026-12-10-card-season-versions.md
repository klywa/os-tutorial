# Card Season Versions Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans for the implementation and verify each step before proceeding.

**Goal** — Show the selected season first and other available versions of the same card to its right.

**Architecture** — Serve archived card views through the existing seasonal routes with `snapshot=1`. Preserve the S1 card list and image index independently of the daily sync. Return other-season detail rows from a card-scoped endpoint and reuse the existing card detail sections in each column.

**Tech stack** — Python HTTP handlers, JSON release data, React, TypeScript, CSS.

**Design** — [卡牌库跨赛季展示](https://chatgpt.com/space/page_bf55d260f5c48191a44d8ff63b90f908)

## Constraints and review focus

- Keep card search in the selected season and tag administration in the existing S1 controls.
- Resolve ordinary and awakened forms independently. Validate renamed hero identities while allowing tiers to differ.
- Ensure archived S1 detail and images survive a new daily publication and a website export.
- Keep the active card visible during an alternate version request or failure. Ignore late responses for previous selections.
- Keep the selected column on the left and the other seasons on a common background. On narrow screens, scroll within the detail region.

## Tasks

- [x] Add authenticated HTTP coverage for archived S1 routing, bidirectional renamed forms, and S2 cards with no S1 counterpart. Implement `GET /api/cards/{id}/versions?season=S2&snapshot=1` and archive-aware list, detail, and image reads.
- [x] Add the known S1 snapshot in `website-data/seasons/S1` and retain its content-addressed image files in the website export. Verify digests and the two datasets.
- [x] Add component coverage for column order and season-specific detail. Refactor the existing detail sections for reuse in `Cards.tsx`. Bind detail and reference responses to the selected card and season.
- [x] Run card HTTP and tag suites, frontend tests and build, then inspect wide and narrow card layouts. Leave the changes in the current workspace for review.
