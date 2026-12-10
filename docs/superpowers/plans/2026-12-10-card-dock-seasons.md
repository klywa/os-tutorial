# Card Dock Seasons Implementation Plan

> Use the existing reading-card dock and card snapshot API. Implement in the current workspace and verify browser behavior before handoff.

**Goal** — Switch the open card between seasons from a small tab strip in notes and templates.

**Design** — [右侧卡牌栏赛季切换](https://chatgpt.com/space/page_6e937daa23f4819185e6a90be5f5d72a)

**Architecture** — Share the snapshot path builder with the card library. Group the opened card's verified snapshot responses by season in the preview. Key the preview by the opened card or group, so changing cards restores the originating season.

## Tasks

- [x] Test and share season-specific snapshot detail and counterpart paths in `cardCatalog.ts`.
- [x] Add compact accessible tabs to the shared preview in `EntityCards.tsx`. Respect the open card, ordinary and awakened forms, current search and text selection, and existing tag permissions.
- [x] Confirm the shared component is used in note and template docks and their narrow layouts. Verify renamed heroes, a single-season card, keyboard navigation, retry, and switching back to an originating season on the next card. Run the frontend suite and build.
