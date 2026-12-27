// End-to-end smoke test (npm run smoke): headless Brave/Chromium loads dist/ as an unpacked
// extension; "www.zara.com" is mapped to a local HTTPS server serving SYNTHETIC pages.
// Never touches the real site or your browser profile (throwaway profiles in a temp dir).
//
// The scenarios are independent (own browser, profile and shop each) and run in parallel.
// Run only some of them: node tests/e2e/smoke.mjs drop restock
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sleep, startBrowser, stopAllBrowsers, until } from './harness.mjs';
import { DROP_PRODUCT, PRODUCT, startShop } from './shop.mjs';

const lineOf = (url, size, qty) => {
  const u = new URL(url);
  return { size, qty, href: u.pathname + u.search };
};
const has = (run, event) => !!run?.history.some((h) => h.event === event);

/** Everything a scenario needs; `check` records one ✓/✗ line. */
function makeContext(b, shop, out) {
  const { bg } = b;
  const DONE = ['FAILED', 'ABORTED', 'ORDER_PLACED', 'STOPPED_AT_PAY'];
  return {
    ...b,
    shop,
    note: (s) => out.lines.push(`  ${s}`),
    check: (ok, text, details) => {
      out.lines.push(`${ok ? '✓' : '✗'} ${text}`);
      if (!ok) {
        out.failed = true;
        if (details !== undefined) out.lines.push(`  got: ${JSON.stringify(details, null, 1)}`);
      }
    },
    addItem: (url, sizes, opts) =>
      bg.evaluate(
        `qs.addItem(${JSON.stringify(url)}, ${JSON.stringify(sizes)}, ${JSON.stringify(opts)}).then(i => i.id)`,
      ),
    status: (id) =>
      bg.evaluate(
        `chrome.storage.local.get('items.status').then(r => (r['items.status'] ?? {})[${JSON.stringify(id)}])`,
      ),
    /** Waits until the item's run reaches a final or parked state. */
    waitRun: async (itemId, not) => {
      let run;
      await until(async () => {
        const rs = await bg.evaluate('qs.runs()');
        run = [...rs.active, ...rs.recent].find((r) => r.itemId === itemId && r.id !== not);
        return run && DONE.includes(run.state);
      }, 40_000);
      if (run) {
        out.lines.push(
          `  run (${run.trigger}): ${run.state}${run.stopReason ? ` (${run.stopReason})` : ''}, size ${run.size}` +
            (run.failure ? `, failure ${JSON.stringify(run.failure)}` : ''),
        );
      }
      return run;
    },
  };
}

