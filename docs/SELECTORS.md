# Capturing pages and updating selectors

Shops change their HTML; when that happens the selectors in `src/shops/<shop>/selectors.ts`
stop matching. This page explains how to collect what's needed to fix them.

All commands run in the **service worker console**: `brave://extensions` → QuickSnipe →
"service worker" link → Console tab. They act on the shop tab you are looking at (or the most
recently used one). `qs.help()` lists everything.

## Tools

| Command                                           | What it does                                                                                                                                                                                                                            |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `await qs.probe()`                                | Table of every selector for the current page: ✓ matched / ✗ missing / – optional, which candidate matched, how many elements, sample text.                                                                                              |
| `copy(JSON.stringify(await qs.probe(), null, 1))` | Same, copied to the clipboard.                                                                                                                                                                                                          |
| `copy(await qs.capture())`                        | Copies a cleaned HTML snapshot of the page: no scripts/styles/SVG paths/inline styles, no input values or URL query strings, emails/card numbers scrubbed. On cart/checkout pages **all text is masked** (letters → `x`, digits → `0`). |
| `copy(await qs.capture(false))`                   | Without masking. Only for pages without personal data.                                                                                                                                                                                  |
| `await qs.sizes()`                                | Reads name, price and sizes the way a stock check does.                                                                                                                                                                                 |

Save the clipboard to a file with `wl-paste > file.html` (Wayland) or `xclip -o -selection
clipboard > file.html` (X11), or paste into an editor.

Put captures in **`tests/fixtures/zara/private/`**: that folder is git-ignored. Even product
pages may show your account name in the header, so nothing captured from a logged-in session is
committed. Look a file over before sending it to anyone.

## Zara: product page (needed now)

First set your region: `await qs.setShop('zara', { baseUrl: 'https://www.zara.com/sk/sk/' })`
(use your own country/language).

1. **In-stock product, nothing clicked yet.** Open a basic product with all sizes available
   and wait until it has fully rendered.
   - `await qs.probe()`, then send the table (a screenshot is fine).
   - `copy(await qs.capture())` → `product-instock.html`
2. **Size selector open.** If sizes only show after clicking **Add**, click Add (don't pick a
   size), then run `copy(await qs.capture())` → `product-size-selector.html`, plus
   `await qs.probe()` again.
3. **Partly sold out.** A product where some sizes are sold out / "notify me", with the sizes
   visible → `product-partly-soldout.html`.
4. **After adding.** Pick a size so it's added, and while the confirmation (popup, side panel or
   cart counter) is visible → `product-added.html`. Remove the item from your cart afterwards.
5. **One-size product** (bag, accessory). Tell me: does clicking **Add** put it straight in the
   cart, or does it open something first? (Matters for background stock checks, which may click
   Add to reveal sizes.)
6. **Stock data in the network tab.** DevTools (F12) on the product page → **Network** →
   filter **Fetch/XHR** → reload. Look for requests whose response contains the size names and
   availability (names like `?ajax=true`, `products-details`, `availability`, `stock`). For each:
   right-click → **Copy → Copy URL**, and right-click → **Copy → Copy response** → save as
   `api-<name>.json`. Product data isn't personal, but the request URL may include a session
   token: send only the path. Also open your product URL with `&ajax=true` appended and save
   whatever it shows.
7. Run `await qs.sizes()` on the in-stock product and send the result.

## Zara: cart page (needed now)

Cart captures are masked automatically (letters → `x`, digits → `0`), so your name and address
don't leak. The structure and attributes, which are what I need, stay intact.

1. Put **two different products** in the cart, one of them with quantity 2. Open the cart
   (`…/sk/sk/shop/cart`) and wait until it has rendered.
   - `await qs.probe()`, then send the table.
   - `copy(await qs.capture())` → `cart-two-items.html`
2. Click **+** on one line, wait, then send `copy(await qs.capture())` → `cart-after-plus.html`.
   If the quantity is a dropdown instead of +/−, say so.
3. Remove everything, then capture the **empty cart** → `cart-empty.html`.
4. Tell me what **Pokračovať** (Continue) does: does it go straight to a checkout page, and
   what is that page's URL (path only, e.g. `…/shop/checkout/shipping`)? Does it open a popup
   first, or ask anything (gift wrap, login)?
5. If clicking a line's trash icon asks "are you sure?", say so.

## Zara: checkout

Everything here is masked automatically. **Never click the final button** while capturing.

1. From a cart with one cheap item, click **Pokračovať**. On **every** checkout page, until
   and including the summary page with the final button:
   - write down the URL path (e.g. `…/shop/checkout/shipping`);
   - `await qs.probe()` and `copy(await qs.capture())` → `checkout-1.html`, `checkout-2.html`, …
   - then click Zara's own "Pokračovať" yourself to get to the next page.
2. Tell me the **exact text of the final button** (e.g. "AUTORIZOVAŤ PLATBU"). It is the
   most important word in the whole manifest: it's how QuickSnipe recognizes the final step.
3. Does Zara ask for the **CVV** of your saved card? If so: on which page, and is the field part
   of the Zara page, or inside a box from the payment provider? (In DevTools, right-click the
   field → Inspect: an enclosing `<iframe>` means a provider box. QuickSnipe can't fill those.)
4. Optional, after a real purchase: the URL path of the **order confirmation** page and its
   heading. Without it, QuickSnipe recognizes the confirmation page by its text.

What the checkout driver does on each page: pick the saved address (or the one matching the
"saved address hint"), pick the delivery method, pick the saved card (by last 4 digits if
configured), fill the CVV only if the page asks for it, then click "Pokračovať". It never
types an address or a card number. On the summary page it clicks nothing except, when every
guard allows it, the final button.

## Updating a selector

1. In `src/shops/zara/selectors.ts`, add the new selector as the **first** candidate of the
   key (keep the old ones as fallbacks). Prefer `data-qa-*`, then `aria-*`/`role`, then
   classes. Avoid generated class names (random-looking suffixes).
2. Bump `version`; set `lastVerified` (date) and `verifiedOn` (region, e.g. `sk/sk`).
3. `npm run build`, click ↻ on the extension card, reload the shop tab, `await qs.probe()`.
4. Add the capture as a test fixture if it helps (a sanitized copy outside `private/`).

Words used for text matching (button labels such as "Add"/"Přidat") are in `zaraTexts` in the
same file. They can also be extended without rebuilding:
`await qs.setShop('zara', { texts: { addToCart: ['Přidat do košíku'] } })`.

## Using the site check report

Once a reference product is set (`await qs.setShop('zara', { referenceProductUrl: '…', referenceSize: 'M' })`), `await qs.check()` tests every product-page selector and `copy(await qs.report())` copies a report that names each broken selector, what was found instead, and the HTML around it. Cart and checkout snippets have all text masked.

When adding a selector: mark it `stable: true` only if it is on _every_ page of that kind (it is used to notice redesigns), and `revealedBy: 'sizes'` if it only exists once the size selector is open.
