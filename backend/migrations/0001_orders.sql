CREATE TABLE stock (
  variant_id TEXT PRIMARY KEY,
  available INTEGER NOT NULL CHECK (available >= 0)
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  cart_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  stripe_session_id TEXT UNIQUE,
  shipping_pence INTEGER NOT NULL,
  total_pence INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  paid_at INTEGER,
  sent_at INTEGER,
  tracking TEXT
);

CREATE INDEX orders_by_status ON orders (status, created_at);

-- Statuses: pending, expired, paid, sent, refunded, and conflict for a payment we cannot fulfil.
-- One cart can never have two orders that are paid or can still be paid.
CREATE UNIQUE INDEX one_live_order_per_cart ON orders (cart_id)
WHERE status IN ('pending', 'paid', 'sent');

CREATE TABLE order_items (
  order_id TEXT NOT NULL REFERENCES orders (id),
  variant_id TEXT NOT NULL REFERENCES stock (variant_id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_pence INTEGER NOT NULL,
  PRIMARY KEY (order_id, variant_id)
);

-- Emails still to be sent. Written together with the order change that causes them.
CREATE TABLE emails (
  order_id TEXT NOT NULL REFERENCES orders (id),
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  PRIMARY KEY (order_id, kind)
);
