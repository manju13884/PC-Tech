import { getAuthenticatedUser } from '../lib/authenticatedUser'

interface Env { DB?: D1Database }
interface Context { request: Request; env: Env }
const json = (payload: unknown, status = 200) => Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } })

export async function onRequestGet(context: Context): Promise<Response> {
  const db = context.env.DB
  if (!db) return json({ error: 'Stock Ledger database is unavailable.' }, 503)
  const user = await getAuthenticatedUser(context.request, db)
  if (!user) return json({ error: 'Authentication required.' }, 401)
  if (user.roleName !== 'SUPERADMIN') {
    const allowed = await db.prepare(`SELECT 1 FROM role_menu_permissions
      WHERE role_id=? AND menu_key='inventory-transactions' AND (can_full=1 OR can_view=1)`).bind(user.roleId).first()
    if (!allowed) return json({ error: 'Stock Ledger view access is required.' }, 403)
  }

  const url = new URL(context.request.url)
  const clauses: string[] = []
  const values: unknown[] = []
  const addLike = (key: string, column: string) => { const value = url.searchParams.get(key)?.trim(); if (value) { clauses.push(`${column} LIKE ?`); values.push(`%${value}%`) } }
  const from = url.searchParams.get('date_from')?.trim()
  const to = url.searchParams.get('date_to')?.trim()
  if (from) { clauses.push(`transaction_at >= datetime(?,'-5 hours','-30 minutes')`); values.push(from) }
  if (to) { clauses.push(`transaction_at < datetime(?,'+1 day','-5 hours','-30 minutes')`); values.push(to) }
  addLike('transaction_type', 'transaction_type')
  addLike('material', '(material_no || \' \' || item_name)')
  addLike('reel_number', 'reel_number')
  addLike('reference_number', 'reference_number')
  addLike('location', 'location_name')
  addLike('user', "(created_by || ' ' || approved_by)")

  const query = `WITH ledger_entries AS (
    SELECT l.id AS sort_id, l.transaction_at, l.transaction_type, l.reference_type, l.reference_number,
      m.material_no, m.item_name, m.reel_number, '' AS location_name,
      CASE WHEN l.movement='IN' THEN l.quantity ELSE 0 END AS in_qty,
      CASE WHEN l.movement='OUT' THEN l.quantity ELSE 0 END AS out_qty,
      l.revised_stock AS balance, l.uom,
      CASE WHEN l.reference_type IN ('JOB_TRACKING','JOB_PROCESS') THEN 'Job Consumption' ELSE l.reference_type END AS source,
      COALESCE(creator.full_name,'') AS created_by, COALESCE(approver.full_name,'') AS approved_by, l.remarks
    FROM inventory_stock_ledger l
    INNER JOIN material_inventory_records m ON m.id=l.inventory_stock_id
    LEFT JOIN users creator ON creator.id=l.created_by_user_id
    LEFT JOIN users approver ON approver.id=l.approved_by_user_id
  ), edit_entries AS (
    SELECT -1000000000-h.id AS sort_id, h.action_at AS transaction_at, 'MATERIAL EDIT' AS transaction_type,
      'MATERIAL_EDIT' AS reference_type, m.material_no AS reference_number, m.material_no, m.item_name,
      m.reel_number, '' AS location_name, 0 AS in_qty, 0 AS out_qty, m.reel_weight_kg AS balance, 'KG' AS uom,
      'Material Edit Approval' AS source, r.requested_by_name AS created_by, h.action_by_name AS approved_by,
      'Old Values: ' || h.old_values || '; New Values: ' || h.proposed_values || '; Reason: ' || h.reason AS remarks
    FROM material_inventory_edit_history h
    INNER JOIN material_inventory_edit_requests r ON r.id=h.edit_request_id
    INNER JOIN material_inventory_records m ON m.id=h.inventory_stock_id
    WHERE h.action_type='APPROVED'
  ), receipts AS (
    SELECT -m.id AS sort_id, m.created_at AS transaction_at, 'Material Receipt' AS transaction_type,
      'MATERIAL_INVENTORY' AS reference_type, m.material_no AS reference_number, m.material_no, m.item_name,
      m.reel_number, '' AS location_name,
      m.reel_weight_kg-COALESCE(SUM(CASE WHEN l.movement='IN' THEN l.quantity ELSE -l.quantity END),0) AS in_qty,
      0 AS out_qty,
      m.reel_weight_kg-COALESCE(SUM(CASE WHEN l.movement='IN' THEN l.quantity ELSE -l.quantity END),0) AS balance,
      'KG' AS uom, 'Material Receipt' AS source, COALESCE(creator.full_name,'') AS created_by,
      COALESCE(creator.full_name,'') AS approved_by, 'Material received into Inventory' AS remarks
    FROM material_inventory_records m
    LEFT JOIN inventory_stock_ledger l ON l.inventory_stock_id=m.id
    LEFT JOIN users creator ON creator.id=m.created_by_user_id
    GROUP BY m.id
  ), board_movements AS (
    SELECT -2000000000-b.id AS sort_id, b.created_at AS transaction_at, 'Material Receipt' AS transaction_type,
      'MATERIAL_INVENTORY' AS reference_type, 'PCB-' || printf('%04d',b.id) AS reference_number,
      'PCB-' || printf('%04d',b.id) AS material_no, b.item_name, '' AS reel_number, '' AS location_name,
      b.quantity AS in_qty, 0 AS out_qty, b.quantity AS balance, 'Boards' AS uom, 'Material Receipt' AS source,
      COALESCE(u.full_name,'') AS created_by, COALESCE(u.full_name,'') AS approved_by, 'Material received into Inventory' AS remarks
    FROM inventory_board_receipts b LEFT JOIN users u ON u.id=b.created_by_user_id
    UNION ALL
    SELECT -3000000000-i.id, i.completed_at, 'MATERIAL_ISSUE', 'MATERIAL_ISSUE', 'BMI-' || printf('%06d',i.id),
      'PCB-' || printf('%04d',b.id), b.item_name, '', '', 0, i.issue_quantity, i.remaining_stock, 'Boards',
      'MATERIAL_ISSUE', i.issued_by_name, COALESCE(i.completed_by_name,''), COALESCE(i.remarks,'')
    FROM inventory_board_issues i JOIN inventory_board_receipts b ON b.id=i.board_receipt_id WHERE i.status='COMPLETED'
    UNION ALL
    SELECT -4000000000-a.id, a.approved_at, 'Stock Adjustment', 'STOCK_ADJUSTMENT', 'BSA-' || printf('%06d',a.id),
      'PCB-' || printf('%04d',b.id), b.item_name, '', '',
      CASE WHEN a.adjustment_type='INCREASE' THEN a.adjustment_qty ELSE 0 END,
      CASE WHEN a.adjustment_type='DECREASE' THEN a.adjustment_qty ELSE 0 END,
      a.revised_stock_snapshot, 'Boards', 'STOCK_ADJUSTMENT', a.created_by_name, COALESCE(a.approved_by_name,''), a.remarks
    FROM inventory_board_adjustments a JOIN inventory_board_receipts b ON b.id=a.board_receipt_id WHERE a.status='APPROVED'
    UNION ALL
    SELECT -5000000000-c.id,c.created_at,'PRODUCTION_CONSUMPTION','JOB_TRACKING',j.job_number,
      'PCB-' || printf('%04d',b.id),b.item_name,'','',0,c.quantity,c.remaining_stock,'Boards',
      'Job Consumption',COALESCE(u.full_name,''),COALESCE(u.full_name,''),'Plant Board job consumption'
    FROM job_card_board_consumptions c JOIN inventory_board_receipts b ON b.id=c.board_receipt_id
    JOIN job_cards j ON j.id=c.job_card_id LEFT JOIN users u ON u.id=c.created_by_user_id
  ), movements AS (SELECT * FROM receipts UNION ALL SELECT * FROM ledger_entries UNION ALL SELECT * FROM edit_entries UNION ALL SELECT * FROM board_movements)
  SELECT * FROM movements ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
  ORDER BY transaction_at DESC, sort_id DESC LIMIT 1000`
  const result = await db.prepare(query).bind(...values).all()
  return json({ transactions: result.results ?? [] })
}
