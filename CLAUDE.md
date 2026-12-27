## Shared theme

Read `theme/DESIGN.md` (the design charter) before designing anything.

`theme/` (theme.css, theme.ts, ThemeSwitch.tsx) is shared by Theatres, On Call, Operations and Clinic.
Do not edit it here: the canonical copy is in the Theatres repo (`theme/`), and its
`scripts/sync-theme.sh` copies it to every app. If the theme needs a change, make it there.

- Colours, fonts, `.label`, `.text-button`, `.priority` chips and the theme switch come from `theme/theme.css`.
- Write this app's own CSS with the tokens (`--paper`, `--surface`, `--lift`, `--ink`, `--graphite`,
  `--hairline`, `--accent`, `--rose`/`--amber`/`--sage` and their `-tint`s, `rgb(var(--shade) / 0.18)` for
  shadows), never literal colours, so it works in dark mode (`<html data-theme="dark">`).
- Settings → Appearance holds the System / Light / Dark switch; Cmd/Ctrl+Shift+L toggles anywhere.

## Shared patient shape

`shared/patient.ts` (copied from Theatres, do not edit here) is the patient shape the other three apps share.
Operations has no patients, so nothing here uses it yet.

## Shared side panel

The side panel is `shared/SidePanel.tsx` with `shared/side-panel.css` (copied from Theatres, like `theme/`: do not
edit them here). `components/Sidebar.tsx` (or the panel block in the main component) only maps this app's data to
it: groups, rows, foot links and actions. Change how the panel looks or behaves in Theatres and sync it.

## Shared input box and dictation

Every main input box (type, dictate, paste or drop a screenshot) is `shared/Composer.tsx` with `shared/composer.css`,
and dictation is `shared/useDictation.ts`; copied from Theatres like `theme/`: do not edit them here. The app puts its own editor inside the Composer and owns the text.
- Dictation cuts the microphone at pauses and keeps each piece on the device (IndexedDB) until its text is back, so
  nothing is lost offline. Space starts and stops it. Give each box a `draftKey` per patient, never shared between patients.
- `app/api/transcribe` and `app/api/dictation` are one line each over `shared/transcribe.ts`: OpenAI
  gpt-4o-transcribe (needs `OPENAI_API_KEY`; without it the mic falls back to the browser's speech recognition), and an
  optional Claude Haiku clean-up, off by default. The surgeon's own words and the clean-up switch are in the
  `shared_settings` table, shared by all four apps (Settings → Dictation, `shared/DictationSettings.tsx`).
- `shared/vocab.ts` holds the built-in specialty words.
- Every box that takes files has the same three: paperclip (Word, PDF, text or an image), photo (the gallery) and
  camera (phones only). `shared/useFileReading.ts` reads them into text via `app/api/read`, one line over
  `shared/reading.ts`, the same in every app: screenshots Tesseract first, Claude when that reading is poor; PDFs
  Claude; Word `mammoth` (needs `tesseract.js` and `mammoth`, Tesseract traced into `/api/read` in next.config.ts).
- In every input box Enter is a new line and Cmd/Ctrl+Enter does the main action (the Composer handles it; don't send on Enter).

## Shared output box

Everything Claude writes for the surgeon to use (letters, op notes, plans, handovers, request lines) is shown in
`shared/OutputBox.tsx` with `shared/output-box.css` (canonical copy in Theatres, synced like `theme/`). Click the text to
edit it in place; it saves as you type (`onChange`). The copy icon in the corner is the only copy: no Copy buttons.
It copies with `shared/copy.ts`, Clinic's technique (a plain HTML copy, <b>/<i>, Arial 11pt, Ctrl+C-style first, plain
text alongside), which pastes formatted into Epic. Use `plain` for text bound for plain fields (request lines, emails).
`CopyIcon` is the same icon on its own, for text shown some other way.

## Shared agent

The agent (bubble bottom right, Cmd/Ctrl+J; floats, pins on wide screens, full screen on phones) is `shared/Agent.tsx`
with `shared/agent.css`, `shared/agent-types.ts` and `shared/agent-server.ts` (canonical copy in Theatres, synced like
`theme/`). `app/api/agent/route.ts` is one line over `agentRoute()` with this app's adapter in `lib/agent.ts`: how to
search, read and write its own records. Keep the adapter in step when records or their text fields change.
- One running conversation per app in the `agent_items` table, until Clear. The chips above the input are what it reads;
  they follow the record on screen, and + / @ add more. The standing words before every request are `agent_about` in
  `shared_settings`.
- It never changes anything itself: changes are cards with Apply / Not now, then Undo; Apply refuses if the text changed
  since. New text comes in an output box. It never sends, deletes or logs anything.

