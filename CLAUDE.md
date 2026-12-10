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
