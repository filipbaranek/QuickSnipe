// End-to-end smoke test (npm run smoke): headless Brave/Chromium loads dist/ as an unpacked
// extension; "www.zara.com" is mapped to a local HTTPS server serving SYNTHETIC pages.
// Never touches the real site or your browser profile (throwaway profile in a temp dir).
// Checks the plumbing: content script ↔ background, triggers, orchestrator, restock watcher,
// cart verification and quantity.
// Browser: $QS_BROWSER, default brave-browser (any Chromium-based browser works).
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../../dist');
const here = mkdtempSync(join(tmpdir(), 'quicksnipe-smoke-'));
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    join(here, 'key.pem'),
    '-out',
    join(here, 'cert.pem'),
    '-subj',
    '/CN=www.zara.com',
    '-days',
    '1',
  ],
  { stdio: 'ignore' },
);
const PORT = 8443;
const CDP = 9333;
const PRODUCT = 'https://www.zara.com/sk/sk/lnena-kosela-p01234567.html?v1=364090443';
const PATHS = {
  product: '/sk/sk/lnena-kosela-p01234567.html',
  cart: '/sk/sk/shop/cart',
  shipping: '/sk/sk/shop/checkout/shipping',
  payment: '/sk/sk/shop/checkout/payment',
  summary: '/sk/sk/shop/checkout/summary',
  confirmation: '/sk/sk/shop/checkout/order-confirmation',
  clearCart: '/sk/sk/qs-test-clear-cart',
  drop: '/sk/sk/drop-bunda-p07654321.html',
};
const DROP_PRODUCT = `https://www.zara.com${PATHS.drop}?v1=111222333`;
/** The drop product is sold out until this time; every page load is recorded. */
let dropAt = Infinity;
const dropLoads = [];

// The synthetic shop keeps its cart in localStorage (same origin for all pages).
const productHtml = `<!doctype html><html lang="sk"><head><meta charset="utf-8"><title>Ľanová košeľa</title></head><body>
<header><a data-qa-id="layout-header-go-to-cart" href="${PATHS.cart}">Košík
  <span data-qa-id="layout-header-go-to-cart-items-count">0</span></a></header>
<main>
  <div class="product-detail-info">
    <h1 class="product-detail-info__header-name">Ľanová košeľa</h1>
    <div class="product-detail-info__price"><span class="money-amount__main">29,95 EUR</span></div>
    <button aria-label="Pridať do obľúbených">♡</button>
    <button data-qa-action="add-to-cart">Pridať</button>
  </div>
  <div id="size-panel" hidden>
    <ul class="size-selector-sizes">
      <li class="size-selector-sizes__size"><button data-qa-action="size-out-of-stock"><span class="size-selector-sizes-size__label">S</span><span>Upozorniť ma</span></button></li>
      <li class="size-selector-sizes__size"><button data-qa-action="size-in-stock"><span class="size-selector-sizes-size__label">M</span></button></li>
      <li class="size-selector-sizes__size"><button data-qa-action="size-low-on-stock"><span class="size-selector-sizes-size__label">L</span><span>Posledné kusy</span></button></li>
    </ul>
  </div>
</main>
<script>
  const panel = document.getElementById('size-panel');
  const counter = document.querySelector('[data-qa-id="layout-header-go-to-cart-items-count"]');
  document.querySelector('[data-qa-action="add-to-cart"]').addEventListener('click', () => { panel.hidden = false; });
  for (const b of document.querySelectorAll('[data-qa-action="size-in-stock"],[data-qa-action="size-low-on-stock"]'))
    b.addEventListener('click', () => {
      const size = b.querySelector('.size-selector-sizes-size__label').textContent;
      const cart = JSON.parse(localStorage.getItem('qsCart') || '[]');
      const line = cart.find((l) => l.size === size && l.href === location.pathname + location.search);
      if (line) line.qty++; else cart.push({ size, qty: 1, href: location.pathname + location.search });
      localStorage.setItem('qsCart', JSON.stringify(cart));
      counter.textContent = String(+counter.textContent + 1);
      panel.hidden = true;
    });
</script></body></html>`;

