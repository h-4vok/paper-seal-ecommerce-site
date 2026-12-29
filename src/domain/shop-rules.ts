// Kept apart from the catalogue so the browser does not download every product to use them.
export const MAX_QTY = 10;
export const MAX_UNITS = 20;
export const FREE_DELIVERY_FROM_PENCE = 4500;
const HOME_DELIVERY_PENCE = 299;

export function shippingPence(productsPence: number): number {
  return productsPence >= FREE_DELIVERY_FROM_PENCE ? 0 : HOME_DELIVERY_PENCE;
}

/** The short number customers and the studio use for an order. */
export const orderNumber = (orderId: string) => `PS-${orderId.slice(0, 8).toUpperCase()}`;
