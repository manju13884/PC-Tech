export async function attachSpecificationLocks(db: D1Database, rows: unknown[]): Promise<unknown[]> {
  if (rows.length === 0) return []
  const records = rows as Record<string, unknown>[]
  const ids = JSON.stringify(records.map(record => Number(record.id)))
  const result = await db.prepare(`
    WITH requested AS (SELECT CAST(value AS INTEGER) AS id FROM json_each(?))
    SELECT specification_id,
      GROUP_CONCAT(DISTINCT sales_order_number) AS sales_orders,
      GROUP_CONCAT(DISTINCT production_plan) AS production_plans,
      GROUP_CONCAT(DISTINCT request_order) AS request_orders
    FROM (
      SELECT requested.id AS specification_id, line.sales_order_number,
        plan.plan_number || ' (' || plan.status || ')' AS production_plan, NULL AS request_order
      FROM requested
      INNER JOIN production_plan_lines line
        ON line.customer_product_specification_id = requested.id OR line.approved_specification_revision_id = requested.id
      INNER JOIN production_plans plan ON plan.id = line.production_plan_id
      UNION ALL
      SELECT requested.id AS specification_id, line.sales_order_number,
        plan.plan_number || ' (' || plan.status || ')' AS production_plan, NULL AS request_order
      FROM requested
      INNER JOIN so_line_child_specifications child ON child.product_specification_id = requested.id
      INNER JOIN production_plan_lines line
        ON line.zoho_sales_order_id = child.sales_order_id
       AND line.zoho_sales_order_line_item_id = child.sales_order_line_item_id || ':child:' || child.product_specification_id
      INNER JOIN production_plans plan ON plan.id = line.production_plan_id
      UNION ALL
      SELECT requested.id, mapping.sales_order_number, NULL, NULL
      FROM requested JOIN so_specification_mappings mapping ON mapping.product_specification_id = requested.id
      UNION ALL
      SELECT requested.id, mapping.sales_order_number, NULL, NULL
      FROM requested JOIN so_line_child_specifications child ON child.product_specification_id = requested.id AND child.is_active = 1
      JOIN so_specification_mappings mapping ON mapping.sales_order_id = child.sales_order_id AND mapping.sales_order_line_item_id = child.sales_order_line_item_id
      UNION ALL
      SELECT requested.id, mapping.sales_order_number, NULL, mapping.sales_order_number
      FROM requested JOIN so_specification_mappings mapping ON mapping.product_specification_id = requested.id
      JOIN so_prod_requests request ON request.sales_order_id = mapping.sales_order_id
        AND (request.sales_order_line_item_id = mapping.sales_order_line_item_id OR substr(request.sales_order_line_item_id, 1, length(mapping.sales_order_line_item_id || ':child:')) = mapping.sales_order_line_item_id || ':child:')
        AND request.created_by_user_id IS NOT NULL
      UNION ALL
      SELECT requested.id, mapping.sales_order_number, NULL, mapping.sales_order_number
      FROM requested JOIN so_line_child_specifications child ON child.product_specification_id = requested.id AND child.is_active = 1
      JOIN so_specification_mappings mapping ON mapping.sales_order_id = child.sales_order_id AND mapping.sales_order_line_item_id = child.sales_order_line_item_id
      JOIN so_prod_requests request ON request.sales_order_id = child.sales_order_id
        AND (request.sales_order_line_item_id = child.sales_order_line_item_id OR substr(request.sales_order_line_item_id, 1, length(child.sales_order_line_item_id || ':child:')) = child.sales_order_line_item_id || ':child:')
        AND request.created_by_user_id IS NOT NULL
    ) associations
    GROUP BY specification_id
  `).bind(ids).all<{ specification_id: number; sales_orders: string; production_plans: string; request_orders: string }>()
  const locks = new Map((result.results ?? []).map(lock => [lock.specification_id, lock]))
  return records.map(record => ({
    ...record,
    locked_sales_orders: locks.get(Number(record.id))?.sales_orders ?? '',
    locked_production_plans: locks.get(Number(record.id))?.production_plans ?? '',
    locked_request_orders: locks.get(Number(record.id))?.request_orders ?? '',
  }))
}
