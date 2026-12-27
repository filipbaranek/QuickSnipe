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

export type CheckoutScreen = 'delivery' | 'payment' | 'summary' | 'confirmation';

export interface CheckoutFixtureOptions {
  /** URL path after /sk/sk/; default: a step-specific URL. "shop/checkout" = single-page. */
  path?: string;
  /** Saved addresses on the delivery screen (empty → address form). */
  addresses?: string[];
  /** Saved payment options on the payment screen. */
  payments?: string[];
  /** Summary screen asks for the CVV. */
  cvv?: boolean;
  /** Label of the summary's final button. */
  payLabel?: string;
  /** Label of the delivery screen's continue button. */
  continueLabel?: string;
}

const radios = (items: string[], cls: string) =>
  `<ul>${items.map((t) => `<li class="${cls}" role="radio" aria-checked="false">${t}</li>`).join('')}</ul>`;

/** Synthetic Slovak checkout screens. Radios behave like React ones (aria-checked). */
export function mountZaraCheckout(
  screen: CheckoutScreen,
  o: CheckoutFixtureOptions = {},
): { clicked: string[] } {
  const defaultPath: Record<CheckoutScreen, string> = {
    delivery: 'shop/checkout/shipping',
    payment: 'shop/checkout/payment',
    summary: 'shop/checkout/summary',
    confirmation: 'shop/checkout/order-confirmation',
  };
  const url = `https://www.zara.com/sk/sk/${o.path ?? defaultPath[screen]}`;
  (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(url);
  const addresses = o.addresses ?? ['Domov – Hlavná 1, Bratislava', 'Práca – Dlhá 5, Košice'];
  const body: Record<CheckoutScreen, string> = {
    delivery: `
      <section class="shipping-method">${radios(
        [
          'Doručenie domov · 3,95 EUR',
          'Vyzdvihnutie v obchode · Zadarmo',
          'Výdajné miesto · 2,95 EUR',
        ],
        'shipping-method__item',
      )}</section>
      <section class="shipping-address">${
        addresses.length
          ? `<div class="address-list">${radios(addresses, 'address-list__item')}</div>`
          : '<form><input name="street" autocomplete="address-line1"></form>'
      }</section>
      <div class="checkout-footer"><button>Pokračovať v nákupe</button><button>${
        o.continueLabel ?? 'Pokračovať'
      }</button></div>`,
    payment: `
      <section class="payment-method">${radios(
        o.payments ?? ['Visa •••• 1234', 'Mastercard •••• 9876', 'PayPal'],
        'payment-method__item',
      )}</section>
      <div class="checkout-footer"><button>Pokračovať</button></div>`,
    summary: `
      <section class="payment-method"><p>Visa •••• 1234</p></section>
      ${o.cvv ? '<label>CVV <input name="cvv" autocomplete="cc-csc"></label>' : ''}
      <div class="checkout-footer"><button>${o.payLabel ?? 'Autorizovať platbu'}</button></div>`,
    confirmation: '<h1>Ďakujeme za objednávku</h1><p>Číslo objednávky 0000</p>',
  };
  document.body.innerHTML = `<main class="layout-checkout">${body[screen]}</main>`;

  const clicked: string[] = [];
  for (const r of document.querySelectorAll('[role="radio"]')) {
    r.addEventListener('click', () => {
      for (const sib of r.parentElement?.children ?? []) sib.setAttribute('aria-checked', 'false');
      r.setAttribute('aria-checked', 'true');
    });
  }
  for (const b of document.querySelectorAll('button')) {
    b.addEventListener('click', () => clicked.push(b.textContent?.trim() ?? ''));
  }
  return { clicked };
}
