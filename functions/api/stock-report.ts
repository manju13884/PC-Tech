import { getAuthenticatedUser } from '../lib/authenticatedUser'

interface Env { DB?: D1Database }
interface Context { request: Request; env: Env }
const json = (payload: unknown, status = 200) => Response.json(payload, { status, headers: { 'Cache-Control': 'no-store' } })

async function canView(db: D1Database, roleId: number, roleName: string) {
  if (roleName === 'SUPERADMIN') return true
  const permission = await db.prepare(
    `SELECT 1 AS allowed FROM role_menu_permissions
     WHERE role_id = ? AND menu_key IN ('stock-report','material-stock') AND (can_full = 1 OR can_view = 1) LIMIT 1`,
  ).bind(roleId).first()
  return Boolean(permission)
}

async function canDelete(db: D1Database, userId: number, roleName: string) {
  if (roleName === 'SUPERADMIN') return true
  const permission = await db.prepare(
    `SELECT 1 AS allowed FROM user_special_permissions
     WHERE user_id = ? AND permission_key = 'material-stock:delete' AND granted = 1 LIMIT 1`,
  ).bind(userId).first()
  return Boolean(permission)
}

async function canEdit(db: D1Database, roleId: number, roleName: string) {
  if (roleName === 'SUPERADMIN') return true
  const permission = await db.prepare(
    `SELECT 1 AS allowed FROM role_menu_permissions
     WHERE role_id = ? AND menu_key = 'material-stock' AND (can_full = 1 OR can_edit = 1) LIMIT 1`,
  ).bind(roleId).first()
  return Boolean(permission)
}

