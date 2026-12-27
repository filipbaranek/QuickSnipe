# QuickSnipe — Design (proposal, step 2)

Status: **draft, awaiting approval**. Nothing is implemented yet.

## 0. Assumed answers (correct me if wrong)

| #   | Topic             | Assumption                                                                                                                                                                             |
| --- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Zara URL / locale | Configurable **per shop** (`shops.zara.baseUrl`, default `https://www.zara.com/sk/sk/`: Slovakia, EUR). Text-based sanity checks use per-locale word lists, also in the Zara settings. |
| 2   | Address / card    | Picked by a user-set hint (address name substring, card last 4). If empty → use whatever Zara pre-selects.                                                                             |
| 3   | Delivery          | Configurable per shop: method (`home` / `store` / `pickupPoint`) + optional option label. Default `home`.                                                                              |
| 4   | CVV               | Encrypted vault is built, used only if the checkout page actually asks for CVV.                                                                                                        |
| 5   | Colour            | Watched item = product + colour (`v1` param) + ordered size list.                                                                                                                      |
| 6   | Multiple restocks | Separate orders, **one checkout at a time** (queue).                                                                                                                                   |
| 7   | Price guard       | Optional `maxPrice` per item; flow aborts if price is higher.                                                                                                                          |
| 8   | Quantity          | Adjusted in cart; if limited by the shop → continue with allowed amount + notify.                                                                                                      |
| 9   | Polling           | Default 60 s, minimum 30 s (MV3 `chrome.alarms` floor), ±20 % jitter, exponential back-off on errors (×2, cap 15 min). Purchase runs in a dedicated **foreground** tab.                |
| 10  | Full check        | Removes only the item it added; refuses to start if reference product is already in cart.                                                                                              |
| 11  | Timed drop        | Implemented, see §6.                                                                                                                                                                   |
| 12  | Bundler           | **esbuild** (reasoning in §2).                                                                                                                                                         |

---

## 1. Key web/extension concepts (short, C++/Qt analogies)

- **Service worker (background)**: the extension's "main process", but _not_ long-lived — Chrome kills it after ~30 s idle and restarts it on events (alarm, message, tab update). Think of it as a `QObject` whose instance can be destroyed between slot calls: **all state must live in storage**, never in global variables.
- **Content script**: JS injected into the shop's page. It can read/modify the page DOM, but it dies on every navigation (each checkout page = new instance). Like a plugin loaded into another process.
- **Messaging** (`chrome.runtime.sendMessage` / `chrome.tabs.sendMessage`): async IPC between those two, like Qt signals across a process boundary (QtRemoteObjects / D-Bus). We'll type it with a discriminated union so the compiler checks every message.
- **`async/await`**: coroutines (C++20 `co_await`) on a single-threaded event loop; `Promise<T>` ≈ `QFuture<T>`.
- **`MutationObserver`**: a callback when the DOM tree changes — used instead of `sleep()` to wait for an element to appear.
- **`chrome.storage.local`** (on disk, persistent) vs **`chrome.storage.session`** (in memory, wiped when the browser closes).

**Consequence for the architecture:** the _orchestrator_ (state machine) lives in the service worker and persists every transition; content scripts are stateless "drivers" that execute one command on the current page and report back. That's what makes the flow resumable across page navigations.

```
 ┌──────────── Service worker (background) ────────────┐        ┌──── Content script (per page load) ────┐
 │ Scheduler (alarms) → Triggers → Orchestrator (FSM)  │  msg   │ Registry → ShopAdapter.createDriver()  │
 │ Health runner · Notifications · Settings · Vault    │ ◀────▶ │ PageDriver: getSizes/selectSize/...    │
 │ Shop API checks (JSON, no DOM)                      │        │ DOM utils: waitFor, robustClick, ...   │
 └──────────────────────────┬──────────────────────────┘        └────────────────────────────────────────┘
                            │ chrome.storage (local + session)
                     Popup / Options pages (read storage, send commands)
```

## 2. Build tooling: esbuild

MV3 content scripts **cannot be ES modules**, so each entry point (service worker, content script, popup, options, offscreen) must be a self-contained bundle. esbuild does that with a ~60-line `scripts/build.mjs`: multiple entries, `format: 'iife'` for content, `esm` for the worker, copy `static/` → `dist/`. Builds in milliseconds, one dev dependency, nothing hidden. Vite would need an extension plugin (CRXJS etc.) which adds magic we don't need.

