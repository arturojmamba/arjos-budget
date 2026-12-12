# Try with demo data

Status: built 2026-12-12.

## What it is

A made-up household (Alex: a year of transactions, bills, budgets, goals, a credit card, a car loan and a Trading 212 ISA) that you can look around and change, without touching your own data. Start it from Settings › Data, or from the first-run guide ("Just looking?"). Leave it from the banner at the top of every page or "Leave demo" in the top bar.

## Decisions

- **Per browser, in memory.** Starting sets a `coil_demo` cookie for that browser and builds the household with `buildDemo` (server/demo.ts, also used by `npm run demo`) into an in-memory SQLite database, in about 0.3s. Your file, backups and Trading 212 never see it. Another browser (your iPhone, say) keeps showing your own data. A restart of Coil rebuilds the demo for a browser still in it; Start again rebuilds it fresh.
- **Yours stays yours:** the passcode, appearance and the desktop app's own controls read your data. The iPhone's Apple Pay captures always go to your data, whatever a browser is looking at.
- **Refused in the demo**, with "Leave the demo to use it with your own": backups (and downloading one), Trading 212 key, sync and reset, account sync, notifications, devices for Tailscale, and capture keys. Everything else works on the demo, including imports.
- **Leaving** clears the cookie and reloads Overview, so nothing from the demo stays on screen.
- The Trading 212 part is loaded through the real sync code fed by a fake Trading 212: no network.

## Where

`server/demo.ts`, `server/app.ts` (`/api/demo`, `/api/demo/start`, `/api/demo/exit`, and the per-request choice of database), `web/components/Demo.tsx`, `tests/demo.test.ts`.