// Cart: renders late (like an SPA) and re-renders everything on each change (like React).
const cartHtml = `<!doctype html><html lang="sk"><head><meta charset="utf-8"><title>Košík</title></head><body>
<main></main>
<script>
  const MAX = 3;
  const cart = JSON.parse(localStorage.getItem('qsCart') || '[]');
  const save = () => localStorage.setItem('qsCart', JSON.stringify(cart));
  function render() {
    const main = document.querySelector('main');
    if (!cart.length) {
      main.innerHTML = '<div class="shop-cart-empty"><h2>Váš košík je prázdny</h2></div>';
      return;
    }
    main.innerHTML = '<div class="shop-cart-items">' + cart.map((l, i) =>
      '<div class="shop-cart-item" data-i="' + i + '">' +
        '<a href="' + l.href + '"><img alt=""></a>' +
        '<a class="shop-cart-item-header__name" href="' + l.href + '">Ľanová košeľa</a>' +
        '<span class="shop-cart-item-details-base__size">' + l.size + ' | ECRU</span>' +
        '<div class="quantity-selector">' +
          '<button class="quantity-selector__decrease" aria-label="Znížiť">−</button>' +
          '<input class="quantity-selector__input" value="' + l.qty + '" readonly>' +
          '<button class="quantity-selector__increase" aria-label="Zvýšiť"' + (l.qty >= MAX ? ' disabled' : '') + '>+</button>' +
        '</div>' +
        '<span class="money-amount__main">29,95 EUR</span>' +
        '<button class="shop-cart-item-actions__delete" aria-label="Odstrániť"><svg></svg></button>' +
      '</div>').join('') + '</div>' +
      '<div class="shop-cart-footer"><button id="shop">Pokračovať v nákupe</button><button id="go">Pokračovať</button></div>';
    for (const el of document.querySelectorAll('.shop-cart-item')) {
      const l = cart[+el.dataset.i];
      el.querySelector('.quantity-selector__increase').onclick = () => { l.qty = Math.min(MAX, l.qty + 1); save(); setTimeout(render, 150); };
      el.querySelector('.quantity-selector__decrease').onclick = () => { l.qty = Math.max(1, l.qty - 1); save(); setTimeout(render, 150); };
      el.querySelector('[aria-label="Odstrániť"]').onclick = () => { cart.splice(+el.dataset.i, 1); save(); render(); };
    }
    document.getElementById('shop').onclick = () => { location.href = '${PATHS.product}'; };
    document.getElementById('go').onclick = () => { location.href = '${PATHS.shipping}'; };
  }
  setTimeout(render, 400);
</script></body></html>`;

