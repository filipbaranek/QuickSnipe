// SYNTHETIC Zara-like product page, built from the guessed selectors in
// src/shops/zara/selectors.ts. It tests the driver LOGIC (open selector, availability, add
// confirmation), not whether the guesses match the real site. Real captures go to
// tests/fixtures/zara/private/ (not committed).

export const PRODUCT_URL = 'https://www.zara.com/cz/en/linen-shirt-p01234567.html?v1=364090443';

const SIZES = `
  <ul class="size-selector-sizes">
    <li class="size-selector-sizes__size"><button data-qa-action="size-out-of-stock">
      <span class="size-selector-sizes-size__label">S</span><span>Notify me</span></button></li>
    <li class="size-selector-sizes__size"><button data-qa-action="size-in-stock">
      <span class="size-selector-sizes-size__label">M</span></button></li>
    <li class="size-selector-sizes__size"><button data-qa-action="size-low-on-stock">
      <span class="size-selector-sizes-size__label">L</span><span>Few items left</span></button></li>
  </ul>`;

/**
 * variant "selector": sizes hidden until "Add" is clicked; clicking a size adds directly.
 * variant "inline":   sizes visible; click a size, then "Add".
 */
export function mountZaraProduct(variant: 'selector' | 'inline'): { cartCount: () => number } {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(PRODUCT_URL);
  document.body.innerHTML = `
    <header><a data-qa-id="layout-header-go-to-cart">Cart
      <span data-qa-id="layout-header-go-to-cart-items-count">0</span></a></header>
    <main>
      <div class="product-detail-info">
        <h1 class="product-detail-info__header-name">Linen shirt</h1>
        <div class="product-detail-info__price"><span class="money-amount__main">1 299 Kč</span></div>
        <button data-qa-action="add-to-cart">Add</button>
      </div>
      <div id="size-panel" ${variant === 'selector' ? 'hidden' : ''}>${SIZES}</div>
    </main>`;

  const panel = document.getElementById('size-panel') as HTMLElement;
  const counter = document.querySelector('[data-qa-id="layout-header-go-to-cart-items-count"]');
  const bump = () => {
    if (counter) counter.textContent = String(Number(counter.textContent) + 1);
  };
  let selected: string | null = null;

  document.querySelector('[data-qa-action="add-to-cart"]')?.addEventListener('click', () => {
    if (variant === 'selector') panel.hidden = false;
    else if (selected) bump();
  });
  for (const btn of document.querySelectorAll(
    '[data-qa-action="size-in-stock"], [data-qa-action="size-low-on-stock"]',
  )) {
    btn.addEventListener('click', () => {
      selected = btn.textContent?.trim() ?? null;
      if (variant === 'selector') {
        bump();
        panel.hidden = true;
      }
    });
  }
  return { cartCount: () => Number(counter?.textContent) };
}
