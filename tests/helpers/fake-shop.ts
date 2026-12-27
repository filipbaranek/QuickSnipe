// A simulated shop + PageDriver for testing the shop-agnostic core without a browser.
// Models a multi-page checkout: product → cart → address → delivery → payment → review.

import type { PageDriver } from '../../src/core/adapter';
import { DriverError } from '../../src/core/errors';
import type {
  CartLine,
  PageKind,
  Price,
  ProductRef,
  SizeOption,
  StepOutcome,
} from '../../src/core/types';

export const PAY_BUTTON = { tagName: 'BUTTON', id: 'pay' } as unknown as Element;
/** The product the fake shop sells; put it in FlowContext.product. */
export const FAKE_REF: ProductRef = { productId: '1', colorId: '7' };

export interface FakeShopOptions {
  sizes?: SizeOption[];
  price?: Price | undefined;
  loggedIn?: boolean;
  checkoutPages?: PageKind[];
  maxQuantity?: number;
  cvvRequired?: boolean;
  /** If true, "continue" doesn't advance (simulates a broken selector). */
  continueBroken?: boolean;
  /** If false, readCart() returns null (simulates broken cart selectors). */
  cartReadable?: boolean;
}

export class FakeShop {
  page: PageKind = 'product';
  cart: CartLine[] = [];
  readonly calls: string[] = [];
  selectedSize: string | undefined;
  cvvEntered: string | null | undefined;
  orderPlaced = false;
  readonly o: Required<Omit<FakeShopOptions, 'price'>> & { price: Price | undefined };

  constructor(opts: FakeShopOptions = {}) {
    this.o = {
      sizes: opts.sizes ?? [
        { label: 'S', available: false },
        { label: 'M', available: true },
        { label: 'L', available: true },
      ],
      price: 'price' in opts ? opts.price : { amount: 799, currency: 'CZK' },
      loggedIn: opts.loggedIn ?? true,
      checkoutPages: opts.checkoutPages ?? [
        'checkout-address',
        'checkout-delivery',
        'checkout-payment',
        'checkout-review',
      ],
      maxQuantity: opts.maxQuantity ?? 10,
      cvvRequired: opts.cvvRequired ?? false,
      continueBroken: opts.continueBroken ?? false,
      cartReadable: opts.cartReadable ?? true,
    };
  }

  goto(url: string): void {
    this.calls.push(`goto ${url}`);
    if (url.includes('/cart')) this.page = 'cart';
    else if (url.includes('/product')) this.page = 'product';
    else this.page = 'unknown';
  }

  readonly driver: PageDriver = {
    detectPage: () => Promise.resolve(this.page),
    getProductInfo: () => {
      this.calls.push('getProductInfo');
      return Promise.resolve({ name: 'Test shirt', price: this.o.price });
    },
    getSizes: () => {
      this.calls.push('getSizes');
      return Promise.resolve(this.o.sizes.map((s) => ({ ...s })));
    },
    selectSize: (label) => {
      this.calls.push(`selectSize ${label}`);
      this.selectedSize = label;
      return Promise.resolve();
    },
    addToCart: () => {
      this.calls.push('addToCart');
      if (!this.selectedSize) throw new DriverError('STEP_FAILED', 'no size selected');
      const size = this.selectedSize;
      const line = this.cart.find((c) => c.ref === FAKE_REF && c.size === size);
      if (line) line.quantity = (line.quantity ?? 0) + 1;
      else this.cart.push({ ref: FAKE_REF, size, quantity: 1 });
      return Promise.resolve();
    },
    readCart: () => {
      this.calls.push('readCart');
      return Promise.resolve(this.o.cartReadable ? this.cart.map((l) => ({ ...l })) : null);
    },
    setQuantity: (target, quantity) => {
      this.calls.push(`setQuantity ${quantity}`);
      const actual = Math.min(quantity, this.o.maxQuantity);
      const l = this.cart.find((c) => c.size === target.size);
      if (l) l.quantity = actual;
      return Promise.resolve(actual);
    },
    removeFromCart: (target) => {
      this.cart = this.cart.filter((c) => c.size !== target.size);
      return Promise.resolve();
    },
    goToCheckout: () => {
      this.calls.push('goToCheckout');
      this.page = this.o.loggedIn ? (this.o.checkoutPages[0] ?? 'unknown') : 'login';
      return Promise.resolve();
    },
    confirmAddress: () => this.task('address', 'checkout-address'),
    selectDelivery: () => this.task('delivery', 'checkout-delivery'),
    selectSavedCard: () => this.task('payment', 'checkout-payment'),
    fillCvvIfRequested: async (getCvv) => {
      if (this.page !== 'checkout-payment' || !this.o.cvvRequired) {
        return { status: 'notApplicable' };
      }
      const cvv = await getCvv();
      if (cvv === null) return { status: 'failed', reason: 'CVV requested but not available' };
      this.cvvEntered = cvv;
      this.calls.push('fillCvv');
      return { status: 'done' };
    },
    continueCheckout: () => {
      this.calls.push(`continue from ${this.page}`);
      if (this.o.continueBroken) return Promise.resolve();
      const i = this.o.checkoutPages.indexOf(this.page);
      if (i < 0 || i === this.o.checkoutPages.length - 1) {
        throw new DriverError('ELEMENT_NOT_FOUND', 'no continue button');
      }
      this.page = this.o.checkoutPages[i + 1] ?? 'unknown';
      return Promise.resolve();
    },
    locatePlaceOrder: () =>
      Promise.resolve(this.page === this.o.checkoutPages.at(-1) ? PAY_BUTTON : null),
    placeOrder: () => {
      this.calls.push('placeOrder');
      this.orderPlaced = true;
      this.page = 'order-confirmation';
      return Promise.resolve();
    },
  };

  private task(name: string, onPage: PageKind): Promise<StepOutcome> {
    if (this.page !== onPage) return Promise.resolve({ status: 'notApplicable' });
    this.calls.push(name);
    return Promise.resolve({ status: 'done' });
  }
}