Scripts: `npm run build` → `dist/`, `npm run watch`, `npm test`, `npm run lint`, `npm run typecheck`.

## 3. Folder structure

```
QuickSnipe/
├─ package.json · tsconfig.json · eslint.config.js · .prettierrc · vitest.config.ts
├─ scripts/build.mjs                 esbuild build + static copy + manifest version stamp
├─ static/
│  ├─ manifest.json
│  ├─ icons/  sounds/
├─ src/
│  ├─ core/                          shop-agnostic, no chrome.* where possible (→ unit-testable)
│  │  ├─ adapter.ts                  ShopAdapter / PageDriver interfaces, shared types
│  │  ├─ fsm.ts                      pure state machine: transition table + transition()
│  │  ├─ flow.ts                     pure "what next?" decision per (run state, page) + pay guard
│  │  ├─ steps.ts                    content-side step executor (drives a PageDriver → events)
│  │  ├─ orchestrator.ts             page-ready loop: decide → execute → apply, I/O injected
│  │  ├─ triggers/                   Trigger interface, restock.ts, onPageOpen.ts (timedDrop later)
│  │  ├─ scheduler.ts                interval / jitter / back-off math (pure)
│  │  ├─ health/                     check types, selector checker, report builder, fingerprint compare
│  │  ├─ settings/                   zod schemas, defaults, migrations
│  │  ├─ messages.ts                 typed message union
│  │  ├─ log.ts                      ring-buffer logger with secret redaction
│  │  └─ redact.ts                   strip PII/secrets from logs & HTML snippets
│  ├─ dom/                           content-side helpers: waitFor, robustClick, setInputValue, highlight,
│  │                                 ManifestQuery (selector resolution), probe, capture
│  ├─ crypto/vault.ts                PBKDF2 + AES-GCM secret vault
│  ├─ storage/                       KVStore (chrome / in-memory), settings/run repos, vault service
│  ├─ background/                    service worker: index (event wiring), orchestrator, scheduler
│  │                                 runtime, tabs, notifications, health runner, `qs` debug handle
│  ├─ content/index.ts               finds adapter by hostname, executes driver commands
│  ├─ offscreen/                     tiny offscreen document to play the alert sound (MV3 requirement)
│  ├─ shops/
│  │  ├─ registry.ts                 hostname → adapter
│  │  ├─ selector-adapter/           generic config-driven adapter for simple shops
│  │  └─ zara/
│  │     ├─ selectors.ts             ★ the selector manifest (version + lastVerified) — the file you'll edit most
│  │     ├─ settings.ts              Zara settings schema + defaults (baseUrl, locale, delivery, …)
│  │     ├─ adapter.ts               ZaraAdapter (URL logic, API, checks) + ZaraPageDriver (DOM)
│  │     ├─ api.ts                   unofficial JSON endpoints + zod schemas
│  │     └─ checks.ts                Zara-specific sanity checks
│  └─ ui/
│     ├─ popup/  options/            plain TS + HTML + CSS
│     └─ shared/                     small DOM helpers, settings-form renderer
├─ tests/
│  ├─ e2e/smoke.mjs                  headless Brave + local fake shop (npm run smoke)
│  ├─ unit/                          fsm, scheduler, settings, vault, redact, selector checker
│  └─ fixtures/zara/                 saved HTML from you (product/cart pages);
│     └─ private/                    checkout pages — .gitignored (contain your address)
├─ docs/DESIGN.md
└─ README.md
```

## 4. Settings model (per-shop sections)

Everything is validated with zod on load; a `version` field + migrations keep old stored settings working after updates.

