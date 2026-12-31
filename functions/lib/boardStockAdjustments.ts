import type { AuthenticatedUser } from './authenticatedUser'

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } })
const reasons = ['Physical Stock Verification','Excess Stock Found','Shortage','Damaged Material','Production Wastage','Wrong Previous Entry','Reel Weight Correction','Other']

async function stock(db: D1Database, id: number) {
  return db.prepare(`SELECT s.current_stock FROM inventory_board_receipts b JOIN inventory_board_balances s ON s.id=b.id
    WHERE b.id=? AND b.status='Available'`).bind(id).first<{current_stock:number}>()
}

export async function listBoardAdjustments(db: D1Database, user: AuthenticatedUser, url: URL) {
  const clauses: string[] = []
  const values: unknown[] = [user.id]
  const filters: Array<[string,string]> = [['adjustment_number','a.adjustment_number LIKE ?'],['material_type','a.material_type = ?'],
    ['material','CAST(a.inventory_stock_id AS TEXT) = ?'],['reason','a.reason = ?'],['status','a.status = ?'],['created_by','a.created_by_name LIKE ?'],
    ['date_from','a.adjustment_date >= ?'],['date_to','a.adjustment_date <= ?']]
  for (const [key, clause] of filters) {
    const value=url.searchParams.get(key)?.trim()
    if(value){clauses.push(clause);values.push(['adjustment_number','created_by'].includes(key)?`%${value}%`:value)}
  }
  const result=await db.prepare(`SELECT a.*, b.item_name, b.item_description, b.vendor_name, b.purchase_order_number,
    'PCB-' || printf('%04d',b.id) AS material_no, '' AS paper_type, '' AS reel_number, NULL AS gsm, NULL AS bf,
    NULL AS reel_size_cm, '' AS color,
    CASE WHEN a.status IN ('DRAFT','REJECTED') AND a.created_by_user_id=? THEN 1 ELSE 0 END AS can_edit
    FROM (SELECT x.*, -x.id AS public_id, -x.board_receipt_id AS inventory_stock_id, 'Boards' AS material_type,
      'Boards' AS uom, 'BSA-' || printf('%06d',x.id) AS adjustment_number FROM inventory_board_adjustments x) a
    JOIN inventory_board_receipts b ON b.id=a.board_receipt_id ${clauses.length?`WHERE ${clauses.join(' AND ')}`:''}`)
    .bind(...values).all<Record<string,unknown>>()
  return (result.results ?? []).map(row=>({...row,id:row.public_id}))
}

