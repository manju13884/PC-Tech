import { getProductionPlanningCustomerIds, getProductionPlanningOrders } from '../../../lib/salesOrders'
import { cachedProductionPlanningCustomerIds, cachedProductionPlanningOrders } from '../../../lib/salesOrderCache'
import type { ZohoEnv } from '../../../lib/zoho'
import { getAuthenticatedUser } from '../../lib/authenticatedUser'

export async function onRequestGet(context: { request: Request; env: ZohoEnv & { DB?: D1Database } }): Promise<Response> {
  const db = context.env.DB
  if (!db) return Response.json({ error: 'Production Planning database is unavailable.' }, { status: 503 })
  const user = await getAuthenticatedUser(context.request, db)
  if (!user) return Response.json({ error: 'Authentication required.' }, { status: 401 })
  if (user.roleName !== 'SUPERADMIN') {
    const allowed = await db.prepare("SELECT 1 AS allowed FROM role_menu_permissions WHERE role_id = ? AND menu_key IN ('production-planning', 'so-prod-request') AND (can_full = 1 OR can_view = 1 OR can_create = 1)").bind(user.roleId).first()
    if (!allowed) return Response.json({ error: 'Production Planning view access is required.' }, { status: 403 })
  }
  try {
    const params = new URL(context.request.url).searchParams
    if (params.get('orders') === 'true') {
      if (params.get('requested') === 'true') {
        const pending = await db.prepare(`
          SELECT request.sales_order_id
          FROM so_prod_requests request
          GROUP BY request.sales_order_id, request.sales_order_line_item_id
          HAVING SUM(request.quantity) > COALESCE((
            SELECT SUM(line.production_quantity)
            FROM production_plan_lines line JOIN production_plans plan ON plan.id = line.production_plan_id
            WHERE line.zoho_sales_order_id = request.sales_order_id
              AND line.zoho_sales_order_line_item_id = request.sales_order_line_item_id
              AND plan.deleted_at IS NULL
              AND plan.status IN ('PLANNED', 'TAKEN_FOR_PRODUCTION', 'PARTIALLY_COMPLETED', 'COMPLETED', 'ON_HOLD')
          ), 0)`).all<{ sales_order_id: string }>()
        const requestedOrders = new Set((pending.results ?? []).map(row => row.sales_order_id))
        if (!requestedOrders.size) return Response.json([], { headers: { 'Cache-Control': 'no-store' } })
        const orders = await cachedProductionPlanningOrders(context.env, () => getProductionPlanningOrders(context.env))
        return Response.json(orders.filter(order => requestedOrders.has(order.salesorder_id)), { headers: { 'Cache-Control': 'no-store' } })
      }
      return Response.json(await cachedProductionPlanningOrders(context.env, () => getProductionPlanningOrders(context.env)), { headers: { 'Cache-Control': 'no-store' } })
    }
    return Response.json(await cachedProductionPlanningCustomerIds(context.env, () => getProductionPlanningCustomerIds(context.env)), { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    console.error('[production-planning-customers] Unable to load eligible customers', error)
    return Response.json({ error: 'Unable to load eligible customers.' }, { status: 502 })
  }
}