```ts
interface Settings {
  version: number;
  general: {
    dryRun: boolean; // default true until you've tested
    autoPlaceOrder: boolean; // default false
    pollIntervalSec: number; // default 60, min 30
    jitterPct: number; // default 20
    healthCheckEveryHours: number; // default 24, 0 = off
    notifications: { restock: boolean; readyToPay: boolean; failure: boolean; sound: boolean };
    logLevel: 'error' | 'warn' | 'info' | 'debug';
  };
  shops: {
    // ← one section per shop, schema owned by the adapter
    zara: ZaraSettings;
    // futureShop: FutureShopSettings;
  };
  watchList: WatchItem[];
}

// src/shops/zara/settings.ts
interface ZaraSettings {
  enabled: boolean;
  baseUrl: string; // default https://www.zara.com/sk/sk/ — must match manifest host permission
  locale: string; // 'en' | 'cs' | …  selects text word-lists
  referenceProductUrl: string; // for health checks
  delivery: { method: 'home' | 'store' | 'pickupPoint'; optionLabel?: string };
  addressHint?: string;
  cardLast4?: string;
  useCvvFromVault: boolean;
  pollIntervalSecOverride?: number; // optional per-shop override of general.pollIntervalSec
  texts: Record<string, string[]>; // locale word lists, e.g. addToCart: ['Add', 'Přidat']
}

interface WatchItem {
  id: string;
  shopId: ShopId; // 'zara'
  url: string;
  product: ProductRef; // shop-specific id + colour, parsed by adapter
  label: string; // name shown in UI
  sizes: string[]; // [preferred, ...fallbacks]
  quantity: number;
  maxPrice?: number;
  enabled: boolean;
  triggers: TriggerConfig[]; // see §6
}
```

Each adapter exports `settingsSchema` (zod), `defaultSettings` and a small **field descriptor list** (label, type, help text). The options page renders one collapsible section per registered shop from those descriptors, so adding a shop doesn't mean writing new UI.

## 5. Interfaces

The adapter is split in two because of where code runs: the **adapter** works anywhere (URL parsing, JSON API, metadata), while the **driver** exists only inside a content script and touches the DOM. It's like separating the model from the view.

```ts
type ShopId = 'zara' | (string & {});

type PageKind =
  | 'product'
  | 'cart'
  | 'checkout-address'
  | 'checkout-delivery'
  | 'checkout-payment'
  | 'checkout-review'
  | 'order-confirmation'
  | 'login'
  | 'unknown';

interface ShopAdapter<S = unknown> {
  readonly id: ShopId;
  readonly displayName: string;
  readonly hostPatterns: string[]; // must be a subset of manifest host_permissions
  readonly settings: { schema: ZodType<S>; defaults: S; fields: FieldDescriptor[] };
  readonly selectors: SelectorManifest; // §8

  matches(url: URL): boolean;
  classifyUrl(url: URL, s: S): PageKind; // cheap guess from URL; driver confirms via DOM
  parseProductRef(url: URL): ProductRef | null;
  productUrl(ref: ProductRef, s: S): string;

  stockApi?: StockApi<S>; // optional JSON-based stock check
  healthChecks: HealthCheckSpec[]; // §9
  createDriver(doc: Document, s: S, ctx: DriverContext): PageDriver;
}

interface StockApi<S> {
  fetchStock(ref: ProductRef, s: S): Promise<Result<SizeOption[], ApiError>>; // zod-validated; error → DOM fallback
}

interface PageDriver {
  detectPage(): Promise<PageKind>;
  fingerprint(): SiteFingerprint;

  // product page
  getProductInfo(): Promise<ProductInfo>; // name, colour, price {amount, currency}
  getSizes(): Promise<SizeOption[]>; // { label, available, lowStock? }
  selectSize(label: string): Promise<void>;
  addToCart(): Promise<void>; // resolves when the cart confirms (mini-cart / counter change)

  // cart
  setQuantity?(ref: ProductRef, size: string, qty: number): Promise<number>; // returns actual qty
  removeFromCart(ref: ProductRef, size: string): Promise<void>; // used by full health check
  goToCheckout(): Promise<void>;

  // checkout (core calls whichever match the detected page — Zara may merge steps)
  confirmAddress(hint?: string): Promise<StepOutcome>;
  selectDelivery(pref: DeliveryPref): Promise<StepOutcome>;
  selectSavedCard(last4?: string): Promise<StepOutcome>;
  fillCvvIfRequested(getCvv: () => Promise<string | null>): Promise<StepOutcome>;
  locatePlaceOrder(): Promise<Element>; // found, enabled, highlighted — never clicked
  placeOrder(): Promise<void>; // only called by the core when all guards allow it
}

type StepOutcome =
  { status: 'done' | 'skipped' | 'notApplicable' } | { status: 'failed'; reason: string };
```

`DriverContext` gives the driver the shared DOM helpers (`waitFor`, `robustClick`, `setInputValue`), a logger and an abort signal, so the drivers don't each re-implement them.

