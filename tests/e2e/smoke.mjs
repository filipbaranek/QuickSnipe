// End-to-end smoke test (npm run smoke): headless Brave/Chromium loads dist/ as an unpacked
// extension; "www.zara.com" is mapped to a local HTTPS server serving SYNTHETIC pages.
// Never touches the real site or your browser profile (throwaway profile in a temp dir).
// Checks the plumbing: content script ↔ background, triggers, orchestrator, restock watcher.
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
const PRODUCT = 'https://www.zara.com/cz/en/linen-shirt-p01234567.html?v1=364090443';

const productHtml = `<!doctype html><html><head><title>Linen shirt</title></head><body>
<header><a data-qa-id="layout-header-go-to-cart" href="/cz/en/shop/cart">Cart
  <span data-qa-id="layout-header-go-to-cart-items-count">0</span></a></header>
<main>
  <div class="product-detail-info">
    <h1 class="product-detail-info__header-name">Linen shirt</h1>
    <div class="product-detail-info__price"><span class="money-amount__main">1 299 Kč</span></div>
    <button data-qa-action="add-to-cart">Add</button>
  </div>
  <div id="size-panel" hidden>
    <ul class="size-selector-sizes">
      <li class="size-selector-sizes__size"><button data-qa-action="size-out-of-stock"><span class="size-selector-sizes-size__label">S</span><span>Notify me</span></button></li>
      <li class="size-selector-sizes__size"><button data-qa-action="size-in-stock"><span class="size-selector-sizes-size__label">M</span></button></li>
      <li class="size-selector-sizes__size"><button data-qa-action="size-low-on-stock"><span class="size-selector-sizes-size__label">L</span></button></li>
    </ul>
  </div>
</main>
<script>
  const panel = document.getElementById('size-panel');
  const counter = document.querySelector('[data-qa-id="layout-header-go-to-cart-items-count"]');
  document.querySelector('[data-qa-action="add-to-cart"]').addEventListener('click', () => { panel.hidden = false; });
  for (const b of document.querySelectorAll('[data-qa-action="size-in-stock"],[data-qa-action="size-low-on-stock"]'))
    b.addEventListener('click', () => { counter.textContent = String(+counter.textContent + 1); panel.hidden = true; window.__added = b.textContent.trim(); });
</script></body></html>`;
const cartHtml = `<!doctype html><html><body><h1>Cart</h1><p>1 item</p></body></html>`;

const server = https.createServer(
  { key: readFileSync(join(here, 'key.pem')), cert: readFileSync(join(here, 'cert.pem')) },
  (req, res) => {
    const path = (req.url ?? '').split('?')[0];
    const body =
      path === '/cz/en/linen-shirt-p01234567.html'
        ? productHtml
        : path === '/cz/en/shop/cart'
          ? cartHtml
          : null;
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
    `qs.addItem(${JSON.stringify(PRODUCT)}, ['XS', 'M', 'L'], { triggers: ['onPageOpen'] }).then(i => i.label)`,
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
    if (r && ['FAILED', 'ABORTED', 'ORDER_PLACED', 'STOPPED_AT_PAY'].includes(r.state)) break;
  }
  const run = runs.recent[0] ?? runs.active[0];
  if (!run) throw new Error('no run was started');
  console.log(
    `\nRun ${run.id.slice(0, 8)}: final state ${run.state}, size ${run.size}, price ${JSON.stringify(run.price)}`,
  );
  for (const h of run.history)
    console.log(`   ${h.from.padEnd(14)} → ${h.to.padEnd(14)} ${h.event}`);
  console.log('   failure:', JSON.stringify(run.failure));

  const expected =
    run.size === 'M' &&
    run.history.some((h) => h.to === 'IN_CART') &&
    run.state === 'FAILED' &&
    /cart page is not implemented/.test(run.failure?.reason ?? '');
  console.log(
    expected
      ? '\n✓ product step worked end-to-end; stopped at the (not yet implemented) cart step as expected'
      : '\n✗ unexpected outcome',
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
    if (run2 && run2.state === 'FAILED') break;
  }
  console.log(
    `restock (in stock): run trigger ${run2?.trigger}, size ${run2?.size}, state ${run2?.state}`,
  );
  const ok2 =
    run2?.trigger === 'restock' &&
    run2?.size === 'L' &&
    run2?.history.some((h) => h.to === 'IN_CART');
  console.log(
    ok2
      ? '✓ restock found size L and ran the product step in the check tab'
      : '✗ unexpected restock outcome',
  );
  failed ||= !ok2;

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
