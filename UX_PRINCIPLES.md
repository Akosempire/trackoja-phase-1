# TrackOja UX principles

These rules decide how every TrackOja screen reads and behaves. They sit on top of the visual system in `WAYA_DESIGN_SYSTEM.md` and `DESIGN_SYSTEM_AUDIT.md`. Those files cover colour, type, spacing and components. This file covers words, flow and behaviour.

Our user is a busy shop owner or cashier in Nigeria, often on a phone, often with a customer waiting. Every screen should make sense at a glance to someone who has never read a manual.

## 1. Plain English

- Write like you would explain it to a customer at the counter. Short words, short sentences.
- Say what it does, not how it's built. "Who owes you", not "Receivables". "Change stock", not "Inventory adjustment".
- One idea per sentence. One job per piece of text. A label names the thing; a hint explains it; it doesn't repeat it.
- No tautology. "Selling price: what customers pay" is fine. "Unit price: price per unit" isn't.
- Sentence case everywhere: "Add product", not "Add Product". Proper names (Moniepoint, WhatsApp) keep their capitals.
- Use numbers as digits ("3 cartons"), and money with the naira sign through `formatMoney`.
- Don't use "please", "sorry", "oops", "successfully", or exclamation marks. Be direct and calm.
- Don't abbreviate in prose. "pcs" is fine as a unit a merchant picked, not as our own word.

## 2. One name for each thing

Use the same word for the same thing on every screen, in buttons, headings, toasts, receipts and errors. The glossary at the end is the source of truth. If a business type renames something (a restaurant has "Orders" and "Menu items"), take the name from `businessModules.ts` and use it everywhere for that business.

An action keeps its name through the whole flow. The button "Record sale" gives the toast "Sale recorded". The button "Delete product" asks "Delete this product?" and confirms with "Delete product".

## 3. Quantities, units and prices

- Stock is always counted in the product's own unit (piece, bottle, kg). Show the word, never a bare number: "24 pieces", "1 carton + 17 pcs".
- Every price on a product is for 1 unit: cost price, selling price and wholesale price are all per piece.
- A pack costs the pieces in it × the price per piece, and a carton costs the packs in it × the pack price. The owner can type a lower pack or carton price for a bulk discount. Show the calculation, and what an own price works out to per piece, so nobody has to work it out.
- Use `src/utils/units.ts` (`unitNoun`, `quantityOf`, `unitLabel`) for any unit in text. Never write `${qty} ${unit}` by hand.
- Show what a number means next to it: "₦250 per piece", "Warn me when it falls to 5 pieces".

## 4. Forms

- Ask only what's needed now. Put optional or advanced fields behind a link ("+ Add a wholesale price").
- Order fields the way the person thinks: what it is, then what it costs, then how many you have.
- Every input has a visible label. Placeholders are examples ("e.g. 24"), never the label.
- Put the unit or currency inside the field (₦ before, "per piece" after) instead of in the label.
- Calculate for the person and show the result live ("That's 74 pieces in total").
- Keep defaults sensible so most people can just save.
- Validate when they leave a field or press save. Say what to fix in the field's own error, next to it.
- The main button names the result: "Add product", "Save changes", "Record payment". Never "Submit" or "OK".

## 5. Feedback, errors and empty screens

- After any action, show what changed: a toast for the outcome ("Product saved") or the updated value in place.
- Errors say what happened and what to do next, in the app's voice: "Couldn't save the product. Check your connection and try again." Use `errorMessage()` from `src/utils/errors.ts`. Don't show raw database or server messages.
- Never "Failed to load X" or "Something went wrong". Name the thing and the fix.
- An empty screen invites the next step: "No products yet" with an "Add product" button. Don't leave a blank table.
- Loading keeps the layout's shape (skeletons). Buttons show their own loading state and can't be pressed twice.

## 6. Confirming and undoing

- Only ask "are you sure" for things that can't be undone or that move money. Routine saves don't need a confirmation.
- Use `useConfirm()` (the in-app dialog), never the browser's `confirm()` or `alert()`.
- The confirmation states the consequence and repeats the action's name: title "Delete this customer?", text "Their sales stay in your reports. This can't be undone.", button "Delete customer".
- Destructive buttons use the danger style and sit apart from the main action.

## 7. Speed at the counter

- The sale is the most important flow. Nothing should slow it down: no extra taps, no surprise dialogs.
- Big tap targets (at least 44px), thumbs-first layout on phones, the main action within reach.
- Keyboard and scanner work everywhere on the register.
- Things that need a manager say so up front ("Needs a manager's PIN") rather than failing after the tap.

## 8. Access and permissions

- Hide what someone can't use. If they can see it but not change it, show it read-only and say who can ("Only an owner or manager can change prices").
- Never link to a screen that will only say "You don't have access".

## 9. Accessibility and devices

- Every control works by keyboard and has an accessible name. Focus is always visible.
- Text and icons meet contrast in light and dark mode (tokens handle this; don't add one-off colours).
- Colour is never the only signal: pair it with a word ("Low stock") or an icon.
- Layouts work at 320px wide with no sideways scrolling. Tables become stacked rows on phones.
- Respect reduced motion.

## 10. Before you ship a screen

1. Read every word out loud. Would a new cashier understand it?
2. Check names against the glossary.
3. Try it on a phone width.
4. Try the empty state, an error, and a slow connection.
5. Tab through it with the keyboard.

## Glossary

| Use | Not | Meaning |
|---|---|---|
| Product | item, SKU, goods | Something you sell. Some businesses rename it (Menu item, Medicine, Fabric) in `businessModules.ts`. |
| Unit | UOM, measure | What 1 of a product is: piece, bottle, kg. Prices and stock are per unit. |
| Pack | pack size, inner, sleeve | Several units sold together (12 bottles). The merchant can call it crate, bag or dozen. Its price is units × the unit price unless it has its own. |
| Carton | case, outer, bulk unit | A bigger box that holds several packs (4 packs = 48 bottles). Its price is packs × the pack price unless it has its own. |
| Selling price | retail price, unit price | What a customer pays for 1 unit. |
| Cost price | buying price, COGS | What you paid for 1 unit. |
| Wholesale price | bulk price, trade price | What a wholesaler pays for 1 unit. |
| Stock | inventory, quantity on hand | How many units you have. |
| Change stock | adjust, adjustment | Correct the stock count by hand. |
| Restock | purchase, procurement | Get more stock in from a supplier. |
| Receive stock | GRN, goods received | Record a delivery from a supplier. |
| Low stock | reorder level, threshold | Stock at or under the warning number. |
| Sell (register) | POS, checkout, terminal | The screen where you ring up a sale. "POS" means the card machine, so don't use it for this screen. |
| Sale | transaction, order | One completed purchase. A restaurant calls it an Order. |
| Till | cash drawer, shift, session | The cash you open with, take in and count at close. |
| Customer | client, buyer | Someone who buys. A tailor calls them Client. |
| Wholesaler | trade customer, B2B | A customer who gets wholesale prices. |
| Who owes you | debtors, receivables | Customers with unpaid credit. |
| Staff | team members, users, employees | People who use the app for your business. |
| Store | branch, outlet, location | One shop. A business can have several stores. |
| Business | organisation, workspace, tenant | The whole account. |
| Subscription | plan, billing, licence | What you pay TrackOja. |
| Delete | remove, destroy | Gone for good. Use "Remove" only when it can be added back (a line from a sale, a photo). |
| Void | cancel, reverse | Undo a whole sale after it was recorded. |
| Refund | return, chargeback | Give money back for some or all of a sale. |