- **`waitFor(selectorSpec, {timeout, visible, enabled})`** waits with a MutationObserver plus a timeout. It has no fixed sleeps.
- **`robustClick(el)`** scrolls the element into view, then dispatches `pointerdown → mousedown → pointerup → mouseup → click` with real coordinates. React listens for these events at the root, so a bare `.click()` sometimes isn't enough.
- **`setInputValue(el, v)`** uses the native value setter followed by `input`/`change` events. React ignores a plain `el.value = …`.

**`SelectorAdapter`** is the generic config-driven adapter for simple shops. It implements `ShopAdapter` and `PageDriver` entirely from a config object of selector specs and text lists. Zara gets its own class because its UI is React-heavy.

**Registry:** `registerShop(adapter)`; `findAdapter(url)` returns the first adapter whose `matches(url)` is true.

## 6. Triggers

```ts
type TriggerConfig = { kind: 'restock' } | { kind: 'onPageOpen' };
// | { kind: 'timedDrop'; at: number /* epoch ms */; leadSec: number; refreshSec: number; windowMin: number }

interface Trigger<C extends TriggerConfig = TriggerConfig> {
  kind: C['kind'];
  arm(item: WatchItem, cfg: C, ctx: TriggerContext): Promise<void>; // after a passing quick check
  disarm(itemId: string): Promise<void>;
  onEvent(ev: TriggerEvent, item: WatchItem, cfg: C): Promise<'fire' | 'ignore'>;
}
```

- **restock:** the scheduler keeps a `nextDueAt` for each item and reschedules a single `chrome.alarms` alarm for the earliest one. A check calls `stockApi` first. If the API is missing or its response fails validation, the check loads the product page in an inactive tab, reads `getSizes()` and closes the tab. The trigger fires when any size in the item's list is available.
- **onPageOpen:** the content script reports `pageOpened(url, kind)`. If the page matches an enabled item with this trigger, the flow runs in that same tab.
- **timedDrop:** for a drop at a known time. The restock poll (≥ 30 s, default 60 s) is the wrong tool there: it would be on average ~30 s and at worst over a minute late. Instead:
  - An alarm at `at − leadSec` (default 2 min) opens the product page in a **foreground** tab, so you can see it and the page is loaded and logged in.
  - At `at` the tab reloads, timed by a timer in the page itself (alarms can fire late; one is kept as a backstop). It then reloads every `refreshSec` (default 5 s, minimum 3 s, ± jitter) until a wanted size is available. At that point the purchase runs in the same tab.
  - If the size sells out again before it's in the cart, refreshing resumes until the window ends.
  - The burst stops after `windowMin` (default 10 min, maximum 30) or once the run starts. It is a one-shot: afterwards the trigger is spent.
  - This is what a person refreshing at a drop does, bounded in time. If the shop shows a queue or waiting room, the tab waits in it like you would. Nothing bypasses it.
  - The computer's clock must be right (NTP), since `at` is compared with the system time.

**Arming:** an item with the `restock` trigger only becomes **ARMED** after a quick health check passes, either from the last 24 h with an unchanged fingerprint, or a new one. If the check fails, the item goes to **ARM_FAILED** and you get a notification.

## 7. Purchase state machine

Two levels:

- The **watch item status** is `DISABLED → ARMING → ARMED → RUNNING → DONE | ARM_FAILED | ERROR`.
- A **Run** is one purchase attempt. It is an explicit FSM, persisted after every transition in `chrome.storage.session`. That storage survives service-worker restarts but **not** browser restarts, which is intentional: you don't want a half-finished checkout resuming the next morning.

```
WATCHING ──STOCK_FOUND──▶ IN_STOCK ──PAGE(product)──▶ ON_PRODUCT ──SIZE_OK──▶ SIZE_SELECTED
                                                          │                         │ ADDED
                                                   PRICE_TOO_HIGH                    ▼
                                                     / NO_SIZE ─▶ FAILED          IN_CART ──QTY_OK / CHECKOUT_CLICKED──▶ CHECKOUT
                                                                                                                          │
     CHECKOUT  ── PAGE(checkout-address)  ─▶ ADDRESS_OK  ─┐                                                               │
               ── PAGE(checkout-delivery) ─▶ DELIVERY_OK ─┼── (steps in any order Zara presents them; each at most once)  │
               ── PAGE(checkout-payment)  ─▶ PAYMENT_OK  ─┘                                                               │
                                                     ▼                                                                    │
                                              READY_TO_PAY ──(dryRun | healthCheck | !autoPlace)──▶ STOPPED_AT_PAY  (highlight + notify)
                                                     └──(autoPlace && !dryRun && !healthCheck)──▶ ORDER_SUBMITTED ──PAGE(order-confirmation)──▶ ORDER_PLACED
any state ──FAIL(reason) / TIMEOUT / PAGE(login|unknown) / USER_ABORT──▶ FAILED | ABORTED
```