export async function onRequestGet(context: Context): Promise<Response> {
  if (!context.env.DB) return json({ error: 'Stock Report database is unavailable.' }, 503)
  const user = await getAuthenticatedUser(context.request, context.env.DB)
  if (!user) return json({ error: 'Authentication required.' }, 401)
  if (!await canView(context.env.DB, user.roleId, user.roleName)) return json({ error: 'Stock Report view access is required.' }, 403)
  const deleteAllowed = await canDelete(context.env.DB, user.id, user.roleName)
  const editAllowed = await canEdit(context.env.DB, user.roleId, user.roleName)
  const url = new URL(context.request.url)
  const asOnDate = url.searchParams.get('as_on_date')?.trim() || new Date().toISOString().slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOnDate)) return json({ error: 'As On Date is invalid.' }, 400)

  const stockId = Number(url.searchParams.get('inventory_stock_id'))
  if (url.searchParams.get('transactions') === '1') {
    if (Number.isInteger(stockId) && stockId < 0) {
      const board = await context.env.DB.prepare(`SELECT id, quantity, created_at FROM inventory_board_receipts WHERE id = ? AND created_at < datetime(?,'+1 day','-5 hours','-30 minutes')`).bind(-stockId, asOnDate).first<{ id: number; quantity: number; created_at: string }>()
      if (!board) return json({ error: 'Board receipt was not found.' }, 404)
      const issues = await context.env.DB.prepare(`SELECT i.completed_at AS transaction_date, 'Material Issue' AS transaction_type,
        'BMI-' || printf('%06d',i.id) AS reference_number, 0 AS in_qty, i.issue_quantity AS out_qty,
        i.remaining_stock AS balance, 'Boards' AS uom, 'MATERIAL_ISSUE' AS source,
        i.issued_by_name AS created_by, i.completed_by_name AS approved_by
        FROM inventory_board_issues i WHERE i.board_receipt_id=? AND i.status='COMPLETED'
          AND i.completed_at < datetime(?,'+1 day','-5 hours','-30 minutes') ORDER BY i.completed_at,i.id`).bind(board.id,asOnDate).all()
      const adjustments = await context.env.DB.prepare(`SELECT a.approved_at AS transaction_date, 'Stock Adjustment' AS transaction_type,
        'BSA-' || printf('%06d',a.id) AS reference_number, CASE WHEN a.adjustment_type='INCREASE' THEN a.adjustment_qty ELSE 0 END AS in_qty,
        CASE WHEN a.adjustment_type='DECREASE' THEN a.adjustment_qty ELSE 0 END AS out_qty, a.revised_stock_snapshot AS balance,
        'Boards' AS uom, 'STOCK_ADJUSTMENT' AS source, a.created_by_name AS created_by, a.approved_by_name AS approved_by
        FROM inventory_board_adjustments a WHERE a.board_receipt_id=? AND a.status='APPROVED'
          AND a.approved_at < datetime(?,'+1 day','-5 hours','-30 minutes')`).bind(board.id,asOnDate).all()
      const consumption = await context.env.DB.prepare(`SELECT c.created_at AS transaction_date, 'Production / Job Consumption' AS transaction_type,
        j.job_number AS reference_number, 0 AS in_qty, c.quantity AS out_qty, c.remaining_stock AS balance,
        'Boards' AS uom, 'JOB_TRACKING' AS source, u.full_name AS created_by, u.full_name AS approved_by
        FROM job_card_board_consumptions c JOIN job_cards j ON j.id=c.job_card_id LEFT JOIN users u ON u.id=c.created_by_user_id
        WHERE c.board_receipt_id=? AND c.created_at < datetime(?,'+1 day','-5 hours','-30 minutes')`).bind(board.id,asOnDate).all()
      const movements=[...(issues.results ?? []),...(adjustments.results ?? []),...(consumption.results ?? [])].sort((a,b)=>String(a.transaction_date).localeCompare(String(b.transaction_date)))
      return json({ transactions: [{ transaction_date: board.created_at, transaction_type: 'Material Receipt', reference_number: `PCB-${String(board.id).padStart(4, '0')}`, in_qty: board.quantity, out_qty: 0, balance: board.quantity, uom: 'Boards', source: 'MATERIAL_INVENTORY', created_by: '', approved_by: '' }, ...movements] })
    }
    if (!Number.isInteger(stockId) || stockId <= 0) return json({ error: 'Inventory stock record is required.' }, 400)
    const initial = await context.env.DB.prepare(
      `SELECT m.id, m.material_no, m.created_at,
        m.reel_weight_kg - COALESCE(SUM(CASE WHEN l.movement='IN' THEN l.quantity ELSE -l.quantity END),0) AS initial_quantity
       FROM material_inventory_records m LEFT JOIN inventory_stock_ledger l ON l.inventory_stock_id=m.id
       WHERE m.id=? GROUP BY m.id`,
    ).bind(stockId).first<Record<string, unknown>>()
    if (!initial) return json({ error: 'Material stock record was not found.' }, 404)
    const ledger = await context.env.DB.prepare(
      `SELECT l.transaction_at AS transaction_date,
        CASE WHEN l.transaction_type='PRODUCTION_CONSUMPTION' THEN 'Production / Job Consumption'
          WHEN l.transaction_type='MATERIAL_ISSUE' THEN 'Material Issue' ELSE l.transaction_type END AS transaction_type,
        l.reference_number, m.reel_number,
        CASE WHEN l.movement='IN' THEN l.quantity ELSE 0 END AS in_qty,
        CASE WHEN l.movement='OUT' THEN l.quantity ELSE 0 END AS out_qty,
        l.revised_stock AS balance, l.uom,
        CASE WHEN l.reference_type IN ('JOB_TRACKING','JOB_PROCESS') THEN 'Job Consumption' ELSE l.reference_type END AS source,
        creator.full_name AS created_by, approver.full_name AS approved_by
       FROM inventory_stock_ledger l
       INNER JOIN material_inventory_records m ON m.id=l.inventory_stock_id
       LEFT JOIN users creator ON creator.id=l.created_by_user_id
       LEFT JOIN users approver ON approver.id=l.approved_by_user_id
       WHERE l.inventory_stock_id=? AND l.transaction_at < datetime(?,'+1 day','-5 hours','-30 minutes')
       ORDER BY l.transaction_at ASC, l.id ASC`,
    ).bind(stockId, asOnDate).all()
    const transactions = Date.parse(String(initial.created_at)) < Date.parse(`${asOnDate}T18:30:00.000Z`) ? [{
      transaction_date: initial.created_at, transaction_type: 'Material Receipt', reference_number: initial.material_no,
      in_qty: initial.initial_quantity, out_qty: 0, balance: initial.initial_quantity, uom: 'KG', source: 'MATERIAL_INVENTORY',
      created_by: '', approved_by: '',
    }, ...(ledger.results ?? [])] : ledger.results ?? []
    return json({ transactions })
  }

  const clauses = [`m.created_at < datetime(?,'+1 day','-5 hours','-30 minutes')`]
  const filterValues: unknown[] = [asOnDate]
  const boardClauses = [`b.created_at < datetime(?,'+1 day','-5 hours','-30 minutes')`]
  const boardValues: unknown[] = [asOnDate]
  const filters: Array<[string, string]> = [
    ['material_type', 'm.material_type = ?'], ['paper_type', 'm.paper_type = ?'],
    ['reel_number', 'm.reel_number LIKE ?'], ['gsm', 'm.gsm = ?'], ['bf', 'm.bf = ?'],
    ['reel_size', 'm.reel_size_cm = ?'], ['color', 'm.color = ?'], ['supplier', 'm.vendor_name = ?'],
    ['po_number', 'm.purchase_order_number LIKE ?'],
  ]
  for (const [key, clause] of filters) {
    const value = url.searchParams.get(key)?.trim()
    if (value) { clauses.push(clause); filterValues.push(['reel_number', 'po_number'].includes(key) ? `%${value}%` : value) }
  }
  const material = url.searchParams.get('material')?.trim()
  if (material) { clauses.push('(m.material_no LIKE ? OR m.item_name LIKE ?)'); filterValues.push(`%${material}%`, `%${material}%`) }
  const materialType = url.searchParams.get('material_type')?.trim()
  if (materialType && materialType !== 'Boards') boardClauses.push('0')
  if (['paper_type', 'reel_number', 'gsm', 'bf', 'reel_size', 'color'].some((key) => url.searchParams.get(key)?.trim())) boardClauses.push('0')
  for (const [key, column] of [['ply', 'b.ply'], ['board_length_mm', 'b.length_mm'], ['board_width_mm', 'b.width_mm']] as const) {
    const value = url.searchParams.get(key)?.trim()
    if (value) { clauses.push('0'); boardClauses.push(`${column} = ?`); boardValues.push(value) }
  }
  const supplier = url.searchParams.get('supplier')?.trim()
  if (supplier) { boardClauses.push('b.vendor_name = ?'); boardValues.push(supplier) }
  const po = url.searchParams.get('po_number')?.trim()
  if (po) { boardClauses.push('b.purchase_order_number LIKE ?'); boardValues.push(`%${po}%`) }
  if (material) { boardClauses.push("('PCB-' || printf('%04d', b.id) LIKE ? OR b.item_name LIKE ?)"); boardValues.push(`%${material}%`, `%${material}%`) }
  const stockStatus = url.searchParams.get('stock_status')?.trim().toUpperCase() ?? ''
  const statusClause = stockStatus === 'IN_STOCK' ? 'closing_stock > 0' : stockStatus === 'ZERO_STOCK' ? 'ABS(closing_stock) < 0.000001' : ''
  const sortMap: Record<string, string> = { material_type: 'material_type', material: 'material_no', gsm: 'gsm', bf: 'bf', reel_size: 'reel_size_cm', closing_stock: 'closing_stock', last_transaction: 'last_transaction_date' }
  const sort = sortMap[url.searchParams.get('sort') ?? ''] ?? 'material_type, material_no, gsm, bf, reel_size_cm'
  const direction = url.searchParams.get('direction') === 'desc' ? 'DESC' : 'ASC'
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1)
  const requestedSize = Number(url.searchParams.get('page_size')) || 50
  const pageSize = Math.min(url.searchParams.get('export') === '1' ? 10000 : 200, Math.max(1, requestedSize))

  const cte = `WITH ledger_all AS (
      SELECT inventory_stock_id, SUM(CASE WHEN movement='IN' THEN quantity ELSE -quantity END) net_all
      FROM inventory_stock_ledger GROUP BY inventory_stock_id
    ), ledger_asof AS (
      SELECT inventory_stock_id,
        SUM(CASE WHEN movement='IN' THEN quantity ELSE -quantity END) net_asof,
        SUM(CASE WHEN transaction_type='Material Receipt' AND movement='IN' THEN quantity ELSE 0 END) received,
        SUM(CASE WHEN transaction_type IN ('Material Issue','MATERIAL_ISSUE') AND movement='OUT' THEN quantity ELSE 0 END) issued,
        SUM(CASE WHEN transaction_type='Material Return' AND movement='IN' THEN quantity ELSE 0 END) returned,
        SUM(CASE WHEN transaction_type='Stock Adjustment' AND movement='IN' THEN quantity ELSE 0 END) adjustment_increase,
        SUM(CASE WHEN transaction_type='Stock Adjustment' AND movement='OUT' THEN quantity ELSE 0 END) adjustment_decrease,
        MAX(transaction_at) last_transaction
      FROM inventory_stock_ledger WHERE transaction_at < datetime(?,'+1 day','-5 hours','-30 minutes') GROUP BY inventory_stock_id
    ), report AS (
      SELECT m.id, m.material_type, m.material_no, m.reel_number, m.paper_type, m.gsm, m.bf, m.reel_size_cm,
        m.color, m.vendor_id, m.vendor_name AS supplier, m.purchase_order_id, m.purchase_order_number,
        m.purchase_order_line_item_id, m.item_name, m.item_description, m.po_quantity, m.po_unit, '' location_name,
        m.reel_weight_kg, m.status AS material_status,
        0 AS opening_stock,
        (m.reel_weight_kg - COALESCE(la.net_all,0)) + COALESCE(ld.received,0) AS received_qty,
        COALESCE(ld.issued,0) issued_qty, COALESCE(ld.returned,0) returned_qty,
        COALESCE(ld.adjustment_increase,0) adjustment_increase, COALESCE(ld.adjustment_decrease,0) adjustment_decrease,
        (m.reel_weight_kg - COALESCE(la.net_all,0)) + COALESCE(ld.net_asof,0) AS closing_stock,
        'KG' uom, CASE WHEN ((m.reel_weight_kg - COALESCE(la.net_all,0)) + COALESCE(ld.net_asof,0)) <= 0 THEN 'Consumed'
          WHEN reservation.id IS NOT NULL THEN 'Reserved' ELSE 'Available' END reel_status,
        reservation.job_number AS reserved_for_job,
        CASE WHEN
          NOT EXISTS (SELECT 1 FROM job_card_process_entries jpe WHERE jpe.inventory_stock_id=m.id OR jpe.inventory_stock_id_2=m.id)
          AND NOT EXISTS (SELECT 1 FROM job_tracking_reel_consumptions jtrc WHERE jtrc.inventory_stock_id=m.id)
          AND NOT EXISTS (SELECT 1 FROM inventory_reel_reservations irr WHERE irr.inventory_stock_id=m.id)
          AND NOT EXISTS (SELECT 1 FROM inventory_stock_adjustments isa WHERE isa.inventory_stock_id=m.id)
          AND NOT EXISTS (SELECT 1 FROM inventory_stock_ledger isl WHERE isl.inventory_stock_id=m.id)
          AND NOT EXISTS (SELECT 1 FROM inventory_material_issues imi WHERE imi.inventory_stock_id=m.id)
        THEN 1 ELSE 0 END AS can_delete,
        CASE WHEN
          NOT EXISTS (SELECT 1 FROM inventory_stock_ledger isl WHERE isl.inventory_stock_id=m.id AND isl.movement='OUT')
          AND NOT EXISTS (SELECT 1 FROM job_tracking_reel_consumptions jtrc WHERE jtrc.inventory_stock_id=m.id)
          AND NOT EXISTS (SELECT 1 FROM inventory_material_issues imi WHERE imi.inventory_stock_id=m.id AND imi.status='COMPLETED')
          AND NOT EXISTS (SELECT 1 FROM job_card_process_entries jpe WHERE (jpe.inventory_stock_id=m.id OR jpe.inventory_stock_id_2=m.id) AND jpe.process_status='COMPLETED')
        THEN 1 ELSE 0 END AS can_edit,
        CASE WHEN EXISTS (SELECT 1 FROM material_inventory_edit_requests mier WHERE mier.inventory_stock_id=m.id AND mier.status='PENDING_APPROVAL')
          THEN 1 ELSE 0 END AS edit_pending,
        CASE WHEN ld.last_transaction > m.created_at THEN ld.last_transaction ELSE m.created_at END last_transaction_date,
        m.created_at AS received_date, NULL AS ply, NULL AS board_length_mm, NULL AS board_width_mm
      FROM material_inventory_records m
      LEFT JOIN ledger_all la ON la.inventory_stock_id=m.id
      LEFT JOIN ledger_asof ld ON ld.inventory_stock_id=m.id
      LEFT JOIN inventory_reel_reservations reservation ON reservation.inventory_stock_id=m.id AND reservation.status='ACTIVE'
      WHERE ${clauses.join(' AND ')}
      UNION ALL
      SELECT -b.id, 'Boards', 'PCB-' || printf('%04d', b.id), '', '', NULL, NULL, NULL,
        '', b.vendor_id, b.vendor_name, b.purchase_order_id, b.purchase_order_number,
        b.purchase_order_line_item_id, b.item_name, b.item_description, b.po_quantity, b.po_unit, '',
        0, b.status, 0, b.quantity, COALESCE(bi.issued,0)+COALESCE(bc.consumed,0), 0, COALESCE(ba.increased,0), COALESCE(ba.decreased,0),
        b.quantity-COALESCE(bi.issued,0)+COALESCE(ba.increased,0)-COALESCE(ba.decreased,0)-COALESCE(bc.consumed,0), 'Boards',
        CASE WHEN b.status = 'Hold' THEN 'Hold' WHEN b.quantity-COALESCE(bi.issued,0)+COALESCE(ba.increased,0)-COALESCE(ba.decreased,0)-COALESCE(bc.consumed,0)<=0 THEN 'Consumed' ELSE 'Available' END, NULL, 0, 0, 0,
        MAX(b.created_at,COALESCE(bi.last_transaction,b.created_at),COALESCE(ba.last_transaction,b.created_at),COALESCE(bc.last_transaction,b.created_at)), b.created_at, b.ply, b.length_mm, b.width_mm
      FROM inventory_board_receipts b LEFT JOIN (
        SELECT board_receipt_id, SUM(issue_quantity) AS issued, MAX(completed_at) AS last_transaction
        FROM inventory_board_issues WHERE status='COMPLETED' AND completed_at < datetime(?,'+1 day','-5 hours','-30 minutes') GROUP BY board_receipt_id
      ) bi ON bi.board_receipt_id=b.id LEFT JOIN (
        SELECT board_receipt_id, SUM(CASE WHEN adjustment_type='INCREASE' THEN adjustment_qty ELSE 0 END) AS increased,
          SUM(CASE WHEN adjustment_type='DECREASE' THEN adjustment_qty ELSE 0 END) AS decreased, MAX(approved_at) AS last_transaction
        FROM inventory_board_adjustments WHERE status='APPROVED' AND approved_at < datetime(?,'+1 day','-5 hours','-30 minutes') GROUP BY board_receipt_id
      ) ba ON ba.board_receipt_id=b.id LEFT JOIN (
        SELECT board_receipt_id,SUM(quantity) AS consumed,MAX(created_at) AS last_transaction FROM job_card_board_consumptions
        WHERE created_at < datetime(?,'+1 day','-5 hours','-30 minutes') GROUP BY board_receipt_id
      ) bc ON bc.board_receipt_id=b.id WHERE ${boardClauses.join(' AND ')}
    )`
  const commonValues = [asOnDate, ...filterValues, asOnDate, asOnDate, asOnDate, ...boardValues]
  const whereStatus = statusClause ? `WHERE ${statusClause}` : ''
  const [count, rows, totals] = await Promise.all([
    context.env.DB.prepare(`${cte} SELECT COUNT(*) count FROM report ${whereStatus}`).bind(...commonValues).first<{ count: number }>(),
    context.env.DB.prepare(`${cte} SELECT * FROM report ${whereStatus} ORDER BY ${sort} ${direction} LIMIT ? OFFSET ?`).bind(...commonValues, pageSize, (page - 1) * pageSize).all(),
    context.env.DB.prepare(`${cte} SELECT uom, COUNT(*) total_materials, SUM(closing_stock) total_stock,
      SUM(CASE WHEN closing_stock>0 THEN 1 ELSE 0 END) in_stock,
      SUM(CASE WHEN ABS(closing_stock)<0.000001 THEN 1 ELSE 0 END) zero_stock,
      SUM(CASE WHEN closing_stock<0 THEN 1 ELSE 0 END) negative_stock
      FROM report ${whereStatus} GROUP BY uom`).bind(...commonValues).all(),
  ])
  const reportRows = (rows.results ?? []).map((row) => ({ ...row, can_delete: deleteAllowed ? row.can_delete : 0, can_edit: editAllowed ? row.can_edit : 0 }))
  return json({ rows: reportRows, totals: totals.results ?? [], page, pageSize, total: count?.count ?? 0, lowStockAvailable: false, asOnDate })
}