// Checkout: shipping → payment → summary → confirmation. Radios behave like React ones.
const page = (title, main, script = '') =>
  `<!doctype html><html lang="sk"><head><meta charset="utf-8"><title>${title}</title></head><body>
<main class="layout-checkout">${main}</main>
<script>
  for (const r of document.querySelectorAll('[role="radio"]'))
    r.addEventListener('click', () => {
      for (const s of r.parentElement.children) s.setAttribute('aria-checked', 'false');
      r.setAttribute('aria-checked', 'true');
      const go = document.getElementById('go');
      if (go) go.disabled = false;
    });
  ${script}
</script></body></html>`;
const shippingHtml = page(
  'Doručenie',
  `<section class="shipping-method"><ul>
     <li role="radio" aria-checked="false">Doručenie domov · 3,95 EUR</li>
     <li role="radio" aria-checked="false">Vyzdvihnutie v obchode · Zadarmo</li></ul></section>
   <section class="shipping-address"><p>Testovacia adresa 1, Bratislava</p></section>
   <div class="checkout-footer"><button id="go" disabled>Pokračovať</button></div>`,
  `document.getElementById('go').onclick = () => { location.href = '${PATHS.payment}'; };`,
);
const paymentHtml = page(
  'Platba',
  `<section class="payment-method"><ul>
     <li role="radio" aria-checked="false">Visa •••• 4242</li>
     <li role="radio" aria-checked="false">PayPal</li></ul></section>
   <div class="checkout-footer"><button id="go" disabled>Pokračovať</button></div>`,
  `document.getElementById('go').onclick = () => { location.href = '${PATHS.summary}'; };`,
);
const summaryHtml = page(
  'Súhrn',
  `<section class="payment-method"><p>Visa •••• 4242</p></section>
   <div class="checkout-footer"><button id="pay">Autorizovať platbu</button></div>`,
  `document.getElementById('pay').onclick = () => {
     localStorage.setItem('qsOrders', String(+(localStorage.getItem('qsOrders') || 0) + 1));
     localStorage.removeItem('qsCart');
     location.href = '${PATHS.confirmation}';
   };`,
);
const confirmationHtml = page('Ďakujeme', '<h1>Ďakujeme za objednávku</h1>');
const clearCartHtml = `<!doctype html><html><body><script>localStorage.removeItem('qsCart');</script>cleared</body></html>`;

const server = https.createServer(
  { key: readFileSync(join(here, 'key.pem')), cert: readFileSync(join(here, 'cert.pem')) },
  (req, res) => {
    const path = (req.url ?? '').split('?')[0];
    if (path === PATHS.drop) {
      dropLoads.push(Date.now());
      const live = Date.now() >= dropAt;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        live
          ? productHtml
          : productHtml.replaceAll(/size-(in-stock|low-on-stock)"/g, 'size-coming-soon"'),
      );
      return;
    }
    const body =
      {
        [PATHS.product]: productHtml,
        [PATHS.cart]: cartHtml,
        [PATHS.shipping]: shippingHtml,
        [PATHS.payment]: paymentHtml,
        [PATHS.summary]: summaryHtml,
        [PATHS.confirmation]: confirmationHtml,
        [PATHS.clearCart]: clearCartHtml,
      }[path] ?? null;
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  },
);
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

const profile = join(here, 'profile');
rmSync(profile, { recursive: true, force: true });
// Refuse to attach to a browser that is already listening (e.g. left over from a crashed run).
const portBusy = await fetch(`http://127.0.0.1:${CDP}/json/version`).then(
  () => true,
  () => false,
);
if (portBusy) {
  console.error(`✗ port ${CDP} is already in use (a leftover test browser?). Stop it and retry.`);
  process.exit(1);
}

// brave-browser is a shell wrapper: start it in its own process group and stop the whole group
// at the end, otherwise the real browser process outlives the wrapper.
const brave = spawn(
  process.env.QS_BROWSER ?? 'brave-browser',
  [
    '--headless=new',
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${CDP}`,
    `--load-extension=${dist}`,
    `--disable-extensions-except=${dist}`,
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    `--host-resolver-rules=MAP www.zara.com:443 127.0.0.1:${PORT}`,
    '--ignore-certificate-errors',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    'about:blank',
  ],
  { stdio: 'ignore', detached: true },
);
const stopBrowser = () => {
  try {
    process.kill(-brave.pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
};
process.on('SIGINT', () => {
  stopBrowser();
  process.exit(130);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = async (path) => (await fetch(`http://127.0.0.1:${CDP}${path}`)).json();

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else events.push(msg);
  };
  const send = (method, params = {}) =>
    new Promise((r) => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', {
      expression: expr,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.result?.exceptionDetails)
      throw new Error(
        JSON.stringify(
          r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails,
        ),
      );
    return r.result?.result?.value;
  };
  return { ws, send, evaluate, events };
}

