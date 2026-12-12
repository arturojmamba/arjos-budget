# Coil

Before building or changing UI, read DESIGN.md.

## Roadmap work

Coil is partway through an eight-sprint roadmap of features inspired by Arc. Before any roadmap work, read **docs/ROADMAP.md**: what each sprint must do, which are done, the rules every sprint follows, what earlier sprints left behind (decisions, database changes, limitations), and what to keep in mind for the next ones.

- One sprint at a time. Plan first and wait for approval, then implement, test and stop for approval again (the full checklist is in ROADMAP.md).
- Each finished sprint has a spec in `docs/specs/` (Sprint 1: `docs/specs/matching.md`). Update ROADMAP.md's status table and sprint record when a sprint finishes.
- Never use the real database (`data/finance.db`). Use `tests/fixtures.ts` and demo databases built in a scratch folder with `scripts/demo.ts`.
- Don't commit, push, release or deploy without approval.

Words for money concepts are defined in GLOSSARY.md. Older decisions are recorded in `docs/adr/`.