- `transition(run, event): Run | TransitionError` is a pure function over a lookup table, so unit tests can cover every edge. An invalid event, such as `ADDED` while in `WATCHING`, is logged and rejected. It is never silently accepted.
- Every transition appends `{at, from, to, event, detail}` to `run.history`. The popup and the copied report show this history.
- **Resuming across navigations:** after each page load the content script sends `pageReady(kind)`. The orchestrator looks up the active Run for that tab and sends the next command for the current state.
- **Timeouts:** each step has a timeout (default 20 s) and the whole run has a budget (default 4 min). A **retry** of an idempotent step, such as re-detecting the page or re-selecting a size, happens at most twice.
- **Place-order guard (`flow.stopReason`):** the core clicks only if `autoPlaceOrder && !dryRun && run.purpose !== 'healthCheck'` holds, the price is still ≤ `maxPrice`, and the **cart check** passed. Drivers never decide this themselves.
  - **Cart check:** on the cart page, every line is read (product and colour from its link, size, quantity). The run records `CART_CHECKED {verified, otherLines}`.
  - Auto-place requires a verified cart containing only our item, at no more than the wanted quantity. Otherwise the run stops at pay with `cartUnverified` or `cartNotClean`.
  - If the shop caps the quantity lower than wanted, the run continues with what it allowed and notifies you.
  - If the cart is readable and our item is missing, the run fails: add-to-cart silently didn't work.

## 8. Selector manifest (one per shop)

```ts
// src/shops/zara/selectors.ts
export const zaraSelectors = defineManifest({
  version: 1,
  lastVerified: '2026-12-26',
  verifiedOn: 'sk/sk',
  status: 'UNVERIFIED', // until you send real HTML
  pages: {
    product: {
      sizeList: {
        css: [
          '[data-qa-qualifier="size-selector-sizes"]',
          '[role="listbox"][aria-label*="size" i]',
        ],
        expect: { unique: true, visible: true },
      },
      sizeOption: {
        css: ['[data-qa-qualifier="size-selector-sizes-size"]'],
        within: 'sizeList',
        expect: { minCount: 1, text: 'sizeLike' },
      },
      addToCart: {
        css: ['[data-qa-action="add-to-cart"]'],
        expect: { unique: true, visible: true, enabled: true, textKey: 'addToCart' },
      },
      price: {
        css: ['[data-qa-qualifier="price-amount-current"]'],
        expect: { unique: true, parse: 'price' },
      },
    },
    cart: {/* … */},
    checkout: {/* … */},
  },
});
```

- Each entry has **several candidate selectors in priority order**. The report shows which one matched, so you can see when the code is running on a fallback.
- The preference order is `data-qa-*` → `aria-*`/`role` → text match through `texts[locale]`, and **never** generated class names.
- This file is the only place selectors live. Drivers refer to them by key (`sel.product.addToCart`).

## 9. Site compatibility check

Judging, gating and the report are pure code in `core/health.ts`; measuring the page is `dom/check.ts` (reads only, never clicks); `background/health.ts` runs the checks. A result is `pass`, `warn`, `fail` or `skip` (not applicable / not reached).

- **Quick check.** Opens the reference product in an inactive tab and judges every product-page selector of the manifest by its `expect` block: exists, unique, visible, enabled, expected text, price parses, size labels look like sizes. It then reads the sizes the way a purchase would.
  - **Warn** means the check passed only through a fallback selector, or something optional is off.
  - **Fail** means a required selector is missing, ambiguous or has the wrong content.
- **API check** (part of the quick check). Calls the shop's stock endpoint once and validates the response with zod. It never fails the whole check, because stock checks fall back to the page.
- **Full check.** Manual only. It first reads the cart, and refuses to start if the cart can't be read or already holds the reference product. Then it does a real run with `purpose: 'healthCheck'` up to the pay button, measuring the selectors on every page. Paying is refused in `flow.stopReason` whatever the toggles say. Finally it removes the item it added and checks that it's gone.
  - If the browser closes in the middle, the next start tells you to check your cart.