const scenarios = {
  // "You open the product page" → full dry run up to the pay button.
  async dryRun({ bg, open, check, addItem, waitRun, status }) {
    const demo = await bg.evaluate('qs.demoRun()');
    check(demo.finalState === 'STOPPED_AT_PAY', 'state machine demo reaches STOPPED_AT_PAY', demo);
    const defaults = await bg.evaluate('qs.settings()');
    const g = defaults.settings.general;
    check(
      g.dryRun === true && g.autoPlaceOrder === false && defaults.warnings.length === 0,
      'fresh install: dry run ON, auto-place OFF, no settings warnings',
      defaults,
    );
    const id = await addItem(PRODUCT, ['XS', 'M', 'L'], {
      quantity: 2,
      triggers: ['onPageOpen'],
    });
    await until(async () => (await status(id))?.status === 'WATCHING');
    await open(PRODUCT);
    const run = await waitRun(id);
    check(
      run?.size === 'M' &&
        has(run, 'CART_CHECKED(ok)') &&
        has(run, 'QUANTITY_SET(2/2)') &&
        run.state === 'STOPPED_AT_PAY' &&
        run.stopReason === 'dryRun' &&
        run.checkout.delivery === 'done' &&
        run.checkout.payment === 'done',
      'dry run: product → cart (quantity 2 via "+") → shipping → payment (saved card) → stopped at "Autorizovať platbu"',
      run,
    );
  },

  async restock({ bg, pages, setCart, check, addItem, status, waitRun }) {
    await setCart([lineOf(PRODUCT, 'M', 2)]); // something else is already in the cart
    const tabsBefore = (await pages()).length;
    const soldOut = await addItem(PRODUCT, ['S'], { triggers: ['restock'], label: 'Sold-out S' });
    await until(async () => (await status(soldOut))?.status === 'WATCHING');
    await bg.evaluate(`qs.checkNow('${soldOut}')`);
    const st = await status(soldOut);
    const tabsAfter = (await pages()).length;
    check(
      st.status === 'WATCHING' &&
        st.lastSource === 'dom' &&
        tabsAfter === tabsBefore &&
        st.nextDueAt - Date.now() > 40_000,
      'sold-out check keeps watching (jittered ~60 s) and closes its tab',
      { st, tabsBefore, tabsAfter },
    );
    await bg.evaluate(`qs.removeItem('${soldOut}')`);

    const inStock = await addItem(PRODUCT, ['L'], { triggers: ['restock'], label: 'In-stock L' });
    await until(async () => (await status(inStock))?.status === 'WATCHING');
    await bg.evaluate(`qs.checkNow('${inStock}')`);
    const run = await waitRun(inStock);
    check(
      run?.trigger === 'restock' &&
        run.size === 'L' &&
        has(run, 'CART_CHECKED(1 other line(s))') &&
        run.state === 'STOPPED_AT_PAY',
      'restock found size L, ran in the check tab, and noticed the other item in the cart',
      run,
    );
  },

  async autoPlace({ bg, open, setCart, orders, check, addItem, status, waitRun }) {
    await setCart([lineOf(PRODUCT, 'L', 1)]);
    await bg.evaluate(`qs.set({ dryRun: false, autoPlaceOrder: true })`);
    const id = await addItem(PRODUCT, ['M'], { triggers: ['onPageOpen'], label: 'Auto M' });
    await until(async () => (await status(id))?.status === 'WATCHING');
    await open(PRODUCT);
    const dirty = await waitRun(id);
    check(
      dirty?.state === 'STOPPED_AT_PAY' &&
        dirty.stopReason === 'cartNotClean' &&
        (await orders()) === 0,
      'auto-place ON but the cart held other items: stopped at pay (cartNotClean), not ordered',
      dirty,
    );

    await bg.evaluate(`qs.abort()`);
    await setCart([]);
    await open(PRODUCT);
    const run = await waitRun(id, dirty?.id);
    const item = await bg.evaluate(
      `qs.settings().then(r => r.settings.watchList.find(i => i.id === '${id}'))`,
    );
    check(
      run?.state === 'ORDER_PLACED' &&
        has(run, 'ORDER_SUBMITTED') &&
        has(run, 'CART_CHECKED(ok)') &&
        item?.enabled === false &&
        (await orders()) === 1,
      'auto-place ON + clean cart: clicked "Autorizovať platbu" once → ORDER_PLACED, item switched off',
      run,
    );
  },

  // Tab opens early, reloads at the drop time, buys as soon as it's live.
  async drop({ shop, note, check, addItem, status, waitRun }) {
    const at = Date.now() + 36_000;
    shop.state.dropAt = at + 4000; // the shop is a bit late: the first reload still shows "coming soon"
    const id = await addItem(DROP_PRODUCT, ['M'], {
      label: 'Drop M',
      drop: { at, leadSec: 30, refreshSec: 3 },
    });
    const before = await until(async () => {
      const s = await status(id);
      return s?.status === 'DISABLED' ? null : s;
    }, 4000);
    await sleep(at - Date.now());
    const run = await waitRun(id);
    const loads = shop.state.dropLoads;
    const firstReload = loads.find((t) => t >= at);
    const reaction = run ? run.startedAt - shop.state.dropAt : NaN;
    const rel = loads.map((t) => `T${t >= at ? '+' : ''}${((t - at) / 1000).toFixed(1)} s`);
    note(
      `page loads at ${rel.join(', ')}; run started ${(reaction / 1000).toFixed(1)} s after the shop released it`,
    );
    check(
      before?.status === 'SCHEDULED' &&
        loads.filter((t) => t < at).length === 1 && // opened early, didn't refresh before T
        firstReload - at < 1500 && // reloaded right at T
        run?.trigger === 'timedDrop' &&
        run.state === 'STOPPED_AT_PAY' &&
        reaction < 8000,
      'timed drop: opened early, reloaded at the drop time, kept refreshing, then bought (dry run)',
      { before, run },
    );
  },

  // The popup and the options page, used like a person would.
  async ui({ bg, open, openUi, check, status, note }) {
    const settings = () => bg.evaluate('qs.settings().then(r => r.settings)');
    const options = await openUi('options.html', { height: 1500 });

    await options.fill('#general-pollIntervalSec', '5');
    const refused = await options.waitText('Not saved');
    await options.fill('#general-pollIntervalSec', '45');
    await until(async () => (await settings()).general.pollIntervalSec === 45);
    await options.fill('#zara-referenceProductUrl', PRODUCT);
    await options.fill('#zara-referenceSize', 'M');
    const s = await until(async () => {
      const x = await settings();
      return x.shops.zara?.referenceSize === 'M' ? x : null;
    });
    check(
      refused && s?.general.pollIntervalSec === 45 && s.shops.zara.referenceProductUrl === PRODUCT,
      'options: settings are saved as you type them, invalid values are refused with a message',
      s,
    );

    // Popup on a product page → add the product with sizes picked from the page.
    await open(PRODUCT);
    const tabId = await until(() =>
      bg.evaluate(
        `chrome.tabs.query({ url: 'https://www.zara.com/*' }).then(t => t.find(x => x.status === 'complete')?.id)`,
      ),
    );
    const popup = await openUi(`popup.html?tab=${tabId}`, { width: 370, height: 560 });
    await popup.click('Add this product');
    await popup.click('M', '#add .chips');
    await popup.click('L', '#add .chips');
    await popup.shot('popup-add');
    await popup.click('Save', '#add');
    const item = await until(async () => (await settings()).watchList[0]);
    check(
      item?.sizes.join() === 'M,L' && item.label === 'Ľanová košeľa' && item.product.colorId,
      'popup: "Add this product" read name and sizes from the page and saved the item',
      item,
    );

    await popup.click('Stop', '#items');
    const paused = await until(async () => (await status(item.id))?.status === 'PAUSED');
    await popup.click('Start', '#items');
    const restarted = await until(async () =>
      ['ARMING', 'WATCHING', 'RUNNING'].includes((await status(item.id))?.status),
    );
    check(paused && restarted, 'popup: Stop and Start', await status(item.id));

    // Timed drop through the editor dialog.
    await options.click('Add product');
    await options.fill('#editor [name=url]', DROP_PRODUCT);
    await options.fill('#editor [name=sizes]', 'S, M');
    await options.fill('#editor [name=restock]', false);
    await options.fill('#editor [name=timedDrop]', true);
    await options.fill('#editor [name=dropAt]', '2099-12-31T15:00');
    await options.shot('options-editor');
    await options.click('Save', '#editor');
    const drop = await until(async () => (await settings()).watchList[1]);
    const at = await bg.evaluate(`new Date('2099-12-31T15:00').getTime()`);
    check(
      drop?.triggers.length === 1 &&
        drop.triggers[0].kind === 'timedDrop' &&
        drop.triggers[0].at === at,
      'options: added a timed drop at the local time that was entered',
      drop,
    );

    // CVV vault: encrypted on disk, wrong password refused.
    for (const f of [1, 2]) {
      await options.fill(`#vault .field:nth-of-type(${f}) input`, 'correct horse');
    }
    await options.fill('#vault .field:nth-of-type(3) input', '739');
    await options.click('Create vault', '#vault');
    await options.click('Lock / forget secrets', '#vault');
    await options.waitText('Locked. The CVV');
    await options.fill('#vault input', 'wrong password');
    await options.click('Unlock', '#vault');
    const wrong = await options.waitText('Wrong password');
    await popup.fill('#vault input', 'correct horse');
    await popup.click('Unlock CVV', '#vault');
    const unlocked = await popup.waitText('CVV is unlocked');
    const disk = await bg.evaluate(`chrome.storage.local.get(null).then(JSON.stringify)`);
    check(
      wrong && unlocked && disk.includes('vault.blob') && !/"739"|"cvv"|correct horse/.test(disk),
      'vault: created, locked, wrong password refused, unlocked from the popup; no plain CVV on disk',
      { wrong, unlocked },
    );

    await until(
      async () =>
        (await bg.evaluate(`chrome.storage.local.get('health.active')`))['health.active'] === null,
    );
    await options.waitText('passed');
    for (const dark of [false, true]) {
      await options.shot(`options-${dark ? 'dark' : 'light'}`, dark);
      await popup.shot(`popup-${dark ? 'dark' : 'light'}`, dark);
    }
    const errors = [...options.exceptions(), ...popup.exceptions()];
    check(errors.length === 0, 'no script errors in the popup or options page', errors);
    note(`mode shown: ${await popup.evaluate(`document.getElementById('mode').innerText`)}`);
  },

  async siteCheck({ bg, shop, setCart, getCart, orders, check, addItem, status, note }) {
    const waitStatus = (id, want) =>
      until(async () => {
        const s = await status(id);
        return s?.status === want ? s : null;
      }, 30_000);
    const report = (level) =>
      bg.evaluate(`chrome.storage.local.get('health').then(r => r.health?.zara?.${level})`);
    const other = lineOf(DROP_PRODUCT, 'L', 1);
    await setCart([other]);
    await bg.evaluate(
      `qs.setShop('zara', { referenceProductUrl: ${JSON.stringify(PRODUCT)}, referenceSize: 'M' })`,
    );

    const id = await addItem(PRODUCT, ['S'], { triggers: ['restock'] });
    const arming = await waitStatus(id, 'ARMING');
    const armed = await waitStatus(id, 'WATCHING');
    const quick = await report('quick');
    check(
      arming && armed && quick && quick.overall !== 'fail' && quick.trigger === 'auto',
      'new item: the quick site check ran first, passed, then the item was armed',
      { arming, armed, quick },
    );

    // Auto-place ON and dry run OFF on purpose: a site check must not pay regardless.
    await bg.evaluate(`qs.set({ dryRun: false, autoPlaceOrder: true })`);
    const overall = await bg.evaluate(`qs.check('zara', 'full')`);
    const full = await report('full');
    for (const r of full.results) note(`${r.status.padEnd(4)} ${r.id}: ${r.message}`);
    const cart = await getCart();
    const ok = (rid) => full.results.find((r) => r.id === rid)?.status === 'pass';
    check(
      overall !== 'fail' &&
        ok('flow.final') &&
        ok('cart.cleanup') &&
        (await orders()) === 0 &&
        JSON.stringify(cart) === JSON.stringify([other]),
      'full check: walked to the pay button, never paid (auto-place was ON), removed only its own item',
      { full, cart },
    );
    await bg.evaluate(`qs.set({ dryRun: true, autoPlaceOrder: false })`);

    shop.state.redesigned = true;
    const broken = await bg.evaluate(`qs.check()`);
    const off = await waitStatus(id, 'ARM_FAILED');
    const md = await bg.evaluate(`qs.report()`);
    check(
      broken === 'fail' && off && md.includes('🔴 **product.') && md.includes('```html'),
      'site redesign: check failed, the item was disarmed, the report names the selector with a snippet',
      { broken, off, md },
    );

    shop.state.redesigned = false;
    await bg.evaluate(`qs.arm('${id}')`);
    check(
      await waitStatus(id, 'WATCHING'),
      'after the fix, "start" re-ran the check and re-armed the item',
      await status(id),
    );
  },
};

