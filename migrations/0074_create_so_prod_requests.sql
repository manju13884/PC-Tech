PRAGMA foreign_keys = ON;
CREATE TABLE so_prod_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sales_order_id TEXT NOT NULL,
  sales_order_line_item_id TEXT NOT NULL,
  quantity REAL NOT NULL CHECK (quantity > 0),
  ordered_quantity REAL NOT NULL,
  invoiced_quantity REAL NOT NULL,
  created_by_user_id INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (created_by_user_id) REFERENCES users(id)
);
CREATE INDEX idx_so_prod_requests_line ON so_prod_requests(sales_order_id, sales_order_line_item_id);
-- Preserve the ability to unplan and replan production created before requests existed.
INSERT INTO so_prod_requests (sales_order_id, sales_order_line_item_id, quantity, ordered_quantity, invoiced_quantity)
SELECT l.zoho_sales_order_id, l.zoho_sales_order_line_item_id, SUM(l.production_quantity), MAX(l.ordered_quantity), 0
FROM production_plan_lines l JOIN production_plans p ON p.id=l.production_plan_id
WHERE p.deleted_at IS NULL AND p.status IN ('PLANNED','TAKEN_FOR_PRODUCTION','PARTIALLY_COMPLETED','COMPLETED','ON_HOLD')
GROUP BY l.zoho_sales_order_id, l.zoho_sales_order_line_item_id;
CREATE TRIGGER validate_so_prod_request BEFORE INSERT ON so_prod_requests
WHEN NEW.created_by_user_id IS NOT NULL
BEGIN
 SELECT RAISE(ABORT, 'request_quantity_exceeds_balance')
 WHERE NEW.quantity > NEW.ordered_quantity - MAX(NEW.invoiced_quantity, COALESCE((
 SELECT SUM(quantity) FROM so_prod_requests WHERE sales_order_id=NEW.sales_order_id AND sales_order_line_item_id=NEW.sales_order_line_item_id),0));
END;
CREATE TRIGGER validate_requested_production_insert BEFORE INSERT ON production_plan_lines
WHEN (SELECT status FROM production_plans WHERE id=NEW.production_plan_id) <> 'DRAFT'
BEGIN
 SELECT RAISE(ABORT, 'production_quantity_exceeds_request') WHERE NEW.production_quantity >
 COALESCE((SELECT SUM(quantity) FROM so_prod_requests WHERE sales_order_id=NEW.zoho_sales_order_id AND sales_order_line_item_id=NEW.zoho_sales_order_line_item_id),0) -
 COALESCE((SELECT SUM(l.production_quantity) FROM production_plan_lines l JOIN production_plans p ON p.id=l.production_plan_id WHERE l.zoho_sales_order_id=NEW.zoho_sales_order_id AND l.zoho_sales_order_line_item_id=NEW.zoho_sales_order_line_item_id AND p.deleted_at IS NULL AND p.status IN ('PLANNED','TAKEN_FOR_PRODUCTION','PARTIALLY_COMPLETED','COMPLETED','ON_HOLD')),0);
END;
CREATE TRIGGER validate_requested_production_finalisation BEFORE UPDATE OF status ON production_plans
WHEN OLD.status='DRAFT' AND NEW.status NOT IN ('DRAFT','CANCELLED')
BEGIN
 SELECT RAISE(ABORT, 'production_quantity_exceeds_request') WHERE EXISTS (
 SELECT 1 FROM production_plan_lines d WHERE d.production_plan_id=NEW.id AND d.production_quantity >
 COALESCE((SELECT SUM(quantity) FROM so_prod_requests WHERE sales_order_id=d.zoho_sales_order_id AND sales_order_line_item_id=d.zoho_sales_order_line_item_id),0) -
 COALESCE((SELECT SUM(l.production_quantity) FROM production_plan_lines l JOIN production_plans p ON p.id=l.production_plan_id WHERE l.zoho_sales_order_id=d.zoho_sales_order_id AND l.zoho_sales_order_line_item_id=d.zoho_sales_order_line_item_id AND l.production_plan_id<>NEW.id AND p.deleted_at IS NULL AND p.status IN ('PLANNED','TAKEN_FOR_PRODUCTION','PARTIALLY_COMPLETED','COMPLETED','ON_HOLD')),0));
END;
