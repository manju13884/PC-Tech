CREATE TABLE inventory_board_adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  adjustment_date TEXT NOT NULL,
  board_receipt_id INTEGER NOT NULL REFERENCES inventory_board_receipts(id),
  current_stock_snapshot INTEGER NOT NULL CHECK(current_stock_snapshot >= 0),
  adjustment_type TEXT NOT NULL CHECK(adjustment_type IN ('INCREASE','DECREASE')),
  adjustment_qty INTEGER NOT NULL CHECK(adjustment_qty > 0 AND typeof(adjustment_qty)='integer'),
  revised_stock_snapshot INTEGER NOT NULL CHECK(revised_stock_snapshot >= 0),
  reason TEXT NOT NULL, other_reason TEXT, remarks TEXT NOT NULL,
  attachment_name TEXT, attachment_type TEXT, attachment_size INTEGER,
  status TEXT NOT NULL CHECK(status IN ('DRAFT','PENDING_APPROVAL','APPROVED','REJECTED')),
  created_by_user_id INTEGER NOT NULL REFERENCES users(id), created_by_name TEXT NOT NULL, created_by_email TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  submitted_by_user_id INTEGER REFERENCES users(id), submitted_at TEXT,
  approved_by_user_id INTEGER REFERENCES users(id), approved_by_name TEXT, approved_by_email TEXT, approved_at TEXT,
  rejected_by_user_id INTEGER REFERENCES users(id), rejected_by_name TEXT, rejected_by_email TEXT, rejected_at TEXT, rejection_reason TEXT,
  updated_by_user_id INTEGER NOT NULL REFERENCES users(id), updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_board_adjustments_receipt_status ON inventory_board_adjustments(board_receipt_id,status);
CREATE TABLE inventory_board_adjustment_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  adjustment_id INTEGER NOT NULL REFERENCES inventory_board_adjustments(id),
  previous_status TEXT, new_status TEXT NOT NULL, action_type TEXT NOT NULL,
  action_by_user_id INTEGER NOT NULL REFERENCES users(id), action_by_name TEXT NOT NULL,
  action_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, remarks TEXT
);
CREATE VIEW inventory_board_balances AS
  SELECT b.id, b.quantity - COALESCE((SELECT SUM(i.issue_quantity) FROM inventory_board_issues i
    WHERE i.board_receipt_id=b.id AND i.status='COMPLETED'),0)
    + COALESCE((SELECT SUM(CASE a.adjustment_type WHEN 'INCREASE' THEN a.adjustment_qty ELSE -a.adjustment_qty END)
      FROM inventory_board_adjustments a WHERE a.board_receipt_id=b.id AND a.status='APPROVED'),0) AS current_stock
  FROM inventory_board_receipts b;

DROP TRIGGER trg_board_issue_complete_validate;
CREATE TRIGGER trg_board_issue_complete_validate BEFORE UPDATE OF status ON inventory_board_issues
WHEN NEW.status='COMPLETED' AND OLD.status='DRAFT'
BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM inventory_board_receipts b JOIN inventory_board_balances s ON s.id=b.id
    WHERE b.id=NEW.board_receipt_id AND b.status='Available' AND s.current_stock=NEW.original_available_stock
      AND NEW.remaining_stock=NEW.original_available_stock-NEW.issue_quantity)
    THEN RAISE(ABORT, 'board_stock_changed') END;
END;
CREATE TRIGGER trg_board_adjustment_approve_validate BEFORE UPDATE OF status ON inventory_board_adjustments
WHEN NEW.status='APPROVED'
BEGIN
  SELECT CASE WHEN OLD.status<>'PENDING_APPROVAL' OR NOT EXISTS (
    SELECT 1 FROM inventory_board_receipts b JOIN inventory_board_balances s ON s.id=b.id
    WHERE b.id=NEW.board_receipt_id AND b.status='Available' AND s.current_stock=NEW.current_stock_snapshot
      AND NEW.revised_stock_snapshot=s.current_stock + CASE NEW.adjustment_type WHEN 'INCREASE' THEN NEW.adjustment_qty ELSE -NEW.adjustment_qty END
      AND NEW.revised_stock_snapshot>=0)
    THEN RAISE(ABORT, 'board_stock_changed') END;
END;
CREATE TRIGGER trg_board_adjustment_approved_locked BEFORE UPDATE ON inventory_board_adjustments
WHEN OLD.status='APPROVED' BEGIN SELECT RAISE(ABORT, 'board_adjustment_approved'); END;
CREATE TRIGGER trg_board_adjustment_history_insert AFTER INSERT ON inventory_board_adjustments BEGIN
  INSERT INTO inventory_board_adjustment_history(adjustment_id,previous_status,new_status,action_type,action_by_user_id,action_by_name)
  VALUES(NEW.id,NULL,NEW.status,CASE WHEN NEW.status='PENDING_APPROVAL' THEN 'SUBMITTED' ELSE 'SAVED_DRAFT' END,NEW.created_by_user_id,NEW.created_by_name);
END;
CREATE TRIGGER trg_board_adjustment_history_update AFTER UPDATE ON inventory_board_adjustments BEGIN
  INSERT INTO inventory_board_adjustment_history(adjustment_id,previous_status,new_status,action_type,action_by_user_id,action_by_name,remarks)
  VALUES(NEW.id,OLD.status,NEW.status,CASE WHEN NEW.status='APPROVED' THEN 'APPROVED' WHEN NEW.status='REJECTED' THEN 'REJECTED'
    WHEN NEW.status='PENDING_APPROVAL' THEN 'SUBMITTED' ELSE 'SAVED_DRAFT' END,NEW.updated_by_user_id,
    COALESCE((SELECT full_name FROM users WHERE id=NEW.updated_by_user_id),''),CASE WHEN NEW.status='REJECTED' THEN NEW.rejection_reason END);
END;
