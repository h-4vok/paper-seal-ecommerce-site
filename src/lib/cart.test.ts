import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  countUnits,
  onCart,
  qtyOf,
  readCart,
  removePaid,
  saveCart,
  withQty,
  type Cart,
} from './cart';

const PRINT = 'PS-PR-001:large';
const CARD = 'PS-GC-001';
let saved: Map<string, string>;

beforeEach(() => {
  saved = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => saved.set(key, value),
  });
  vi.stubGlobal('window', new EventTarget());
});

afterEach(() => vi.unstubAllGlobals());

const cartOf = (items: Cart['items']): Cart => ({ id: 'cart-1', items });

describe('cart', () => {
  it('starts empty, keeps what is saved and gets a new id once paid', () => {
    expect(readCart().items).toEqual([]);
    const cart = { ...cartOf([{ variantId: PRINT, qty: 2 }]), orderId: 'order-1' };
    expect(saveCart(cart)).toBe(true);
    expect(readCart()).toEqual(cart);
    removePaid(readCart());
    expect(readCart().items).toEqual([]);
    expect(readCart().id).not.toBe('cart-1');
    expect(readCart().orderId).toBeUndefined();
  });

  it('keeps what was added after going to payment', () => {
    const ordered = [{ variantId: CARD, qty: 1 }];
    saveCart({
      ...cartOf([
        { variantId: CARD, qty: 3 },
        { variantId: PRINT, qty: 1 },
      ]),
      orderId: 'order-1',
      ordered,
    });
    expect(readCart().ordered).toEqual(ordered);
    removePaid(readCart());
    expect(readCart()).toMatchObject({
      items: [
        { variantId: CARD, qty: 2 },
        { variantId: PRINT, qty: 1 },
      ],
      orderId: undefined,
      ordered: undefined,
    });
  });

  it('ignores saved data it cannot use', () => {
    const items = [
      { variantId: CARD, qty: 1 },
      { variantId: CARD, qty: 0 },
      { variantId: CARD, qty: 11 },
      { variantId: CARD, qty: '2' },
      { qty: 1 },
      null,
    ];
    saved.set('paperseal-cart', JSON.stringify({ id: 'cart-1', items }));
    expect(readCart().items).toEqual([{ variantId: CARD, qty: 1 }]);
    saved.set('paperseal-cart', '{"id":1}');
    expect(readCart().items).toEqual([]);
  });

  it('reports when the browser refuses to save', () => {
    vi.stubGlobal('localStorage', {
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    expect(saveCart(cartOf([]))).toBe(false);
  });

  it('adds, changes and removes products', () => {
    const one = withQty(cartOf([]), PRINT, 1)!;
    const two = withQty(one, CARD, 3)!;
    expect(countUnits(two)).toBe(4);
    expect(qtyOf(two, CARD)).toBe(3);
    expect(qtyOf(one, CARD)).toBe(0);
    expect(withQty(two, PRINT, 0)?.items).toEqual([{ variantId: CARD, qty: 3 }]);
  });

  it('refuses more than one order may hold', () => {
    expect(withQty(cartOf([]), CARD, 11)).toBeNull();
    const full = cartOf([
      { variantId: CARD, qty: 10 },
      { variantId: PRINT, qty: 10 },
    ]);
    expect(withQty(full, 'PS-GC-002', 1)).toBeNull();
  });

  it('tells listeners about changes here and in other tabs', () => {
    const counts: number[] = [];
    onCart((cart) => counts.push(countUnits(cart)));
    saveCart(cartOf([{ variantId: CARD, qty: 2 }]));
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new Event('pageshow'));
    expect(counts).toEqual([0, 2, 2, 2]);
  });
});
