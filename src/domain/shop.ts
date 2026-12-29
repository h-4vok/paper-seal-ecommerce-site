import { mockupImagePath, productPageArtworks, productPath } from './catalogue';
import { greetingCardImagePath, greetingCards } from './greeting-cards';

export interface Variant {
  title: string;
  detail: string;
  path: string;
  image: string;
  unitPence: number;
}

const sizes = {
  small: { detail: '7 × 5', mockup: '7x5' },
  medium: { detail: 'A4', mockup: 'a4' },
  large: { detail: 'A3', mockup: 'a3' },
} as const;
const pence = (pounds: number) => Math.round(pounds * 100);

/** Everything the site sells, keyed by SKU, or SKU:size for artworks. */
export const variants = new Map<string, Variant>([
  ...productPageArtworks.flatMap((artwork) =>
    (Object.keys(sizes) as (keyof typeof sizes)[]).map((size): [string, Variant] => [
      `${artwork.sku}:${size}`,
      {
        title: artwork.title,
        detail: sizes[size].detail,
        path: productPath(artwork),
        image: mockupImagePath(artwork, sizes[size].mockup),
        unitPence: pence(artwork.price[size]),
      },
    ]),
  ),
  ...greetingCards.map((card): [string, Variant] => [
    card.sku,
    {
      title: card.title,
      detail: 'Greeting card',
      path: productPath(card),
      image: greetingCardImagePath(card, 'search', 720),
      unitPence: pence(card.price),
    },
  ]),
]);

/** A product as shown to people. Falls back to its code for products no longer sold. */
export function variantName(variantId: string): string {
  const variant = variants.get(variantId);
  return variant ? `${variant.title} (${variant.detail})` : variantId;
}
