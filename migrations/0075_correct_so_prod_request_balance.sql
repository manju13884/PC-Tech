DROP TRIGGER IF EXISTS validate_so_prod_request;
CREATE TRIGGER validate_so_prod_request BEFORE INSERT ON so_prod_requests
WHEN NEW.created_by_user_id IS NOT NULL
BEGIN
 SELECT RAISE(ABORT, 'request_quantity_exceeds_balance')
 WHERE NEW.quantity > MAX(0, NEW.ordered_quantity - MAX(NEW.invoiced_quantity, COALESCE((
 SELECT SUM(l.production_quantity) FROM production_plan_lines l JOIN production_plans p ON p.id=l.production_plan_id WHERE l.zoho_sales_order_id=NEW.sales_order_id AND l.zoho_sales_order_line_item_id=NEW.sales_order_line_item_id AND p.deleted_at IS NULL AND p.status IN ('PLANNED','TAKEN_FOR_PRODUCTION','PARTIALLY_COMPLETED','COMPLETED','ON_HOLD')),0)) - MAX(0, COALESCE((
 SELECT SUM(quantity) FROM so_prod_requests WHERE sales_order_id=NEW.sales_order_id AND sales_order_line_item_id=NEW.sales_order_line_item_id),0) - COALESCE((
 SELECT SUM(l.production_quantity) FROM production_plan_lines l JOIN production_plans p ON p.id=l.production_plan_id WHERE l.zoho_sales_order_id=NEW.sales_order_id AND l.zoho_sales_order_line_item_id=NEW.sales_order_line_item_id AND p.deleted_at IS NULL AND p.status IN ('PLANNED','TAKEN_FOR_PRODUCTION','PARTIALLY_COMPLETED','COMPLETED','ON_HOLD')),0)));
END;