const DONE_STATES = ['FAILED', 'ABORTED', 'ORDER_PLACED', 'STOPPED_AT_PAY'];
/** Waits until the run of `itemId` reaches a final or parked state. */
async function waitRun(bg, itemId) {
  let run;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const rs = await bg.evaluate('qs.runs()');
    run = rs.active.find((r) => r.itemId === itemId) ?? rs.recent.find((r) => r.itemId === itemId);
    if (run && DONE_STATES.includes(run.state)) break;
  }
  return run;
}
const printRun = (run) => {
  console.log(
    `\nRun ${run.id.slice(0, 8)} (${run.trigger}): ${run.state}${run.stopReason ? ` (${run.stopReason})` : ''}, size ${run.size}, price ${JSON.stringify(run.price)}`,
  );
  for (const h of run.history)
    console.log(`   ${h.from.padEnd(14)} → ${h.to.padEnd(14)} ${h.event}`);
  if (run.failure) console.log('   failure:', JSON.stringify(run.failure));
};

let failed = false;
try {
  let sw;
  for (let i = 0; i < 40 && !sw; i++) {
    await sleep(250);
    try {
      sw = (await getJson('/json/list')).find(
        (t) => t.type === 'service_worker' && t.url.endsWith('/background.js'),
      );
    } catch {
      /* browser starting */
    }
  }
  if (!sw) throw new Error('extension service worker not found (extension did not load)');
  console.log('✓ service worker running:', sw.url);
  const bg = await connect(sw.webSocketDebuggerUrl);
  await bg.send('Runtime.enable');
  await sleep(1000);

  const start = bg.events.filter((e) => e.method === 'Runtime.exceptionThrown');
  if (start.length) throw new Error('exceptions at start-up: ' + JSON.stringify(start));
  console.log('✓ no start-up exceptions');

  console.log('  demoRun →', JSON.stringify(await bg.evaluate('qs.demoRun()')));
  const s = await bg.evaluate(
    'qs.settings().then(r => ({ dryRun: r.settings.general.dryRun, autoPlace: r.settings.general.autoPlaceOrder, warnings: r.warnings }))',
  );
  console.log('  settings →', JSON.stringify(s));

  await bg.evaluate(`qs.set({ logLevel: 'debug', stepTimeoutSec: 8 })`);
  const item = await bg.evaluate(
    `qs.addItem(${JSON.stringify(PRODUCT)}, ['XS', 'M', 'L'], { quantity: 2, triggers: ['onPageOpen'] }).then(i => i.label)`,
  );
  console.log('✓ watch item added:', item);
  await sleep(600);

  // "You open the product page" → on-page-open trigger.
  const browser = await connect((await getJson('/json/version')).webSocketDebuggerUrl);
  await browser.send('Target.createTarget', { url: PRODUCT });

  let runs;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    runs = await bg.evaluate('qs.runs()');
    const r = runs.recent[0] ?? runs.active[0];
    if (r && DONE_STATES.includes(r.state)) break;
  }
  const run = runs.active[0] ?? runs.recent[0];
  if (!run) throw new Error('no run was started');
  printRun(run);

  const has = (r, event) => r?.history.some((h) => h.event === event);
  const expected =
    run.size === 'M' &&
    has(run, 'CART_CHECKED(ok)') &&
    has(run, 'QUANTITY_SET(2/2)') &&
    run.state === 'STOPPED_AT_PAY' &&
    run.stopReason === 'dryRun' &&
    run.checkout.delivery === 'done' &&
    run.checkout.payment === 'done';
  console.log(
    expected
      ? '✓ dry run: product → cart (quantity 2 via "+") → shipping → payment (saved card) → stopped at "Autorizovať platbu"'
      : '✗ unexpected outcome',
  );
  failed = !expected;

  // ---- restock watcher: wanted size sold out → keep watching, probe tab closed ----
  await bg.evaluate(`qs.abort()`);
  const tabsBefore = (await getJson('/json/list')).filter((t) => t.type === 'page').length;
  const soldOut = await bg.evaluate(
    `qs.addItem(${JSON.stringify(PRODUCT)}, ['S'], { triggers: ['restock'], label: 'Sold-out S' }).then(i => i.id)`,
  );
  await sleep(800);
  await bg.evaluate(`qs.checkNow('${soldOut}')`);
  const st1 = await bg.evaluate(
    `chrome.storage.local.get('items.status').then(r => r['items.status']['${soldOut}'])`,
  );
  const tabsAfter = (await getJson('/json/list')).filter((t) => t.type === 'page').length;
  console.log(
    `\nrestock (sold out): status ${st1.status}, source ${st1.lastSource}, message "${st1.message}", next check in ${Math.round((st1.nextDueAt - Date.now()) / 1000)} s, probe tab closed: ${tabsAfter === tabsBefore}`,
  );
  const ok1 =
    st1.status === 'WATCHING' &&
    st1.lastSource === 'dom' &&
    tabsAfter === tabsBefore &&
    st1.nextDueAt - Date.now() > 40_000;
  console.log(
    ok1
      ? '✓ sold-out check keeps watching (jittered ~60 s) and closes its tab'
      : '✗ unexpected sold-out outcome',
  );
  failed ||= !ok1;
  await bg.evaluate(`qs.removeItem('${soldOut}')`);

  // ---- restock watcher: size available → probe tab becomes the run's tab ----
  const inStock = await bg.evaluate(
    `qs.addItem(${JSON.stringify(PRODUCT)}, ['L'], { triggers: ['restock'], label: 'In-stock L' }).then(i => i.id)`,
  );
  await sleep(800);
  await bg.evaluate(`qs.checkNow('${inStock}')`);
  let run2;
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    const rs = await bg.evaluate('qs.runs()');
    run2 =
      rs.recent.find((r) => r.itemId === inStock) ?? rs.active.find((r) => r.itemId === inStock);
    if (run2 && DONE_STATES.includes(run2.state)) break;
  }
  console.log(
    `restock (in stock): run trigger ${run2?.trigger}, size ${run2?.size}, state ${run2?.state}`,
  );
  console.log(
    `   cart check: ${run2?.history.find((h) => h.event.startsWith('CART_CHECKED'))?.event}`,
  );
  const ok2 =
    run2?.trigger === 'restock' &&
    run2?.size === 'L' &&
    has(run2, 'CART_CHECKED(1 other line(s))') && // the 2× M from the first run is still there
    run2?.state === 'STOPPED_AT_PAY';
  console.log(
    ok2
      ? '✓ restock found size L, ran in the check tab, and noticed the other item in the cart'
      : '✗ unexpected restock outcome',
  );
  failed ||= !ok2;

  // ---- auto-place ON, dry run OFF: other items in the cart → must stop at pay ----
  await bg.evaluate(`qs.abort()`);
  await bg.evaluate(`qs.removeItem('${run.itemId}')`);
  await bg.evaluate(`qs.removeItem('${inStock}')`);
  await bg.evaluate(`qs.set({ dryRun: false, autoPlaceOrder: true })`);
  const guarded = await bg.evaluate(
    `qs.addItem(${JSON.stringify(PRODUCT)}, ['M'], { triggers: ['onPageOpen'], label: 'Auto M' }).then(i => i.id)`,
  );
  await sleep(600);
  await browser.send('Target.createTarget', { url: PRODUCT });
  const run3 = await waitRun(bg, guarded);
  printRun(run3);
  const clearCart = () =>
    browser
      .send('Target.createTarget', { url: `https://www.zara.com${PATHS.clearCart}` })
      .then(() => sleep(800));
  const ok3 = run3?.state === 'STOPPED_AT_PAY' && run3?.stopReason === 'cartNotClean';
  console.log(
    ok3
      ? '✓ auto-place ON but the cart held other items: stopped at pay (cartNotClean), not ordered'
      : '✗ the cart guard did not stop the order',
  );
  failed ||= !ok3;

  // ---- auto-place ON, clean cart → places the (synthetic) order ----
  await bg.evaluate(`qs.abort()`);
  await clearCart();
  await browser.send('Target.createTarget', { url: PRODUCT });
  const run4 = await waitRun(bg, guarded);
  printRun(run4);
  const item4 = await bg.evaluate(
    `qs.settings().then(r => r.settings.watchList.find(i => i.id === '${guarded}'))`,
  );
  const ok4 =
    run4?.state === 'ORDER_PLACED' &&
    has(run4, 'ORDER_SUBMITTED') &&
    has(run4, 'CART_CHECKED(ok)') &&
    item4?.enabled === false;
  console.log(
    ok4
      ? '✓ auto-place ON + clean cart: clicked "Autorizovať platbu" once → ORDER_PLACED, item switched off'
      : '✗ unexpected auto-place outcome',
  );
  failed ||= !ok4;

  // ---- timed drop: tab opens early, reloads at the drop time, buys as soon as it's live ----
  await clearCart();
  await bg.evaluate(`qs.set({ dryRun: true, autoPlaceOrder: false })`);
  const announced = Date.now() + 45_000;
  dropAt = announced + 4000; // the shop is a bit late: the first reload still shows "coming soon"
  const dropItem = await bg.evaluate(
    `qs.addItem(${JSON.stringify(DROP_PRODUCT)}, ['M'], { label: 'Drop M', drop: { at: ${announced}, leadSec: 30, refreshSec: 3 } }).then(i => i.id)`,
  );
  await sleep(1000);
  const itemStatus = () =>
    bg.evaluate(
      `chrome.storage.local.get('items.status').then(r => r['items.status']['${dropItem}'])`,
    );
  const scheduled = await itemStatus();
  await sleep(announced - Date.now());
  const run5 = await waitRun(bg, dropItem);
  if (run5) printRun(run5);
  const rel = dropLoads.map((t) => ((t - announced) / 1000).toFixed(1));
  const firstReload = dropLoads.find((t) => t >= announced);
  const reaction = run5 ? run5.startedAt - dropAt : NaN;
  console.log(
    `drop: status before "${scheduled.status}", page loads at T${rel.map((x) => (x >= 0 ? `+${x}` : x)).join(' s, T')} s; run started ${(reaction / 1000).toFixed(1)} s after the shop released it`,
  );
  const ok5 =
    scheduled.status === 'SCHEDULED' &&
    dropLoads[0] < announced && // opened early
    dropLoads.filter((t) => t < announced).length === 1 && // and didn't refresh before T
    firstReload - announced < 1500 && // reloaded right at T
    run5?.trigger === 'timedDrop' &&
    run5?.state === 'STOPPED_AT_PAY' &&
    reaction < 8000;
  console.log(
    ok5
      ? '✓ timed drop: opened early, reloaded at the drop time, kept refreshing, then bought (dry run)'
      : '✗ unexpected timed-drop outcome',
  );
  failed ||= !ok5;

  const logs = await bg.evaluate(
    'qs.logs(40).map(e => `${e.level.padEnd(5)} ${e.scope}: ${e.msg}`)',
  );
  console.log('\nbackground log (last 40):\n  ' + logs.join('\n  '));
  const errs = bg.events.filter((e) => e.method === 'Runtime.exceptionThrown');
  if (errs.length) {
    console.log('exceptions:', JSON.stringify(errs, null, 1));
    failed = true;
  }
  bg.ws.close();
  browser.ws.close();
} catch (e) {
  console.error('✗', e.message);
  failed = true;
} finally {
  stopBrowser();
  server.close();
  await sleep(500);
  rmSync(here, { recursive: true, force: true });
  process.exit(failed ? 1 : 0);
}
