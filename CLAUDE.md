# Coil

Before building or changing UI, read DESIGN.md.

## Roadmap work

Coil is partway through an eight-sprint roadmap of features inspired by Arc. Before any roadmap work, read **docs/ROADMAP.md**: what each sprint must do, which are done, the rules every sprint follows, what earlier sprints left behind (decisions, database changes, limitations), and what to keep in mind for the next ones.

- One sprint at a time. Plan first and wait for approval, then implement, test and stop for approval again (the full checklist is in ROADMAP.md).
- Each finished sprint has a spec in `docs/specs/`: Sprint 1 `docs/specs/matching.md`, Sprint 2 `docs/specs/notifications.md` (both build on the Apple Pay capture in `docs/specs/captures.md`), Sprint 3 `docs/specs/covers.md`. Update ROADMAP.md's status table and sprint record when a sprint finishes.
- Progress so far: Sprints 1, 2 and 3 are done and released (1.21.42, 1.21.43, 1.21.46); the latest release is 1.21.46. The order is 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 (the owner moved Sprint 3 ahead of Sprint 4). The next sprint is **Sprint 4** (Retroactive categorisation rules), not started. Its considerations, and those for every later sprint, are in ROADMAP.md under "Considerations for future sprints".
- Open owner follow-ups (redacted bank alerts, a Starling alert not registering, alerts not showing in Transactions) are under Sprint 2's "State of the work" in ROADMAP.md.
- Never use the real database (`data/finance.db`). Use `tests/fixtures.ts` and demo databases built in a scratch folder with `scripts/demo.ts`.
- Don't commit, push, release or deploy without approval.

Words for money concepts are defined in GLOSSARY.md. Older decisions are recorded in `docs/adr/`.
