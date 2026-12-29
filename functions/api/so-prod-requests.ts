import { onRequestPost as prepare } from './production-planning/prepare'
import { getAuthenticatedUser } from '../lib/authenticatedUser'
import type { ZohoEnv } from '../../lib/zoho'

type Context = { request: Request; env: ZohoEnv & { DB?: D1Database } }
type PreparedLine = { salesOrderId: string; lineItemId: string; productionStatus: string; balanceQuantity: number; orderedQuantity: number; invoicedQuantity: number }
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })

export async function onRequestPost(context: Context) {
  const db = context.env.DB
  if (!db) return json({ error: 'Database unavailable.' }, 503)
  const user = await getAuthenticatedUser(context.request, db)
  if (!user) return json({ error: 'Authentication required.' }, 401)
  if (user.roleName !== 'SUPERADMIN') {
    const allowed = await db.prepare("SELECT 1 FROM role_menu_permissions WHERE role_id=? AND menu_key='so-prod-request' AND (can_full=1 OR can_create=1)").bind(user.roleId).first()
    if (!allowed) return json({ error: 'SO Production Request create access is required.' }, 403)
  }
  const body = await context.request.json<{ salesOrderId?: unknown; lines?: unknown }>().catch(() => ({} as { salesOrderId?: unknown; lines?: unknown }))
  const orderId = typeof body.salesOrderId === 'string' ? body.salesOrderId.trim() : ''
  const entries = Array.isArray(body.lines) ? body.lines as Array<{ lineItemId?: unknown; quantity?: unknown }> : []
  if (!orderId || !entries.length || entries.length > 200) return json({ error: 'Select a Sales Order and at least one line.' }, 400)
  const quantities = new Map<string, number>()
  for (const entry of entries) {
    const id = typeof entry.lineItemId === 'string' ? entry.lineItemId.trim() : ''
    const quantity = Number(entry.quantity)
    if (!id || quantities.has(id) || !Number.isFinite(quantity) || quantity <= 0) return json({ error: 'Each selected line needs a valid positive quantity.' }, 400)
    quantities.set(id, quantity)
  }
  const headers = new Headers(context.request.headers)
  headers.set('Content-Type', 'application/json')
  const result = await prepare({ env: context.env, request: new Request(context.request.url, { method: 'POST', headers, body: JSON.stringify({ salesOrderIds: [orderId], requestMode: true }) }) })
  if (!result.ok) return result
  const data = await result.json() as { lines: PreparedLine[] }
  const lines = new Map(data.lines.map(line => [line.lineItemId, line]))
  for (const [id, quantity] of quantities) {
    const line = lines.get(id)
    if (!line || line.salesOrderId !== orderId || line.productionStatus !== 'READY' || quantity > line.balanceQuantity)
      return json({ error: 'An item is ineligible or exceeds the available request quantity. Refresh and try again.' }, 409)
  }
  try {
    await db.batch([...quantities].map(([id, quantity]) => {
      const line = lines.get(id)!
      return db.prepare('INSERT INTO so_prod_requests (sales_order_id, sales_order_line_item_id, quantity, ordered_quantity, invoiced_quantity, created_by_user_id) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(orderId, id, quantity, line.orderedQuantity, line.invoicedQuantity, user.id)
    }))
    return json({ success: true, message: 'Production request submitted.' }, 201)
  } catch (error) {
    console.error('[so-prod-request] submission failed', error)
    if (String(error).includes('request_quantity_exceeds_balance')) return json({ error: 'Available quantity changed. Refresh and try again.' }, 409)
    return json({ error: 'Unable to submit the production request.' }, 500)
  }
}
