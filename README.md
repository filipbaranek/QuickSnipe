# QuickSnipe

A personal Chromium extension (Brave, Chrome, Edge) that watches products on e-shops and walks through the checkout for you. Zara is the first supported shop.

> **Status: Zara's selectors are not verified yet.** They are educated guesses, tested only against a made-up copy of the shop. Before relying on QuickSnipe, do the [first setup](#first-setup) and [verify the selectors on the real site](#when-selectors-break-or-were-never-verified). Dry run is on by default, so nothing can be ordered until you turn it off.

QuickSnipe runs in your normal logged-in browser at human-like speed. It does not get around queues, CAPTCHAs or bot protection. Automated buying is probably against the shop's terms, so your account could be restricted.

## Install

You need Node.js 22 or newer.

```sh
npm install
npm run build      # checks the types and builds into dist/
```

1. Open `brave://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `dist` folder.
3. Pin QuickSnipe from the puzzle-piece menu.

After each new build, click the reload icon ↻ on the extension card and reload any open shop tabs.

## First setup

1. In the shop, log in and make sure your account has a **saved address** and a **saved card**. QuickSnipe only selects these; it never types an address or a card number.
2. Open **QuickSnipe → Options → Zara**:
   - Check the region URL (default: `https://www.zara.com/sk/sk/`).
   - Set a **reference product** and size for the site check. Pick something basic that is always in stock.
