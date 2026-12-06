# TrackOja design (December 2026)

The shop app and the platform console share one look, adapted from the Kreatefolio dashboards: calm neutral
surfaces, 1px borders instead of shadows, and one indigo accent for actions. Light and dark are both fully
designed; the app follows the device unless the person picks one (account menu, top right).

## Rules

1. **The data is the interface.** Chrome is greyscale; figures, tables and lists carry the contrast.
2. **One accent, for action.** `brand` marks primary buttons, links, focus, selection and chart lines. Nothing decorative is indigo.
3. **Colour means state.** `success`, `warn` and `danger` only for health, limits and errors, always next to a word.
4. **Borders, not shadows.** Cards and panels are separated by 1px `line` borders. Only things that float (menus, dialogs, toasts) have a shadow.
5. **Two weights.** 400 and 500 only (`font-semibold` is mapped to 500). Emphasis comes from colour (`ink` vs `ink-2`/`ink-3`).

## Type

- **Geist** for everything, **Geist Serif** for page titles (`PageHeader`, the home greetings), **Geist Mono** for small uppercase labels (`label-mono`), badges, codes and keys.
- Page title: serif 34px (44px from 640px). Panel title: 14px medium. Body: 13–14px. Labels: mono 11px uppercase, 0.08em tracking.

## Shape and size

- Radius: 4px badges · 6px buttons and inputs · 8px cards, panels, rail items · 12px dialogs.
- Controls: 30px (`sm`), 34px (`md`), 40px (`lg`) on computers; 44px+ on phones.

## Shell

- **Top bar** (48px): mark, breadcrumb switchers (name / branch), search pill with Ctrl K, light/dark, account menu.
- **Icon rail** (48px, opens to 208px on hover or focus): grouped pages, Sell at the bottom (F2).
- **Phones**: the rail becomes the bottom tab bar with Scan in the middle; the menu button opens the full list.

## Patterns

- **Card titles** sit in a header strip with a hairline under it: use `CardHead` or `SectionHead` as the first child of a padded card (or give the title row the `card-head` class).
- **Figures** use a mono label above the value (`Stat`, `Tile`, or the `label-mono` class); never a sentence-case label over a big number.
- **Settings** pages: a mono group label, then one bordered panel of rows (name and description left, control right) — wrap the rows in `settings-panel`.
- **Segmented controls** sit in a `bg-tray` track; the chosen option is a raised chip with a hairline (applied automatically).
- **Empty and error states** (`StateBlock`) sit in a dashed box; use `compact` inside a row.
- **Inside a card**, group things with a 1px border, not a grey fill.

## Building blocks

- `Page`, `PageHeader`, `Card`, `CardHead`, `Stat`, `Pill`, `Empty`, `btn()` and `inputClass` in `src/components/kit.tsx`.
- `Tile` (icon square + mono label + value) for identity headers, `dotfield` class for feature panels.
- `TopBar`, `Rail`, `AccountMenu` in `src/components/shell/`.
- Tokens live in `src/styles/tokens.css` (light in `:root`, dark in `:root[data-theme='dark']`) and are bound to Tailwind names in `src/styles/tally.css`. Never write a colour literal in a screen.