- **Change detection.** The fingerprint is `{ buildId?, bundles, structure }`. `structure` records which candidate matched for each selector marked `stable`. It is compared on every product page you open with the one from the last check that didn't fail.
  - A changed structure shows **"Site updated: re-run the check"** and makes an automatic check due.
  - New bundle names alone are only an informational note, because every deploy changes them.
- **Automatic runs.** `core/health.checkState` decides `ok | unchecked | due | failed`, and `core/item-status.ts` turns that into the item status.
  - A new item waits (`ARMING`) until the check passes. Items that are already armed stay armed while a routine re-check runs.
  - After a failure the items are `ARM_FAILED` and you get a notification. The check is retried after an hour, or after 5 minutes if the page merely didn't load, or right away when you press Start.
  - Without a reference product nothing can be checked: items are armed, marked "not checked".
- **Report UI.** Each step shows green/yellow/red with expandable details. The **Copy report** button copies the report as Markdown, ready to paste to me. The last report and its timestamp are stored and shown next to the watch list.
- **Redaction.** Snippets are cut to about 1.5 kB with `<script>`/`<style>` and input values removed. On checkout pages all text is masked, letters to `x` and digits to `0`, because those pages contain your name, address and card digits. Secrets never reach the logger: `redact.ts` runs on every log line and snippet, and the CVV only ever travels inside one message.
- **Limits (also stated in the UI and README).** A passing check means the selectors matched _at that moment on the reference product_. It can't guarantee other products behave the same, or that a drop isn't disrupted by queueing, bot protection, a session expiry or a site change after the check. The full check can't verify the Pay click itself or anything after it, including 3-D Secure.

## 10. Security

- **Vault.** The salt (16 B), IV (12 B), PBKDF2 settings (SHA-256, **600 000 iterations**, the OWASP figure) and the AES-GCM-256 ciphertext are stored in `storage.local`.
  - **Unlock** derives the key and decrypts. AES-GCM authenticates the data, so a wrong password simply fails to decrypt and needs no extra check value.
  - The decrypted CVV is kept in `storage.session`, which content scripts can't read (the default access level is trusted contexts only). The driver asks the background for it only at the CVV step.
  - **Lock** clears `storage.session`.
- **No card numbers** are stored anywhere.
- **Permissions:**
  - `storage` for settings, state and the vault.
  - `alarms` for polling and periodic checks.
  - `notifications` for desktop alerts.
  - `offscreen` because MV3 service workers can't play audio, so a hidden page plays the sound.
  - `host_permissions: ["https://www.zara.com/*"]` for content scripts and API fetches. It covers every Zara region, so `baseUrl` can be any of them.
  - **Not requested:** `tabs`, `scripting`, `webRequest`, `<all_urls>`. The host permission already exposes the URLs of Zara tabs, and the content scripts are declared statically.
- No bot-protection evasion of any kind. The extension runs in your normal session at human-like speed.

## 11. Testing

Vitest runs the pure core with no browser, and happy-dom provides the DOM where one is needed.

- **Unit tests:** FSM edges, scheduler jitter/back-off, settings schema and migrations, the vault round-trip (Node has WebCrypto), redaction, and the selector checker running against saved fixture HTML.
- Your saved Zara pages become **regression fixtures**, so when a selector breaks, the first step of the fix is a failing test.
- Checkout fixtures stay out of git (`tests/fixtures/*/private/`).

## 12. What I'll need from you (during step 3)

For each page I'll ask for the same things:

- **Ctrl+S "Webpage, Complete"** HTML, or better, DevTools → Elements → right-click `<html>` → _Copy outerHTML_. Copy it after the page has fully rendered.
- **outerHTML of specific elements:** the size list (sold-out and available sizes), the add-to-cart button, the price, the cart line item, and each checkout step's main block plus its continue/pay button.
- **Network:** DevTools → Network → Fetch/XHR, filtered to the product page load. I'll need the URL and a sample response of any request that returns stock or sizes (I'll tell you what to look for).

Pages in order: product (one in stock, one with some sizes sold out), add-to-cart confirmation, cart, each checkout step, the page with the Pay button. **Before sending, blank out** your name, address, phone, email and card digits in the checkout HTML.
