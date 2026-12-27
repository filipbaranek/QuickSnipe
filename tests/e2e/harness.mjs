// Browser harness for the smoke test: a headless Chromium-based browser with a throwaway profile
// and dist/ loaded, controlled over the DevTools protocol. Browser: $QS_BROWSER, default
// brave-browser. All ports are chosen by the OS, so several instances can run side by side.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PATHS } from './shop.mjs';

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../../dist');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Polls until fn() returns something truthy; returns the last value either way. */
export async function until(fn, timeoutMs = 20_000, everyMs = 200) {
  const end = Date.now() + timeoutMs;
  let v = await fn();
  while (!v && Date.now() < end) {
    await sleep(everyMs);
    v = await fn();
  }
  return v;
}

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

const live = new Set();
/** Stops every browser this process started (used on Ctrl+C). */
export const stopAllBrowsers = () => live.forEach((stop) => stop());

export async function startBrowser(dir, shopPort) {
  const profile = join(dir, 'profile');
  mkdirSync(profile, { recursive: true });
  // brave-browser is a shell wrapper: start it in its own process group and stop the whole
  // group at the end, otherwise the real browser process outlives the wrapper.
  const proc = spawn(
    process.env.QS_BROWSER ?? 'brave-browser',
    [
      '--headless=new',
      `--user-data-dir=${profile}`,
      '--remote-debugging-port=0', // the browser writes the port it got to DevToolsActivePort
      `--load-extension=${dist}`,
      `--disable-extensions-except=${dist}`,
      '--disable-features=DisableLoadExtensionCommandLineSwitch',
      `--host-resolver-rules=MAP www.zara.com:443 127.0.0.1:${shopPort}`,
      '--ignore-certificate-errors',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      'about:blank',
    ],
    { stdio: 'ignore', detached: true },
  );
  const exited = new Promise((r) => proc.once('exit', r));
  const stop = () => {
    live.delete(stop);
    try {
      process.kill(-proc.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
    return Promise.race([exited, sleep(3000)]);
  };
  live.add(stop);

  try {
    const port = await until(() => {
      try {
        return readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
      } catch {
        return null; // browser starting
      }
    });
    if (!port) throw new Error('the browser did not start');
    const getJson = async (path) => (await fetch(`http://127.0.0.1:${port}${path}`)).json();
    const sw = await until(async () =>
      (await getJson('/json/list')).find(
        (t) => t.type === 'service_worker' && t.url.endsWith('/background.js'),
      ),
    );
    if (!sw) throw new Error('extension service worker not found (extension did not load)');
    const bg = await connect(sw.webSocketDebuggerUrl);
    await bg.send('Runtime.enable');
    if (!(await until(() => bg.evaluate('typeof qs === "object"')))) {
      throw new Error('the service worker did not start');
    }
    const browser = await connect((await getJson('/json/version')).webSocketDebuggerUrl);
    const open = async (url) =>
      (await browser.send('Target.createTarget', { url })).result.targetId;
    const pages = async () => (await getJson('/json/list')).filter((t) => t.type === 'page');

    /** Evaluates an expression on a blank page of the shop's origin. */
    const onShop = async (expr) => {
      const id = await open(`https://www.zara.com${PATHS.blank}`);
      const target = await until(async () => (await pages()).find((t) => t.id === id));
      const tab = await connect(target.webSocketDebuggerUrl);
      const ready = `document.readyState === 'complete' && location.pathname === '${PATHS.blank}'`;
      if (!(await until(() => tab.evaluate(ready)))) throw new Error('test page did not load');
      const value = await tab.evaluate(expr);
      tab.ws.close();
      await browser.send('Target.closeTarget', { targetId: id });
      await until(async () => !(await pages()).some((t) => t.id === id)); // closing is async
      return value;
    };
    /** Opens one of the extension's own pages; confirm() dialogs are accepted. */
    const openUi = async (path, { width = 900, height = 900 } = {}) => {
      const id = await open(new URL(path, sw.url).href);
      const target = await until(async () => (await pages()).find((t) => t.id === id));
      const tab = await connect(target.webSocketDebuggerUrl);
      await tab.send('Page.enable');
      await tab.send('Runtime.enable');
      tab.ws.addEventListener('message', (m) => {
        if (JSON.parse(m.data).method === 'Page.javascriptDialogOpening') {
          void tab.send('Page.handleJavaScriptDialog', { accept: true });
        }
      });
      await tab.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const q = JSON.stringify;
      return {
        evaluate: tab.evaluate,
        /** Waits for a visible button with this text (inside `within`) and clicks it. */
        click: async (text, within = 'body') => {
          const find = `[...document.querySelectorAll(${q(within)} + ' button')].find((b) => b.textContent.trim() === ${q(text)} && b.offsetParent && !b.disabled)`;
          if (!(await until(() => tab.evaluate(`!!${find}`), 10_000))) {
            throw new Error(`${path}: no button "${text}" in ${within}`);
          }
          await tab.evaluate(`${find}.click()`);
        },
        fill: async (selector, value) => {
          const el = `document.querySelector(${q(selector)})`;
          if (!(await until(() => tab.evaluate(`!!${el}`), 10_000))) {
            throw new Error(`${path}: no ${selector}`);
          }
          await tab.evaluate(
            `(() => { const e = ${el}; if (e.type === 'checkbox') e.checked = ${q(value)}; else e.value = ${q(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`,
          );
        },
        waitText: (text) =>
          until(() => tab.evaluate(`document.body.innerText.includes(${q(text)})`), 10_000),
        /** Saved only if $QS_SHOTS names a directory. */
        shot: async (name, dark = false) => {
          if (!process.env.QS_SHOTS) return;
          await tab.send('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }],
          });
          const r = await tab.send('Page.captureScreenshot', { captureBeyondViewport: true });
          writeFileSync(join(process.env.QS_SHOTS, `${name}.png`), r.result.data, 'base64');
        },
        exceptions: () => tab.events.filter((e) => e.method === 'Runtime.exceptionThrown'),
      };
    };
    return {
      bg,
      open,
      openUi,
      pages,
      getCart: async () => JSON.parse((await onShop(`localStorage.getItem('qsCart')`)) ?? '[]'),
      setCart: (lines) =>
        onShop(`localStorage.setItem('qsCart', ${JSON.stringify(JSON.stringify(lines))})`),
      orders: async () => Number((await onShop(`localStorage.getItem('qsOrders')`)) ?? 0),
      exceptions: () => bg.events.filter((e) => e.method === 'Runtime.exceptionThrown'),
      stop: () => {
        bg.ws.close();
        browser.ws.close();
        return stop();
      },
    };
  } catch (e) {
    await stop();
    throw e;
  }
}
