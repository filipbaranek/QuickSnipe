// Content script: injected into matching shop pages (see manifest "content_scripts").
// Runs in an isolated JS world: it shares the page's DOM but not the page's JS variables.

async function main(): Promise<void> {
  console.info('[QuickSnipe] content script loaded on', location.href);
  try {
    const reply: unknown = await chrome.runtime.sendMessage({ type: 'ping' });
    console.info('[QuickSnipe] background replied', reply);
  } catch (err) {
    console.warn('[QuickSnipe] background not reachable', err);
  }
}

void main();
