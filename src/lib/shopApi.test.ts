import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchStock, startCheckout } from './shopApi';

const API = 'https://shop.test';
const cart = { id: 'cart-1', items: [{ variantId: 'PS-GC-001', qty: 2 }] };
const request = vi.fn<typeof fetch>();

const openShop = (shopApi?: string) =>
  vi.stubGlobal('document', { body: { dataset: { shopApi } } });

beforeEach(() => {
  request.mockReset();
  vi.stubGlobal('fetch', request);
  openShop(API);
});

afterEach(() => vi.unstubAllGlobals());

describe('shop backend', () => {
  it('stays closed when no backend is configured', async () => {
    openShop();
    expect(await fetchStock()).toBeNull();
    expect(await startCheckout(cart, () => 200)).toEqual({ error: 'closed' });
    expect(request).not.toHaveBeenCalled();
  });

  it('reads the stock, or nothing when it is unavailable', async () => {
    request.mockResolvedValueOnce(Response.json({ 'PS-GC-001': 3 }));
    expect(await fetchStock()).toEqual({ 'PS-GC-001': 3 });
    request.mockResolvedValueOnce(new Response(null, { status: 500 }));
    expect(await fetchStock()).toBeNull();
    request.mockRejectedValueOnce(new Error('offline'));
    expect(await fetchStock()).toBeNull();
  });

  it('sends the cart with the prices the visitor saw', async () => {
    const answer = { orderId: 'order-1', url: 'https://checkout.stripe.com/c/pay/1' };
    request.mockResolvedValueOnce(Response.json(answer));
    expect(await startCheckout(cart, () => 200, 'token')).toEqual(answer);
    const [url, init] = request.mock.calls[0];
    expect(url).toBe(`${API}/checkout`);
    expect(JSON.parse(String(init?.body))).toEqual({
      cartId: 'cart-1',
      botToken: 'token',
      items: [{ variantId: 'PS-GC-001', qty: 2, unitPence: 200 }],
    });
  });

  it('asks to try again when the backend cannot be reached', async () => {
    request.mockRejectedValueOnce(new Error('offline'));
    expect(await startCheckout(cart, () => 200)).toEqual({ error: 'try_later' });
  });
});
