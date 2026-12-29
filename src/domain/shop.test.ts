import { describe, expect, it } from 'vitest';
import { variantName } from './shop';

describe('product names', () => {
  it('names a product with its size, or by its code once it is no longer sold', () => {
    expect(variantName('PS-PR-001:large')).toBe('New Eastbourne Flower Bed (A3)');
    expect(variantName('PS-PR-999:large')).toBe('PS-PR-999:large');
  });
});
