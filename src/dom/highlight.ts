// Marks the final pay button and shows a banner. The banner uses a Shadow DOM so the shop's
// CSS can't restyle it (and ours can't leak into the page).

const BANNER_ID = 'quicksnipe-banner';

export function highlight(
  el: Element,
  message = 'QuickSnipe stopped here: review and pay yourself.',
) {
  el.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  if (el instanceof HTMLElement) {
    el.style.setProperty('outline', '4px solid #facc15', 'important');
    el.style.setProperty('outline-offset', '4px', 'important');
    el.style.setProperty('box-shadow', '0 0 0 10px rgba(250,204,21,.35)', 'important');
  }
  showBanner(el.ownerDocument, message);
}

export function showBanner(doc: Document, message: string): void {
  doc.getElementById(BANNER_ID)?.remove();
  const host = doc.createElement('div');
  host.id = BANNER_ID;
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      .b { position: fixed; z-index: 2147483647; top: 12px; left: 50%; transform: translateX(-50%);
           background: #18181b; color: #fafafa; border: 2px solid #facc15; border-radius: 8px;
           padding: 10px 14px; font: 600 14px/1.3 system-ui, sans-serif; box-shadow: 0 4px 16px #0006;
           display: flex; gap: 12px; align-items: center; max-width: 90vw; }
      button { all: unset; cursor: pointer; color: #a1a1aa; font-size: 18px; }
    </style>
    <div class="b" role="status"><span></span><button aria-label="Dismiss">×</button></div>`;
  (root.querySelector('span') as HTMLElement).textContent = message;
  root.querySelector('button')?.addEventListener('click', () => host.remove());
  (doc.body ?? doc.documentElement).append(host);
}
