# Working on TrackOja

Before you change or add any screen, text, label, error, toast or form, read `UX_PRINCIPLES.md` and follow it. For colour, type, spacing, components and the app shell, follow `DESIGN.md` (it replaces the older Waya look in `WAYA_DESIGN_SYSTEM.md`).

The rules that matter most:

- Plain English, sentence case, no "please", "sorry", "successfully" or exclamation marks.
- One name for each thing. Check the glossary at the end of `UX_PRINCIPLES.md` before naming anything.
- Every product price starts from the unit (the piece). A pack's price is pieces × piece price and a carton's is packs × pack price. The owner may type a lower pack or carton price as a bulk discount; show what it works out to per piece.
- Units in text go through `src/utils/units.ts` (`unitNoun`, `quantityOf`, `unitLabel`).
- Errors go through `errorMessage()` in `src/utils/errors.ts`. Never show raw server errors or "Failed to …".
- Confirmations use `useConfirm()` from `src/components/ui/Confirm.tsx`, never `window.confirm` or `alert`.
- Buttons name the result ("Save changes", "Add product"); the toast uses the same words ("Product saved").
- Empty screens offer the next step. Phones at 320px wide must work without sideways scrolling.

Source files use Windows (CRLF) line endings. Keep them.

Run `npx tsc --noEmit` and `npx vitest run` before you finish.
