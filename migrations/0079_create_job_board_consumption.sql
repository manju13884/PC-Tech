CREATE TABLE job_card_board_selections (
  job_card_id INTEGER PRIMARY KEY REFERENCES job_cards(id),
  board_receipt_id INTEGER NOT NULL REFERENCES inventory_board_receipts(id),
  process_name TEXT NOT NULL,
  selected_by_user_id INTEGER NOT NULL REFERENCES users(id),
  selected_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE job_card_board_consumptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_card_id INTEGER NOT NULL UNIQUE REFERENCES job_cards(id),
  board_receipt_id INTEGER NOT NULL REFERENCES inventory_board_receipts(id),
  quantity INTEGER NOT NULL CHECK(quantity>0 AND typeof(quantity)='integer'),
  previous_stock INTEGER NOT NULL CHECK(previous_stock>=0),
  remaining_stock INTEGER NOT NULL CHECK(remaining_stock>=0),
  created_by_user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_job_board_consumptions_receipt ON job_card_board_consumptions(board_receipt_id);
DROP VIEW inventory_board_balances;
CREATE VIEW inventory_board_balances AS
  SELECT b.id, b.quantity - COALESCE((SELECT SUM(i.issue_quantity) FROM inventory_board_issues i
    WHERE i.board_receipt_id=b.id AND i.status='COMPLETED'),0)
    + COALESCE((SELECT SUM(CASE a.adjustment_type WHEN 'INCREASE' THEN a.adjustment_qty ELSE -a.adjustment_qty END)
      FROM inventory_board_adjustments a WHERE a.board_receipt_id=b.id AND a.status='APPROVED'),0)
    - COALESCE((SELECT SUM(c.quantity) FROM job_card_board_consumptions c WHERE c.board_receipt_id=b.id),0) AS current_stock
  FROM inventory_board_receipts b;
CREATE TRIGGER trg_job_board_consumption_validate BEFORE INSERT ON job_card_board_consumptions BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM job_card_board_selections s JOIN job_cards j ON j.id=s.job_card_id
    JOIN production_plan_lines l ON l.id=j.production_plan_line_id
    JOIN inventory_board_receipts b ON b.id=s.board_receipt_id JOIN inventory_board_balances v ON v.id=b.id
    WHERE s.job_card_id=NEW.job_card_id AND s.board_receipt_id=NEW.board_receipt_id
      AND j.status NOT IN ('COMPLETED','CANCELLED') AND b.status='Available'
      AND l.production_quantity=NEW.quantity AND v.current_stock=NEW.previous_stock
      AND NEW.remaining_stock=NEW.previous_stock-NEW.quantity
  ) THEN RAISE(ABORT,'board_stock_changed') END;
END;