3. Under **Site check**, run the quick check, then the full check. If something is red, see [When selectors break](#when-selectors-break-or-were-never-verified).
4. If the shop asks for the CVV of your saved card, create a **CVV vault** and switch on "Fill CVV from vault if asked".
5. Do a complete dry run with a product that is in stock, then empty your cart.

## Use

Open a product page, click the QuickSnipe icon, then **Add this product**. Choose the sizes in order of preference and when to buy:

| Trigger                     | What happens                                                                                                                                                                                       |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| It is back in stock         | Checks the product about every 60 s (at least 30 s, slightly random, slower after errors).                                                                                                         |
| I open the product page     | Starts as soon as you open the page.                                                                                                                                                               |
| A drop starts at a set time | Opens the page 2 minutes early, reloads it exactly at the drop time and then every 5 s until a size is available, for up to 10 minutes. Uses your computer's clock, so keep its time synchronized. |

What happens at the final button depends on two switches in **Options → General**:

| Dry run | Place the order automatically | Result                                                                                                          |
| ------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------- |
| on      | any                           | Stops at the final button. Never orders.                                                                        |
| off     | off (default)                 | Stops at the final button, highlights it and notifies you. You click it.                                        |
| off     | on                            | Clicks it, but only if the cart holds exactly your item and the price is within your limit. Otherwise it stops. |

- **Empty your cart before a drop.** With other items in it, nothing is ordered automatically.
- 3-D Secure in your banking app is always up to you.
- After an order the item is switched off, so it is never bought twice.
- Only one purchase runs at a time. One that waits at the final button blocks the others for up to 20 minutes, or until you press **Stop** or close its tab.
- The browser must be running, and the computer awake.

## Site check

| Check            | What it does                                                                                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Quick check      | Opens the reference product in a background tab and tests every selector of the product page, the sizes, and the shop's JSON endpoint. Runs by itself before an item is armed and once a day.                                              |
| Full check       | Adds the reference product to your **real cart**, walks through the checkout, stops at the final button and removes the product again. It never clicks the final button, whatever the switches say. You start it yourself, in the options. |
| Change detection | Compares each product page you visit with the last good check and warns you if the page structure changed.                                                                                                                                 |

If a check fails, your items are not armed and you get a notification. Without a reference product, items are armed unchecked.

**A pass only means that the selectors matched at that moment, on the reference product.** It can't guarantee that other products behave the same, that you are still logged in later, or that a drop has no queue. The final click, 3-D Secure and the order confirmation are never tested.

## When selectors break, or were never verified

Shops change their HTML, and then the selectors in `src/shops/<shop>/selectors.ts` no longer match. That file is the only place to fix.

1. In **Options → Site check**, open the failed report and click **Copy report**. It names each broken selector, what was found instead, and the HTML around it. Text from cart and checkout pages is masked.
2. If that isn't enough, capture the whole page. On `brave://extensions`, click **service worker** on the QuickSnipe card to open its console, then switch to the shop tab and run:

   ```js
   await qs.probe(); // which selectors match on this page
   copy(await qs.capture()); // copies the cleaned HTML; cart and checkout text is masked
   ```

   Save captures in `tests/fixtures/zara/private/`, which git ignores. Look a file over before you send it to anyone: a product page may show your name in the header.

3. In `selectors.ts`, put the new selector **first** in the `css` list and keep the old ones as fallbacks. Prefer `data-qa-*`, then `aria-*` and `role`, then class names.
4. Increase `version` (items are then re-checked before they are armed) and update `lastVerified`, `verifiedOn` and `status`.
5. Rebuild, reload the extension and run the check again.

If only the wording of a button changed, no rebuild is needed: add it under **Options → Zara → Text overrides**, e.g. `addToCart: Pridať do tašky`.

To verify Zara for the first time, capture these pages: a product with some sizes sold out, the open size selector, the page right after adding, the cart with two products, the empty cart, and every checkout page up to the final button. **Don't click the final button.** Also note:

- its exact text, which is how QuickSnipe recognizes the final step;
- the address (path) of each checkout page;
- whether the shop asks for the CVV.

## Add a shop

1. Copy `src/shops/_example/` to `src/shops/<shop>/` and fill in the address patterns, selectors and button words. `src/shops/selector/keys.ts` lists every selector key and which ones are required.
2. Add the adapter to `SHOPS` in `src/shops/registry.ts`.
3. Add `https://<host>/*` to `host_permissions` and `content_scripts` in `static/manifest.json`, and `npm test` will confirm that they match.

The options page, site checks and triggers then work without further code. If one step of the shop is unusual, subclass `SelectorDriver` and override that step, as in `src/shops/zara/driver.ts`. If a shop needs something entirely different, implement `ShopAdapter` and `PageDriver` from `src/core/adapter.ts` yourself.

## Security and permissions

- Card numbers are never stored. The card lives in your shop account.
- The CVV is encrypted with AES-GCM. The key comes from your master password through PBKDF2 (600,000 rounds, random salt and IV). The password is not stored.
- After you unlock the vault, the CVV is kept in memory until you lock it or close the browser. The page gets it only when the checkout asks for it.
- Secrets are removed from logs, and input fields on checkout pages are never read into reports.

| Permission               | Used for                                                          |
| ------------------------ | ----------------------------------------------------------------- |
| `storage`                | Settings, watch list, reports, the encrypted vault                |
| `alarms`                 | Stock checks, timed drops and site checks while the worker sleeps |
| `notifications`          | Desktop notifications                                             |
| `offscreen`              | Playing the sound (a service worker can't)                        |
| `https://www.zara.com/*` | Reading and clicking on Zara pages, in any region                 |

## Known limits

- **One-size products** (bags, accessories) are not supported yet: a stock check clicks "Add" to reveal the sizes, which may add such a product to your cart.
- A CVV field inside a payment provider's frame can't be filled.
- For store or pickup-point delivery, the shop has to remember your last location.
- While a drop is scheduled for an item, its restock checks are paused.

## Development

```sh
npm run watch      # rebuild on every change
npm test           # unit tests
npm run smoke      # drives a real headless browser against a made-up shop, about 1 minute
npm run lint
npm run format
```

`npm run smoke` uses `brave-browser`; set `QS_BROWSER` for another Chromium browser. `node tests/e2e/smoke.mjs drop ui` runs only some scenarios.

| Folder           | Contents                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core`       | Shop-independent logic without browser calls: the state machine (`fsm.ts`), what to do next (`flow.ts`), drops, site-check verdicts, settings |
| `src/background` | The service worker. It owns all state and makes the decisions. The browser stops it when idle, so everything is saved after each step         |
| `src/content`    | Runs inside shop pages and carries out single commands. It is restarted on every page load                                                    |
| `src/dom`        | Waiting, clicking and reading in the page                                                                                                     |
| `src/shops`      | One folder per shop, plus the shared `selector` driver                                                                                        |
| `src/ui`         | Popup and options page                                                                                                                        |

For debugging, type `qs.help()` in the service worker console, or use **Options → History → Copy debug log**.
