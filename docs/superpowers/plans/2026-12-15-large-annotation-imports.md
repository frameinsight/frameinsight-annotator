# Large Annotation Imports Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Resolve #17: import more than 50,000 boxes without losing frames, classes or tracks.
**Architecture:** Remove parser record-count caps while preserving existing byte/structural checks. Keep ordinary operations limited to 50,000 changes. Add a streamed, 256 MiB bounded annotation-import operation endpoint that reuses the existing transactional/idempotent save and compensation logic. Queue large imports as one logical operation so Undo/Redo and recovery stay intact.
**Tech Stack:** React/Zustand/TypeScript, FastAPI/Pydantic/SQLite, pytest/Vitest/Playwright.
**Spec:** https://github.com/frameinsight/frameinsight-annotator/issues/17

## Global Constraints
- Preserve Add/Replace preview confirmation, exact track/frame/class mapping, failed-save retry and single-step Undo/Redo.
- Ordinary editing limits remain unchanged. JSON upload/decode remains 1 GiB and retained state 128 MiB; external text/ZIP byte limits remain in effect.
- No new dependencies. Do not alter user projects or unrelated untracked output/ and tmp/.

## Review Focus
- 50,001+ boxes or entities across native JSON, YOLO and MOT.
- Replacement removal plus insertion exceeding the ordinary operation limit.
- Duplicate retries, stale revisions, invalid records and oversized payloads leave server state intact.
- Undo/Redo, reload recovery and class/track/frame mapping remain exact.
- ZIP exports with more than 30,000 frame label files should not retain the old practical restriction; allow up to 100,000 bounded entries.

### Task 1: Parsers and large import save
Files: backend/app/annotation_import.py, native_annotations.py, large_annotation_import.py (new), main.py; tests/test_large_annotation_import.py (new).
Interface: POST /api/projects/{pid}/operations/annotation-import accepts an Operation-shaped payload up to 256 MiB; regular /operations stays capped.
- [x] Reproduce parser and apply failures with 50,001 boxes and observe RED tests.
- [x] Remove fixed parser caps; implement bounded, atomic, idempotent large import save with compensation.
- [x] Test full mappings, replacement, duplicate retries, failure rollback, payload boundaries and Undo/Redo.

### Task 2: Frontend import and recovery
Files: frontend/src/store.ts, AnnotationImport.tsx, store-large-import.test.ts (new); tests/browser/large-import.spec.ts (new), test fixture helper.
Interfaces: store.importAnnotations(label, changes, baseRevision) preserves normal commit validation and allows a large import; save pump selects the dedicated endpoint for oversized operations and their compensation.
- [x] Write/run failing large import/retry/Undo/Redo store test before implementation.
- [x] Keep ordinary commit limits; enforce the matching byte budget before changing local state.
- [x] Browser-test a real >50,000-box import and reload/Undo/Redo with original frame/class/track assignments.

### Task 3: Verify and release
- [x] Run full backend/frontend suites, build, browser regression checks, and independent review.
- [ ] Update docs and release version; push to main and publish tested Windows/Debian installers.
- [ ] Verify remote CI, release checksums and local deliverables; post resolution on #17.
