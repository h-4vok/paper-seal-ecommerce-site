import { describe, expect, it } from 'vitest';
import { orderNumber, shippingPence } from './shop-rules';

describe('shop rules', () => {
  it('charges £2.99 for delivery below £45', () => {
    expect(shippingPence(4499)).toBe(299);
    expect(shippingPence(4500)).toBe(0);
  });

  it('shortens the order id to a number people can read out', () => {
    expect(orderNumber('0b8f5c1e-4a52-4f0e-9d3b-6a7c8d9e0f10')).toBe('PS-0B8F5C1E');
  });
});
