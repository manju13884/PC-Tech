PRAGMA foreign_keys = ON;

CREATE TRIGGER lock_requested_so_specification_mappings_update BEFORE UPDATE ON so_specification_mappings
WHEN EXISTS (SELECT 1 FROM so_prod_requests r WHERE r.sales_order_id = OLD.sales_order_id AND (r.sales_order_line_item_id = OLD.sales_order_line_item_id OR substr(r.sales_order_line_item_id, 1, length(OLD.sales_order_line_item_id || ':child:')) = OLD.sales_order_line_item_id || ':child:') AND r.created_by_user_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'submitted_request_specification_locked'); END;

CREATE TRIGGER lock_requested_so_specification_mappings_delete BEFORE DELETE ON so_specification_mappings
WHEN EXISTS (SELECT 1 FROM so_prod_requests r WHERE r.sales_order_id = OLD.sales_order_id AND (r.sales_order_line_item_id = OLD.sales_order_line_item_id OR substr(r.sales_order_line_item_id, 1, length(OLD.sales_order_line_item_id || ':child:')) = OLD.sales_order_line_item_id || ':child:') AND r.created_by_user_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'submitted_request_specification_locked'); END;

CREATE TRIGGER lock_requested_so_line_child_specifications_update BEFORE UPDATE ON so_line_child_specifications
WHEN EXISTS (SELECT 1 FROM so_prod_requests r WHERE r.sales_order_id = OLD.sales_order_id AND (r.sales_order_line_item_id = OLD.sales_order_line_item_id OR substr(r.sales_order_line_item_id, 1, length(OLD.sales_order_line_item_id || ':child:')) = OLD.sales_order_line_item_id || ':child:') AND r.created_by_user_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'submitted_request_specification_locked'); END;

CREATE TRIGGER lock_requested_so_line_child_specifications_delete BEFORE DELETE ON so_line_child_specifications
WHEN EXISTS (SELECT 1 FROM so_prod_requests r WHERE r.sales_order_id = OLD.sales_order_id AND (r.sales_order_line_item_id = OLD.sales_order_line_item_id OR substr(r.sales_order_line_item_id, 1, length(OLD.sales_order_line_item_id || ':child:')) = OLD.sales_order_line_item_id || ':child:') AND r.created_by_user_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'submitted_request_specification_locked'); END;

CREATE TRIGGER lock_requested_child_insert BEFORE INSERT ON so_line_child_specifications
WHEN EXISTS (SELECT 1 FROM so_prod_requests r WHERE r.sales_order_id = NEW.sales_order_id AND (r.sales_order_line_item_id = NEW.sales_order_line_item_id OR substr(r.sales_order_line_item_id, 1, length(NEW.sales_order_line_item_id || ':child:')) = NEW.sales_order_line_item_id || ':child:') AND r.created_by_user_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'submitted_request_specification_locked'); END;

CREATE TRIGGER lock_requested_product_specification_update BEFORE UPDATE ON product_specification_records
WHEN EXISTS (SELECT 1 FROM so_specification_mappings m WHERE m.product_specification_id=OLD.id) OR EXISTS (SELECT 1 FROM so_line_child_specifications c WHERE c.product_specification_id=OLD.id AND c.is_active=1)
BEGIN SELECT RAISE(ABORT, 'submitted_request_specification_locked'); END;

CREATE TRIGGER lock_requested_product_specification_delete BEFORE DELETE ON product_specification_records
WHEN EXISTS (SELECT 1 FROM so_specification_mappings m WHERE m.product_specification_id=OLD.id) OR EXISTS (SELECT 1 FROM so_line_child_specifications c WHERE c.product_specification_id=OLD.id AND c.is_active=1)
BEGIN SELECT RAISE(ABORT, 'submitted_request_specification_locked'); END;

CREATE TRIGGER lock_requested_mapping_insert BEFORE INSERT ON so_specification_mappings
WHEN EXISTS (SELECT 1 FROM so_prod_requests r WHERE r.sales_order_id = NEW.sales_order_id AND (r.sales_order_line_item_id = NEW.sales_order_line_item_id OR substr(r.sales_order_line_item_id, 1, length(NEW.sales_order_line_item_id || ':child:')) = NEW.sales_order_line_item_id || ':child:') AND r.created_by_user_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'submitted_request_specification_locked'); END;