const wanted = process.argv.slice(2);
const unknown = wanted.filter((n) => !scenarios[n]);
if (unknown.length) {
  console.error(
    `unknown scenario ${unknown.join(', ')}; there are: ${Object.keys(scenarios).join(', ')}`,
  );
  process.exit(2);
}
const temp = mkdtempSync(join(tmpdir(), 'quicksnipe-smoke-'));
const file = (n) => join(temp, n);
execFileSync(
  'openssl',
  `req -x509 -newkey rsa:2048 -nodes -keyout ${file('key.pem')} -out ${file('cert.pem')} -subj /CN=www.zara.com -days 1`.split(
    ' ',
  ),
  { stdio: 'ignore' },
);
const tls = { key: readFileSync(file('key.pem')), cert: readFileSync(file('cert.pem')) };
process.on('SIGINT', () => {
  stopAllBrowsers();
  process.exit(130);
});

async function runScenario(name) {
  const t0 = Date.now();
  const out = { lines: [], failed: false };
  const shop = await startShop(tls);
  let b;
  try {
    b = await startBrowser(file(name), shop.port);
    await b.bg.evaluate(`qs.set({ logLevel: 'debug', stepTimeoutSec: 8 })`);
    await scenarios[name](makeContext(b, shop, out));
    if (b.exceptions().length) throw new Error(JSON.stringify(b.exceptions(), null, 1));
  } catch (e) {
    out.failed = true;
    out.lines.push(`✗ ${e.message}`);
  }
  if (out.failed && b) {
    const logs = await b.bg
      .evaluate('qs.logs(60).map(e => `${e.level.padEnd(5)} ${e.scope}: ${e.msg}`)')
      .catch(() => []);
    out.lines.push('  background log:', ...logs.map((l) => `    ${l}`));
  }
  await b?.stop();
  shop.close();
  console.log(`\n── ${name} (${((Date.now() - t0) / 1000).toFixed(0)} s)\n${out.lines.join('\n')}`);
  return !out.failed;
}

const names = wanted.length ? wanted : Object.keys(scenarios);
const results = await Promise.all(names.map(runScenario));
rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
const bad = names.filter((_, i) => !results[i]);
console.log(
  bad.length ? `\n✗ failed: ${bad.join(', ')}` : `\n✓ all ${names.length} scenarios passed`,
);
process.exit(bad.length ? 1 : 0);
