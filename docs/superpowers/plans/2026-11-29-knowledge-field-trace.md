# Knowledge Field Trace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** Generate independently readable fields and show their evidence directly.

**Architecture:** Keep the full transcript in the model request as numbered plain text. Project discovery and validated results onto each field's existing node ID. Keep the original request available under collapsible Markdown headings.

**Tech Stack:** Python, React, TypeScript, schema6 JSON.

**Spec:** [Approved design](https://chatgpt.com/space/page_ce50b948b8c481918b9c531a7a2d0fb2)

## Workflow

- [x] Extend the replay regression in `workflow/knowledge_generation/test_run.py` to check full request text and disjoint evidence for sibling fields.
- [x] In `run.py`, format the source section separately, narrow field inputs, and record each field's slot, update and checked evidence. Keep saved legacy runs resumable and source registration intact.
- [x] Update the lineup core rules and verify the workflow and bundle source tests. Populate the canonical default lineup structure so new files can enter proposal review.

## Frontend

- [x] In `KnowledgeTraceDialog.tsx`, show current field results and evidence directly and render the original prompt with nested Markdown heading disclosures.
- [x] Verify heading parsing with fenced content, support old traces, and render the same view in proposals. Run frontend tests and build.

## Video

- [x] Run the updated workflow against the cached BV1VFsb6AEV8 S2 transcript. Verify the note and trace files, check core principles against actual cited segments, and report unresolved facts.
