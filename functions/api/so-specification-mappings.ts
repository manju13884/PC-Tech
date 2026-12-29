import { isMappableSalesOrder } from '../../src/features/so-specification-mapping/salesOrderEligibility'
import { getZohoSalesOrderById, getZohoSalesOrdersByCustomer } from '../../lib/salesOrders'
import { cachedCustomerSalesOrders, cachedSalesOrder } from '../../lib/salesOrderCache'
import type { ZohoEnv } from '../../lib/zoho'
import { getAuthenticatedUser } from '../lib/authenticatedUser'

interface Env extends ZohoEnv { DB?: D1Database }
interface Context { request: Request; env: Env }
interface AdditionalSpecificationInput { specificationId?: unknown; quantity?: unknown }
interface MappingInput { lineItemId?: unknown; specificationId?: unknown; additionalSpecifications?: unknown }
interface SubmissionBody { customerId?: unknown; salesOrderId?: unknown; mappings?: unknown }

const json = (payload: unknown, status = 200) => Response.json(payload, {
  status,
  headers: { 'Cache-Control': 'no-store' },
})

async function hasPermission(db: D1Database, roleId: number, roleName: string, action: 'view' | 'save') {
  if (roleName === 'SUPERADMIN') return true
  const row = await db.prepare(
    `SELECT can_full, can_view, can_create, can_edit
     FROM role_menu_permissions WHERE role_id = ? AND menu_key = 'so-specification-mapping'`,
  ).bind(roleId).first<{ can_full: number; can_view: number; can_create: number; can_edit: number }>()
  return Boolean(row && (row.can_full === 1 || (action === 'view' ? row.can_view === 1 : row.can_create === 1 || row.can_edit === 1)))
}

export async function onRequestGet(context: Context): Promise<Response> {
  if (!context.env.DB) return json({ error: 'SO Specification Mapping database is unavailable.' }, 503)
  const user = await getAuthenticatedUser(context.request, context.env.DB)
  if (!user) return json({ error: 'Authentication required.' }, 401)
  if (!await hasPermission(context.env.DB, user.roleId, user.roleName, 'view')) return json({ error: 'View access required.' }, 403)
  const salesOrderId = new URL(context.request.url).searchParams.get('sales_order_id')?.trim() ?? ''
  if (!salesOrderId) return json({ error: 'Sales Order is required.' }, 400)

  const [result, childResult, lockResult] = await Promise.all([
    context.env.DB.prepare(
      `SELECT sales_order_line_item_id, product_specification_id
       FROM so_specification_mappings
       WHERE sales_order_id = ?
       ORDER BY id ASC`,
    ).bind(salesOrderId).all(),
    context.env.DB.prepare(
      `SELECT sales_order_line_item_id, product_specification_id, quantity
       FROM so_line_child_specifications
       WHERE sales_order_id = ? AND is_active = 1
       ORDER BY sales_order_line_item_id, display_order, id`,
    ).bind(salesOrderId).all(),
    context.env.DB.prepare(
      `SELECT DISTINCT CASE WHEN instr(sales_order_line_item_id, ':child:') > 0
        THEN substr(sales_order_line_item_id, 1, instr(sales_order_line_item_id, ':child:') - 1)
        ELSE sales_order_line_item_id END AS line_id
       FROM so_prod_requests WHERE sales_order_id = ? AND created_by_user_id IS NOT NULL`,
    ).bind(salesOrderId).all<{ line_id: string }>(),
  ])
  return json({ mappings: result.results ?? [], childMappings: childResult.results ?? [], lockedLineIds: (lockResult.results ?? []).map(row => row.line_id) })
}

