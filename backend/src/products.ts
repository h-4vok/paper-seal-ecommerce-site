import { productPageArtworks } from '../../src/domain/catalogue';
import { greetingCards } from '../../src/domain/greeting-cards';

export interface Variant {
  name: string;
  unitPence: number;
}

const sizes = { small: '7 × 5', medium: 'A4', large: 'A3' } as const;
const pence = (pounds: number) => Math.round(pounds * 100);

/** Everything the site sells, keyed by SKU, or SKU:size for artworks. */
export const variants = new Map<string, Variant>([
  ...productPageArtworks.flatMap(({ sku, title, price }) =>
    (Object.keys(sizes) as (keyof typeof sizes)[]).map((size): [string, Variant] => [
      `${sku}:${size}`,
      { name: `${title} (${sizes[size]})`, unitPence: pence(price[size]) },
    ]),
  ),
  ...greetingCards.map(({ sku, title, price }): [string, Variant] => [
    sku,
    { name: `${title} (greeting card)`, unitPence: pence(price) },
  ]),
]);

const HOME_DELIVERY_PENCE = 299;
const FREE_DELIVERY_FROM_PENCE = 4500;

export function shippingPence(productsPence: number): number {
  return productsPence >= FREE_DELIVERY_FROM_PENCE ? 0 : HOME_DELIVERY_PENCE;
}