export async function onRequestDelete(context: Context): Promise<Response> {
  if (!context.env.DB) return json({ error: 'Stock Report database is unavailable.' }, 503)
  const user = await getAuthenticatedUser(context.request, context.env.DB)
  if (!user) return json({ error: 'Authentication required.' }, 401)
  if (!await canView(context.env.DB, user.roleId, user.roleName)) return json({ error: 'Stock Report view access is required.' }, 403)
  if (!await canDelete(context.env.DB, user.id, user.roleName)) return json({ error: 'Material Stock delete access is required.' }, 403)

  const body: { inventory_stock_id?: unknown; reason?: unknown } = await context.request.json<{ inventory_stock_id?: unknown; reason?: unknown }>().catch(() => ({}))
  const stockId = Number(body.inventory_stock_id)
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (!Number.isInteger(stockId) || stockId <= 0) return json({ error: 'Material stock record is required.' }, 400)
  if (!reason) return json({ error: 'Enter a reason for deleting this Material Stock row.' }, 400)
  if (reason.length > 500) return json({ error: 'Deletion reason must not exceed 500 characters.' }, 400)

  const stock = await context.env.DB.prepare('SELECT * FROM material_inventory_records WHERE id = ?').bind(stockId).first<Record<string, unknown>>()
  if (!stock) return json({ error: 'Material stock record was not found.' }, 404)
  const dependency = await context.env.DB.prepare(
    `SELECT EXISTS (SELECT 1 FROM job_card_process_entries WHERE inventory_stock_id=? OR inventory_stock_id_2=?)
      OR EXISTS (SELECT 1 FROM job_tracking_reel_consumptions WHERE inventory_stock_id=?)
      OR EXISTS (SELECT 1 FROM inventory_reel_reservations WHERE inventory_stock_id=?)
      OR EXISTS (SELECT 1 FROM inventory_stock_adjustments WHERE inventory_stock_id=?)
      OR EXISTS (SELECT 1 FROM inventory_stock_ledger WHERE inventory_stock_id=?)
      OR EXISTS (SELECT 1 FROM inventory_material_issues WHERE inventory_stock_id=?) AS in_use`,
  ).bind(stockId, stockId, stockId, stockId, stockId, stockId, stockId).first<{ in_use: number }>()
  if (dependency?.in_use) return json({ error: 'This Material Stock row cannot be deleted because it is mapped or has already been used.' }, 409)

  try {
    const results = await context.env.DB.batch([
      context.env.DB.prepare(
        `INSERT INTO material_inventory_deletions
          (inventory_stock_id, material_no, reel_number, material_snapshot, deletion_reason, deleted_by_user_id, deleted_by_name)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).bind(stockId, String(stock.material_no ?? ''), String(stock.reel_number ?? ''), JSON.stringify(stock), reason, user.id, user.fullName),
      context.env.DB.prepare('DELETE FROM material_inventory_records WHERE id = ?').bind(stockId),
    ])
    if (!results[1]?.success || Number(results[1].meta.changes) !== 1) throw new Error('material_stock_delete_failed')
    return json({ success: true, message: `${String(stock.material_no)} deleted successfully.` })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message.includes('material_stock_is_in_use') || message.includes('FOREIGN KEY')) {
      return json({ error: 'This Material Stock row cannot be deleted because it is mapped or has already been used.' }, 409)
    }
    console.error('[stock-report] Unable to delete material stock', error)
    return json({ error: 'Unable to delete the Material Stock row.' }, 500)
  }
}