export async function onRequestPost(context: Context): Promise<Response> {
  if (!context.env.DB) return json({ error: 'SO Specification Mapping database is unavailable.' }, 503)
  const user = await getAuthenticatedUser(context.request, context.env.DB)
  if (!user) return json({ error: 'Authentication required.' }, 401)
  if (!await hasPermission(context.env.DB, user.roleId, user.roleName, 'save')) return json({ error: 'Create or edit access required.' }, 403)

  const body = await context.request.json<SubmissionBody>().catch(() => ({}))
  const customerId = typeof body.customerId === 'string' ? body.customerId.trim() : ''
  const salesOrderId = typeof body.salesOrderId === 'string' ? body.salesOrderId.trim() : ''
  const mappings = Array.isArray(body.mappings) ? body.mappings as MappingInput[] : []
  if (!customerId || !salesOrderId) return json({ error: 'Customer and Sales Order are required.' }, 400)

  const customerOrders = await cachedCustomerSalesOrders(context.env, customerId, () => getZohoSalesOrdersByCustomer(customerId, context.env), true)
  if (!customerOrders.some((order) => order.salesorder_id === salesOrderId)) {
    return json({ error: 'The selected Sales Order does not belong to the selected customer.' }, 400)
  }
  const salesOrder = await cachedSalesOrder(context.env, salesOrderId, () => getZohoSalesOrderById(salesOrderId, context.env), true)
  if (!salesOrder) return json({ error: 'Sales Order was not found.' }, 404)
  if (!isMappableSalesOrder(salesOrder)) {
    return json({ error: `Sales Order ${salesOrder.salesorder_number} is ${salesOrder.order_status || salesOrder.status} and cannot be mapped. Only Open or Confirmed Sales Orders can be mapped.` }, 409)
  }
  if (salesOrder.line_items.length === 0) return json({ error: 'The Sales Order has no items to map.' }, 400)

  const submittedByLine = new Map<string, { primary: number; additional: Array<{ specificationId: number; quantity: number }> }>()
  for (const mapping of mappings) {
    const lineItemId = typeof mapping.lineItemId === 'string' ? mapping.lineItemId.trim() : ''
    const specificationId = Number(mapping.specificationId)
    const additionalInputs = Array.isArray(mapping.additionalSpecifications) ? mapping.additionalSpecifications as AdditionalSpecificationInput[] : []
    const additional = additionalInputs.map((value) => ({ specificationId: Number(value.specificationId), quantity: Number(value.quantity) }))
    const additionalIds = additional.map((value) => value.specificationId)
    if (!lineItemId || !Number.isInteger(specificationId) || specificationId <= 0 || submittedByLine.has(lineItemId)) {
      return json({ error: 'Every Sales Order item must have one valid Product Specification.' }, 400)
    }
    if (additional.some((value) => !Number.isInteger(value.specificationId) || value.specificationId <= 0 || value.specificationId === specificationId || !Number.isFinite(value.quantity) || value.quantity <= 0)
      || new Set(additionalIds).size !== additionalIds.length) {
      return json({ error: 'Every Additional Product must have a unique Product Specification and a quantity greater than zero.' }, 400)
    }
    submittedByLine.set(lineItemId, { primary: specificationId, additional })
  }
  if (submittedByLine.size !== salesOrder.line_items.length || salesOrder.line_items.some((line) => !submittedByLine.has(line.line_item_id))) {
    return json({ error: 'Product Specification mapping is mandatory for every Sales Order item.' }, 400)
  }

  const specificationIds = [...new Set([...submittedByLine.values()].flatMap((mapping) => [mapping.primary, ...mapping.additional.map((value) => value.specificationId)]))]
  const placeholders = specificationIds.map(() => '?').join(', ')
  const specificationResult = await context.env.DB.prepare(
    `SELECT id, customer_name FROM product_specification_records WHERE customer_id = ? AND id IN (${placeholders})`,
  ).bind(customerId, ...specificationIds).all<{ id: number; customer_name: string }>()
  const validIds = new Set((specificationResult.results ?? []).map((row) => Number(row.id)))
  if (validIds.size !== specificationIds.length) {
    return json({ error: 'One or more Product Specifications do not belong to the selected customer.' }, 400)
  }

  const [lockedResult, existingResult, existingChildrenResult] = await Promise.all([
    context.env.DB.prepare(`SELECT DISTINCT CASE WHEN instr(sales_order_line_item_id, ':child:') > 0
      THEN substr(sales_order_line_item_id, 1, instr(sales_order_line_item_id, ':child:') - 1) ELSE sales_order_line_item_id END AS line_id
      FROM so_prod_requests WHERE sales_order_id = ? AND created_by_user_id IS NOT NULL`).bind(salesOrderId).all<{ line_id: string }>(),
    context.env.DB.prepare('SELECT sales_order_line_item_id, product_specification_id FROM so_specification_mappings WHERE sales_order_id = ?').bind(salesOrderId).all<{ sales_order_line_item_id: string; product_specification_id: number }>(),
    context.env.DB.prepare('SELECT sales_order_line_item_id, product_specification_id, quantity FROM so_line_child_specifications WHERE sales_order_id = ? AND is_active = 1 ORDER BY display_order, id').bind(salesOrderId).all<{ sales_order_line_item_id: string; product_specification_id: number; quantity: number }>(),
  ])
  const locked = new Set((lockedResult.results ?? []).map(row => row.line_id))
  for (const lineId of locked) {
    const submitted = submittedByLine.get(lineId)
    if (!submitted) continue
    const existing = (existingResult.results ?? []).find(row => row.sales_order_line_item_id === lineId)
    const children = (existingChildrenResult.results ?? []).filter(row => row.sales_order_line_item_id === lineId)
    if (!existing || Number(existing.product_specification_id) !== submitted.primary || children.length !== submitted.additional.length ||
      children.some((child, index) => Number(child.product_specification_id) !== submitted.additional[index].specificationId || Number(child.quantity) !== submitted.additional[index].quantity)) {
      return json({ error: 'Product Specifications cannot be changed for items with a submitted SO Production Request.' }, 409)
    }
  }

  const customerName = specificationResult.results?.[0]?.customer_name ?? customerId
  const statements = salesOrder.line_items.filter(line => !locked.has(line.line_item_id)).map((line) => context.env.DB!.prepare(
    `INSERT INTO so_specification_mappings (
       sales_order_id, sales_order_number, customer_id, customer_name,
       sales_order_line_item_id, item_id, item_name, product_specification_id,
       created_by_user_id, updated_by_user_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(sales_order_id, sales_order_line_item_id) DO UPDATE SET
       sales_order_number = excluded.sales_order_number,
       customer_id = excluded.customer_id,
       customer_name = excluded.customer_name,
       item_id = excluded.item_id,
       item_name = excluded.item_name,
       product_specification_id = excluded.product_specification_id,
       updated_by_user_id = excluded.updated_by_user_id,
       updated_at = CURRENT_TIMESTAMP`,
  ).bind(
    salesOrder.salesorder_id, salesOrder.salesorder_number, customerId, customerName,
    line.line_item_id, line.item_id, line.name, submittedByLine.get(line.line_item_id)!.primary,
    user.id, user.id,
  ))
  for (const line of salesOrder.line_items) {
    if (locked.has(line.line_item_id)) continue
    statements.push(context.env.DB.prepare(
      `UPDATE so_line_child_specifications
       SET is_active = 0, updated_by_user_id = ?, updated_at = CURRENT_TIMESTAMP
       WHERE sales_order_id = ? AND sales_order_line_item_id = ? AND is_active = 1`,
    ).bind(user.id, salesOrder.salesorder_id, line.line_item_id))
    submittedByLine.get(line.line_item_id)!.additional.forEach((additional, index) => {
      statements.push(context.env.DB!.prepare(
        `INSERT INTO so_line_child_specifications (
           sales_order_id, sales_order_line_item_id, product_specification_id,
           display_order, is_active, created_by_user_id, updated_by_user_id, quantity
         ) VALUES (?, ?, ?, ?, 1, ?, ?, ?)
         ON CONFLICT(sales_order_id, sales_order_line_item_id, product_specification_id) DO UPDATE SET
           display_order = excluded.display_order,
           quantity = excluded.quantity,
           is_active = 1,
           updated_by_user_id = excluded.updated_by_user_id,
           updated_at = CURRENT_TIMESTAMP`,
      ).bind(salesOrder.salesorder_id, line.line_item_id, additional.specificationId, index + 1, user.id, user.id, additional.quantity))
    })
  }
  try {
    if (statements.length) await context.env.DB.batch(statements)
  } catch (error) {
    if (String(error).includes('submitted_request_specification_locked')) return json({ error: 'A production request was submitted. Refresh: its Product Specifications are locked.' }, 409)
    throw error
  }
  const additionalMapped = [...submittedByLine.values()].reduce((total, mapping) => total + mapping.additional.length, 0)
  return json({ success: true, mappedItems: salesOrder.line_items.length, additionalMapped })
}
