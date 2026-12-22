# Coil

Before building or changing UI, read DESIGN.md.

## Roadmap work

Coil is partway through an eight-sprint roadmap of features inspired by Arc. Before any roadmap work, read **docs/ROADMAP.md**: what each sprint must do, which are done, the rules every sprint follows, what earlier sprints left behind (decisions, database changes, limitations), and what to keep in mind for the next ones.

- One sprint at a time. Plan first and wait for approval, then implement, test and stop for approval again (the full checklist is in ROADMAP.md).
- Each finished sprint has a spec in `docs/specs/`: Sprint 1 `docs/specs/matching.md`, Sprint 2 `docs/specs/notifications.md` (both build on the Apple Pay capture in `docs/specs/captures.md`), Sprint 3 `docs/specs/covers.md`, Sprint 4 `docs/specs/rules.md`, Sprint 5 `docs/specs/subscriptions.md`. Update ROADMAP.md's status table and sprint record when a sprint finishes.
- Progress so far: Sprints 1–5 are done and released (1.21.42, 1.21.43, 1.21.46, 1.21.47, 1.21.48); the latest release is 1.21.51 (fixes after Sprint 5; see ROADMAP.md). The order is 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 (the owner moved Sprint 3 ahead of Sprint 4). Sprints 6, 7 and 8 are on hold (the owner's decision, 2026-12-14); if one is picked up, plan it and wait for approval. Sprint 6's exchange-rate provider needs the owner's approval (only currency codes and dates may leave the machine). 1.21.49's fix (split matched purchases) is under ROADMAP.md's "Fixes after Sprint 5". The considerations for every later sprint are in ROADMAP.md under "Considerations for future sprints". The next migration is v44.
- Run TypeScript scripts with `node --import tsx …` (plain `node` can't load the server's code), e.g. `node --import tsx scripts/demo.ts <scratch>/demo.db`.
- Open owner follow-ups (redacted bank alerts, a Starling alert not registering, alerts not showing in Transactions) are under Sprint 2's "State of the work" in ROADMAP.md.
- Never use the real database (`data/finance.db`). Use `tests/fixtures.ts` and demo databases built in a scratch folder with `scripts/demo.ts`.
- Don't commit, push, release or deploy without approval.

Words for money concepts are defined in GLOSSARY.md. Older decisions are recorded in `docs/adr/`.
