// SYNTHETIC shop for the smoke test: a local HTTPS server that "www.zara.com" is mapped to.
// The markup follows the guesses in src/shops/zara/selectors.ts; it is not Zara's real HTML.
import https from 'node:https';

export const PRODUCT = 'https://www.zara.com/sk/sk/lnena-kosela-p01234567.html?v1=364090443';
export const PATHS = {
  product: '/sk/sk/lnena-kosela-p01234567.html',
  cart: '/sk/sk/shop/cart',
  shipping: '/sk/sk/shop/checkout/shipping',
  payment: '/sk/sk/shop/checkout/payment',
  summary: '/sk/sk/shop/checkout/summary',
  confirmation: '/sk/sk/shop/checkout/order-confirmation',
  /** Blank page on the shop's origin: lets the test read and write the localStorage cart. */
  blank: '/sk/sk/qs-test-blank',
  drop: '/sk/sk/drop-bunda-p07654321.html',
};
export const DROP_PRODUCT = `https://www.zara.com${PATHS.drop}?v1=111222333`;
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
const blankHtml = '<!doctype html><html><body>test page</body></html>';

/** Starts one shop instance on a free port. `state` can be changed by the test at any time. */
export async function startShop({ key, cert }) {
  const state = {
    /** The drop product is sold out until this time. */
    dropAt: Infinity,
    /** Time of every load of the drop product page. */
    dropLoads: [],
    /** Simulates a redesign: the size selector uses different class names. */
    redesigned: false,
  };
  const pagesByPath = {
    [PATHS.cart]: cartHtml,
    [PATHS.shipping]: shippingHtml,
    [PATHS.payment]: paymentHtml,
    [PATHS.summary]: summaryHtml,
    [PATHS.confirmation]: confirmationHtml,
    [PATHS.blank]: blankHtml,
  };
  const bodyFor = (path) => {
    if (path === PATHS.product) {
      return state.redesigned ? productHtml.replaceAll('size-selector-sizes', 'x9') : productHtml;
    }
    if (path === PATHS.drop) {
      state.dropLoads.push(Date.now());
      return Date.now() >= state.dropAt
        ? productHtml
        : productHtml.replaceAll(/size-(in-stock|low-on-stock)"/g, 'size-coming-soon"');
    }
    return pagesByPath[path];
  };
  const server = https.createServer({ key, cert }, (req, res) => {
    const body = bodyFor((req.url ?? '').split('?')[0]);
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body ?? 'not found');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { state, port: server.address().port, close: () => server.close() };
}
