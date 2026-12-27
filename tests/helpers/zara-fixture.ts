// SYNTHETIC Zara-like pages (Slovak), built from the guessed selectors in
// src/shops/zara/selectors.ts. It tests the driver LOGIC (open selector, availability, add
// confirmation), not whether the guesses match the real site. Real captures go to
// tests/fixtures/zara/private/ (not committed).

export const PRODUCT_URL = 'https://www.zara.com/sk/sk/lnena-kosela-p01234567.html?v1=364090443';
export const CART_URL = 'https://www.zara.com/sk/sk/shop/cart';

const SIZES = `
  <ul class="size-selector-sizes">
    <li class="size-selector-sizes__size"><button data-qa-action="size-out-of-stock">
      <span class="size-selector-sizes-size__label">S</span><span>Upozorniť ma</span></button></li>
    <li class="size-selector-sizes__size"><button data-qa-action="size-in-stock">
      <span class="size-selector-sizes-size__label">M</span></button></li>
    <li class="size-selector-sizes__size"><button data-qa-action="size-low-on-stock">
      <span class="size-selector-sizes-size__label">L</span><span>Posledné kusy</span></button></li>
  </ul>`;

/**
 * variant "selector": sizes hidden until "Add" is clicked; clicking a size adds directly.
 * variant "inline":   sizes visible; click a size, then "Add".
 */
export function mountZaraProduct(variant: 'selector' | 'inline'): { cartCount: () => number } {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(PRODUCT_URL);
  document.body.innerHTML = `
    <header><a data-qa-id="layout-header-go-to-cart">Košík
      <span data-qa-id="layout-header-go-to-cart-items-count">0</span></a></header>
    <main>
      <div class="product-detail-info">
        <h1 class="product-detail-info__header-name">Ľanová košeľa</h1>
        <div class="product-detail-info__price"><span class="money-amount__main">29,95 EUR</span></div>
        <button data-qa-action="add-to-cart">Pridať</button>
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

export interface FixtureLine {
  productId: string;
  colorId: string;
  size: string;
  quantity: number;
}

/** Synthetic cart page: lines with +/− buttons (capped at `maxQuantity`), an icon-only remove
 *  button, and a footer with both "continue shopping" and "continue" buttons. */
export function mountZaraCart(
  lines: FixtureLine[],
  opts: { maxQuantity?: number } = {},
): { continued: () => boolean; quantities: () => number[] } {
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(CART_URL);
  const max = opts.maxQuantity ?? 10;
  const line = (l: FixtureLine) => {
    const href = `/sk/sk/produkt-p${l.productId}.html?v1=${l.colorId}`;
    return `
      <div class="shop-cart-item">
        <a href="${href}"><img alt=""></a>
        <a class="shop-cart-item-header__name" href="${href}">Produkt ${l.productId}</a>
        <span class="shop-cart-item-details-base__size">${l.size} | ECRU</span>
        <div class="quantity-selector">
          <button class="quantity-selector__decrease" aria-label="Znížiť">−</button>
          <input class="quantity-selector__input" value="${l.quantity}" readonly>
          <button class="quantity-selector__increase" aria-label="Zvýšiť"
            ${l.quantity >= max ? 'disabled' : ''}>+</button>
        </div>
        <span class="money-amount__main">29,95 EUR</span>
        <button class="shop-cart-item-actions__delete" aria-label="Odstrániť"><svg></svg></button>
      </div>`;
  };
  document.body.innerHTML = lines.length
    ? `<main><div class="shop-cart-items">${lines.map(line).join('')}</div>
         <div class="shop-cart-footer">
           <button>Pokračovať v nákupe</button><button>Pokračovať</button>
         </div></main>`
    : `<main><div class="shop-cart-empty"><h2>Váš košík je prázdny</h2></div></main>`;

  let continued = false;
  for (const item of document.querySelectorAll('.shop-cart-item')) {
    const input = item.querySelector('input') as HTMLInputElement;
    const inc = item.querySelector('.quantity-selector__increase') as HTMLButtonElement;
    item.querySelector('.quantity-selector__decrease')?.addEventListener('click', () => {
      input.value = String(Math.max(1, Number(input.value) - 1));
      inc.disabled = false;
    });
    inc.addEventListener('click', () => {
      input.value = String(Math.min(max, Number(input.value) + 1));
      inc.disabled = Number(input.value) >= max;
    });
    item.querySelector('[aria-label="Odstrániť"]')?.addEventListener('click', () => item.remove());
  }
  const buttons = document.querySelectorAll('.shop-cart-footer button');
  buttons[1]?.addEventListener('click', () => (continued = true));
  return {
    continued: () => continued,
    quantities: () =>
      Array.from(document.querySelectorAll<HTMLInputElement>('.quantity-selector__input')).map(
        (i) => Number(i.value),
      ),
  };
}