export async function handleBoardAdjustment(db:D1Database,user:AuthenticatedUser,body:Record<string,unknown>,canWrite:boolean):Promise<Response> {
  const text=(key:string)=>typeof body[key]==='string' ? (body[key] as string).trim() : ''
  const action=text('action')||'save_draft', id=Number(body.id), boardAdjustmentId=-id
  if (['approve','preview_approval','reject'].includes(action)) {
    if(user.roleName!=='SUPERADMIN') return json({error:'Only SUPERADMIN can approve or reject Stock Adjustments.'},403)
    const adjustment=await db.prepare("SELECT * FROM inventory_board_adjustments WHERE id=? AND status='PENDING_APPROVAL'")
      .bind(boardAdjustmentId).first<Record<string,unknown>>()
    if(!adjustment) return json({error:'This Stock Adjustment is not pending approval or has already been processed.'},409)
    if(action==='reject') {
      const reason=text('rejection_reason')
      if(!reason) return json({error:'Rejection Reason is required.'},400)
      const updated=await db.prepare(`UPDATE inventory_board_adjustments SET status='REJECTED',rejected_by_user_id=?,rejected_by_name=?,
        rejected_by_email=?,rejected_at=CURRENT_TIMESTAMP,rejection_reason=?,updated_by_user_id=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND status='PENDING_APPROVAL' RETURNING id`).bind(user.id,user.fullName,user.email,reason,user.id,boardAdjustmentId).first()
      return updated?json({success:true}):json({error:'This Stock Adjustment has already been processed.'},409)
    }
    const currentStock=await stock(db,Number(adjustment.board_receipt_id))
    if(!currentStock) return json({error:'The selected Board stock record is unavailable.'},409)
    const current=Number(currentStock.current_stock), quantity=Number(adjustment.adjustment_qty)
    const revised=adjustment.adjustment_type==='INCREASE'?current+quantity:current-quantity
    if(revised<0) return json({error:`Approval blocked. Latest stock is ${current} Boards and cannot be decreased by ${quantity} Boards.`},409)
    if(action==='preview_approval') return json({currentStock:current,adjustmentQty:quantity,revisedStock:revised,uom:'Boards'})
    if(typeof body.expected_current_stock!=='number'||!Number.isSafeInteger(body.expected_current_stock)||body.expected_current_stock!==current)
      return json({error:`Stock changed after approval confirmation. Latest stock is ${current} Boards. Review and approve again.`},409)
    try {
      const updated=await db.prepare(`UPDATE inventory_board_adjustments SET status='APPROVED',current_stock_snapshot=?,revised_stock_snapshot=?,
        approved_by_user_id=?,approved_by_name=?,approved_by_email=?,approved_at=CURRENT_TIMESTAMP,updated_by_user_id=?,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND status='PENDING_APPROVAL' RETURNING id`).bind(current,revised,user.id,user.fullName,user.email,user.id,boardAdjustmentId).first()
      return updated?json({success:true,revisedStock:revised}):json({error:'This Stock Adjustment has already been processed.'},409)
    } catch(error) { console.error('[board-adjustments] approval failed',error); return json({error:'Board stock or adjustment status changed. Refresh and retry.'},409) }
  }
  if(!['save_draft','submit'].includes(action)) return json({error:'Invalid Stock Adjustment action.'},400)
  if(!canWrite) return json({error:'Stock Adjustment create or edit access is required.'},403)
  const existing=Number.isInteger(id)&&id<0, receiptId=-Number(body.inventory_stock_id), quantity=Number(body.adjustment_qty)
  const date=text('adjustment_date'), type=text('adjustment_type').toUpperCase(), reason=text('reason'), other=text('other_reason'), remarks=text('remarks')
  if((id>0)||text('material_type')!=='Boards'||!Number.isSafeInteger(receiptId)||receiptId<=0||!Number.isSafeInteger(quantity)||quantity<=0||
    !/^\d{4}-\d{2}-\d{2}$/.test(date)||!['INCREASE','DECREASE'].includes(type)||!reasons.includes(reason)||!remarks||(reason==='Other'&&!other))
    return json({error:'Complete all mandatory fields and enter a whole number of Boards.'},400)
  const balance=await stock(db,receiptId)
  if(!balance) return json({error:'The selected Board stock record is invalid.'},400)
  const current=Number(balance.current_stock), revised=type==='INCREASE'?current+quantity:current-quantity
  if(!Number.isSafeInteger(revised)||revised<0) return json({error:'Revised Stock cannot be negative or exceed the supported quantity.'},400)
  const status=action==='submit'?'PENDING_APPROVAL':'DRAFT'
  const attachment=body.attachment&&typeof body.attachment==='object'?body.attachment as Record<string,unknown>:{}
  const attachmentSize=typeof attachment.size==='number'&&Number.isSafeInteger(attachment.size)?attachment.size:null
  const values=[date,receiptId,current,type,quantity,revised,reason,other||null,remarks,
    typeof attachment.name==='string'?attachment.name.slice(0,255):null,typeof attachment.type==='string'?attachment.type.slice(0,100):null,attachmentSize,
    status,status==='PENDING_APPROVAL'?user.id:null,status==='PENDING_APPROVAL'?new Date().toISOString():null]
  if(existing) {
    const updated=await db.prepare(`UPDATE inventory_board_adjustments SET adjustment_date=?,board_receipt_id=?,current_stock_snapshot=?,adjustment_type=?,
      adjustment_qty=?,revised_stock_snapshot=?,reason=?,other_reason=?,remarks=?,attachment_name=?,attachment_type=?,attachment_size=?,status=?,
      submitted_by_user_id=?,submitted_at=?,updated_by_user_id=?,updated_at=CURRENT_TIMESTAMP
      WHERE id=? AND created_by_user_id=? AND status IN ('DRAFT','REJECTED') RETURNING id`)
      .bind(...values,user.id,boardAdjustmentId,user.id).first()
    return updated?json({success:true,id,status}):json({error:'Only the creator can edit a Draft or Rejected Stock Adjustment.'},409)
  }
  const inserted=await db.prepare(`INSERT INTO inventory_board_adjustments(adjustment_date,board_receipt_id,current_stock_snapshot,adjustment_type,
    adjustment_qty,revised_stock_snapshot,reason,other_reason,remarks,attachment_name,attachment_type,attachment_size,status,submitted_by_user_id,submitted_at,
    created_by_user_id,created_by_name,created_by_email,updated_by_user_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .bind(...values,user.id,user.fullName,user.email,user.id).run()
  return json({success:true,id:-Number(inserted.meta.last_row_id),status},201)
}
