# Receipts, screenshots and PDF statements

Status: done, 2026-12-11.

## Why

- Receipts end up as photos, and some banks only give PDFs or an app screen. Typing them in is slow and error-prone.
- Coil is local-first: reading them mustn't send them anywhere.

## Decisions

- **Read on the Mac, with the Mac's own frameworks.** A digital PDF's text comes from PDFKit; a photo, a screenshot or a scanned page is read by Vision (`server/reader/scripts.ts`, run through `osascript`). It works offline and nothing leaves the Mac. On a computer without them (Windows), Coil says so and you fill the preview in from the original.
- **The iPhone sends the file to the Mac** over the same private connection; a photo is shrunk on the phone first, the way a picture is kept.
- **One place to drop it: Import.** Three or more dated rows with amounts make it a statement; anything else is a receipt.
- **Nothing is saved before you see it.** A receipt opens with the original beside what was read. A statement becomes the ordinary import preview, with the original above it.
- **What Coil isn't sure of is highlighted, never guessed silently.** A date that reads both ways (03/04) asks which; a missing year says which year it took; a total with no TOTAL line is the largest amount, flagged with the others to choose from; no total at all asks for it. A TOTAL Vision read with low confidence is flagged too. Statement rows with no running balance say money in or out came from their marks (+ or CR is money in), and Flip signs is there.
- **The last TOTAL wins**, so a tip added after the subtotal counts; SUBTOTAL, VAT and change never do.
- **A receipt is kept with its purchase.** Coil offers purchases of that amount within 4 days, Apple Pay captures first, or a new purchase. Keeping it adds the photo to the purchase's pictures and changes nothing else.
- **A statement goes through the same matching as a CSV**, so a PDF row confirms an Apple Pay capture, finds a hand-entered entry or skips a duplicate exactly as a CSV row would.
- **The original is kept.** A photo becomes one of the purchase's pictures; a PDF receipt stays with its purchase and a statement with its import (Undo removes it). Originals nothing was saved from are dropped after a day.

## Where

- `server/reader/read.ts`: getting the text, reading amounts and dates, receipts, statement rows, keeping originals.
- `server/reader/receipts.ts`: purchases a receipt could be for, saving it.
- `web/components/Reader.tsx`, `web/pages/Import.tsx`.
- `tests/reader.test.ts`.
