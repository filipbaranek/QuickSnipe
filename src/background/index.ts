// Service worker entry point (the extension's "background process").
// Chrome starts it on demand for events and kills it when idle, so listeners must be registered
// synchronously at top level on every start (like connecting signals in main() before exec()).

chrome.runtime.onInstalled.addListener((details) => {
  console.info(
    `[QuickSnipe] installed/updated (${details.reason}), v${chrome.runtime.getManifest().version}`,
  );
});

chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
  // Skeleton: just prove the content script <-> background channel works.
  if (typeof msg === 'object' && msg !== null && (msg as { type?: unknown }).type === 'ping') {
    console.info('[QuickSnipe] ping from', sender.tab?.url ?? sender.url);
    sendResponse({ type: 'pong', at: Date.now() });
  }
  return false; // response sent synchronously
});

console.info('[QuickSnipe] service worker started');
