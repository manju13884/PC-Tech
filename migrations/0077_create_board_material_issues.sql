CREATE TABLE inventory_board_issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  issue_date TEXT NOT NULL,
  zoho_customer_id TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  board_receipt_id INTEGER NOT NULL REFERENCES inventory_board_receipts(id),
  original_available_stock INTEGER NOT NULL CHECK (original_available_stock >= 0),
  issue_quantity INTEGER NOT NULL CHECK (issue_quantity > 0),
  remaining_stock INTEGER NOT NULL CHECK (remaining_stock >= 0),
  zoho_invoice_id TEXT NOT NULL,
  invoice_number TEXT NOT NULL,
  sales_order_number TEXT,
  customer_po_number TEXT,
  remarks TEXT,
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','COMPLETED')),
  issued_by_user_id INTEGER NOT NULL REFERENCES users(id),
  issued_by_name TEXT NOT NULL,
  completed_by_user_id INTEGER REFERENCES users(id),
  completed_by_name TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by_user_id INTEGER NOT NULL REFERENCES users(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_board_issues_receipt_status ON inventory_board_issues(board_receipt_id,status);

CREATE TRIGGER trg_board_issue_complete_validate
BEFORE UPDATE OF status ON inventory_board_issues
WHEN NEW.status='COMPLETED' AND OLD.status='DRAFT'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM inventory_board_receipts b WHERE b.id=NEW.board_receipt_id AND b.status='Available'
      AND b.quantity - COALESCE((SELECT SUM(i.issue_quantity) FROM inventory_board_issues i
        WHERE i.board_receipt_id=b.id AND i.status='COMPLETED'),0)=NEW.original_available_stock
      AND NEW.remaining_stock=NEW.original_available_stock-NEW.issue_quantity
  ) THEN RAISE(ABORT, 'board_stock_changed') END;
END;

CREATE TRIGGER trg_board_issue_completed_locked
BEFORE UPDATE ON inventory_board_issues WHEN OLD.status='COMPLETED'
BEGIN
  SELECT RAISE(ABORT, 'board_issue_completed');
END;
