CREATE TABLE IF NOT EXISTS inventory_board_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vendor_id TEXT NOT NULL, vendor_name TEXT NOT NULL,
  purchase_order_id TEXT NOT NULL, purchase_order_number TEXT NOT NULL,
  purchase_order_line_item_id TEXT NOT NULL, zoho_item_id TEXT,
  item_name TEXT NOT NULL, item_description TEXT,
  po_quantity REAL NOT NULL, po_unit TEXT,
  ply INTEGER NOT NULL CHECK (ply IN (3, 5, 7)),
  length_mm REAL NOT NULL CHECK (length_mm > 0),
  width_mm REAL NOT NULL CHECK (width_mm > 0),
  quantity REAL NOT NULL CHECK (quantity > 0),
  quantity_unit TEXT NOT NULL DEFAULT 'boards',
  status TEXT NOT NULL DEFAULT 'Available',
  created_by_user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_board_receipts_po ON inventory_board_receipts(purchase_order_id, purchase_order_line_item_id);
