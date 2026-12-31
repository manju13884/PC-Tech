import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { build } from 'esbuild'

test('Board adjustments and issues share a guarded balance without changing Paper', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY, full_name TEXT); INSERT INTO users VALUES(1,'Tester');
    CREATE TABLE inventory_board_receipts(id INTEGER PRIMARY KEY,quantity INTEGER,status TEXT);
    INSERT INTO inventory_board_receipts VALUES(1,10,'Available');
    CREATE TABLE material_inventory_records(id INTEGER PRIMARY KEY,reel_weight_kg REAL);
    INSERT INTO material_inventory_records VALUES(1,100);`)
  for (const name of ['0077_create_board_material_issues.sql','0078_create_board_stock_adjustments.sql'])
    db.exec(readFileSync(`migrations/${name}`, 'utf8'))
  const balance = () => db.prepare('SELECT current_stock FROM inventory_board_balances WHERE id=1').get().current_stock
  const issue = (current, quantity) => db.prepare(`INSERT INTO inventory_board_issues(issue_date,zoho_customer_id,customer_name,
    board_receipt_id,original_available_stock,issue_quantity,remaining_stock,zoho_invoice_id,invoice_number,issued_by_user_id,issued_by_name,updated_by_user_id)
    VALUES('2026-01-01','c','Customer',1,?,?,?,'i','INV',1,'Tester',1)`).run(current,quantity,current-quantity).lastInsertRowid
  const adjustment = (current, quantity, type) => db.prepare(`INSERT INTO inventory_board_adjustments(adjustment_date,board_receipt_id,
    current_stock_snapshot,adjustment_type,adjustment_qty,revised_stock_snapshot,reason,remarks,status,created_by_user_id,created_by_name,created_by_email,updated_by_user_id)
    VALUES('2026-01-01',1,?,?,?,?,?,'remark','PENDING_APPROVAL',1,'Tester','test@example.com',1)`)
    .run(current,type,quantity,type==='INCREASE'?current+quantity:current-quantity,'Shortage').lastInsertRowid
  const complete = id => db.prepare("UPDATE inventory_board_issues SET status='COMPLETED' WHERE id=?").run(id)
  const approve = id => db.prepare("UPDATE inventory_board_adjustments SET status='APPROVED' WHERE id=?").run(id)

  const first = adjustment(10,3,'INCREASE')
  const staleIssue = issue(10,2)
  assert.equal(balance(),10)
  approve(first)
  assert.equal(balance(),13)
  assert.throws(() => complete(staleIssue), /board_stock_changed/)
  const freshIssue = issue(13,4)
  const staleAdjustment = adjustment(13,1,'DECREASE')
  complete(freshIssue)
  assert.equal(balance(),9)
  assert.throws(() => approve(staleAdjustment), /board_stock_changed/)
  db.prepare("UPDATE inventory_board_adjustments SET status='REJECTED', rejection_reason='Not needed' WHERE id=?").run(staleAdjustment)
  assert.equal(balance(),9)
  const decrease = adjustment(9,2,'DECREASE')
  approve(decrease)
  assert.equal(balance(),7)
  assert.throws(() => db.prepare("UPDATE inventory_board_adjustments SET remarks='changed' WHERE id=?").run(decrease), /board_adjustment_approved/)
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM inventory_board_adjustment_history').get().count,6)
  assert.equal(db.prepare('SELECT reel_weight_kg FROM material_inventory_records').get().reel_weight_kg,100)
  db.close()
})

test('Board adjustment API creates, filters, previews and approves without changing Paper', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    for (const file of readdirSync('migrations').filter(name => /^\d{4}_.+\.sql$/.test(name)).sort()) db.exec(readFileSync(`migrations/${file}`, 'utf8'))
    db.exec(`INSERT OR IGNORE INTO roles(id,name) VALUES(1,'Test Role');
      INSERT INTO users(id,email,full_name,password_hash,password_salt,role_id) VALUES(1,'test@example.com','Tester','hash','salt',1);
      INSERT INTO inventory_board_receipts(vendor_id,vendor_name,purchase_order_id,purchase_order_number,purchase_order_line_item_id,item_name,po_quantity,ply,length_mm,width_mm,quantity)
      VALUES('v','Vendor','p','PO','l','Board',10,5,1200,800,10);`)
    const compiled = await build({entryPoints:['functions/api/stock-adjustments.ts'],bundle:true,write:false,platform:'node',format:'esm',
      plugins:[{name:'auth',setup(b){b.onLoad({filter:/authenticatedUser\.ts$/},()=>({contents:`export async function getAuthenticatedUser(){return {id:1,email:'test@example.com',fullName:'Tester',roleId:1,roleName:'SUPERADMIN'}}`}))}}]})
    const api=await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)
    const env={DB:{prepare(sql){const make=(args=[])=>({bind:(...next)=>make(next),first:async()=>db.prepare(sql).get(...args)??null,
      all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:{last_row_id:Number(db.prepare(sql).run(...args).lastInsertRowid)}})});return make()}}}
    const post=async body=>api.onRequestPost({env,request:new Request('https://example.test/api/stock-adjustments',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})})
    const submitted=await post({action:'submit',adjustment_date:'2026-12-01',material_type:'Boards',inventory_stock_id:-1,adjustment_type:'DECREASE',adjustment_qty:3,reason:'Shortage',remarks:'Count'})
    assert.equal(submitted.status,201)
    const {id}=await submitted.json()
    assert.equal(id,-1)
    const list=await api.onRequestGet({env,request:new Request('https://example.test/api/stock-adjustments?material_type=Boards')})
    const {adjustments}=await list.json()
    assert.equal(adjustments.length,1)
    assert.equal(adjustments[0].adjustment_number,'BSA-000001')
    assert.equal(adjustments[0].inventory_stock_id,-1)
    const preview=await (await post({action:'preview_approval',id})).json()
    assert.deepEqual(preview,{currentStock:10,adjustmentQty:3,revisedStock:7,uom:'Boards'})
    assert.equal((await post({action:'approve',id,expected_current_stock:9})).status,409)
    assert.equal((await post({action:'approve',id,expected_current_stock:10})).status,200)
    assert.equal(db.prepare('SELECT current_stock FROM inventory_board_balances WHERE id=1').get().current_stock,7)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory_stock_ledger').get().n,0)
  } finally { db.close() }
})
