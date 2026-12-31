import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readFileSync, readdirSync } from 'node:fs'
import { build } from 'esbuild'

test('Plant Board consumption is atomic, guarded and shared with Board issues and adjustments', () => {
  const db=new DatabaseSync(':memory:')
  try {
    db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY,full_name TEXT); INSERT INTO users VALUES(1,'Tester');
      CREATE TABLE inventory_board_receipts(id INTEGER PRIMARY KEY,quantity INTEGER,status TEXT); INSERT INTO inventory_board_receipts VALUES(1,10,'Available');
      CREATE TABLE production_plan_lines(id INTEGER PRIMARY KEY,production_quantity REAL); INSERT INTO production_plan_lines VALUES(1,4),(2,4);
      CREATE TABLE job_cards(id INTEGER PRIMARY KEY,production_plan_line_id INTEGER,status TEXT); INSERT INTO job_cards VALUES(1,1,'IN_PROGRESS'),(2,2,'IN_PROGRESS');`)
    for(const name of ['0077_create_board_material_issues.sql','0078_create_board_stock_adjustments.sql','0079_create_job_board_consumption.sql']) db.exec(readFileSync(`migrations/${name}`,'utf8'))
    db.exec("INSERT INTO job_card_board_selections(job_card_id,board_receipt_id,process_name,selected_by_user_id) VALUES(1,1,'Rotary / Creasing',1),(2,1,'Rotary / Creasing',1)")
    const consume=db.prepare('INSERT INTO job_card_board_consumptions(job_card_id,board_receipt_id,quantity,previous_stock,remaining_stock,created_by_user_id) VALUES(?,?,?,?,?,1)')
    const balance=()=>db.prepare('SELECT current_stock FROM inventory_board_balances WHERE id=1').get().current_stock
    assert.equal(balance(),10)
    consume.run(1,1,4,10,6)
    assert.equal(balance(),6)
    assert.throws(()=>consume.run(2,1,4,10,6),/board_stock_changed/)
    assert.throws(()=>consume.run(1,1,4,6,2),/UNIQUE/)
    assert.throws(()=>consume.run(2,1,3,6,3),/board_stock_changed/)
    consume.run(2,1,4,6,2)
    assert.equal(balance(),2)
    assert.throws(()=>db.exec("UPDATE job_cards SET status='COMPLETED' WHERE id=1; INSERT INTO job_card_board_consumptions(job_card_id,board_receipt_id,quantity,previous_stock,remaining_stock,created_by_user_id) VALUES(1,1,4,2,0,1)"))
  } finally {db.close()}
})

test('Plant Board selection and job completion use the Job Card Board Qty once', async () => {
  const db=new DatabaseSync(':memory:')
  try {
    for(const file of readdirSync('migrations').filter(name=>/^\d{4}_.+\.sql$/.test(name)).sort())db.exec(readFileSync(`migrations/${file}`,'utf8'))
    db.exec(`INSERT OR IGNORE INTO roles(id,name) VALUES(1,'Test Role');
      INSERT INTO users(id,email,full_name,password_hash,password_salt,role_id) VALUES(1,'test@example.com','Tester','hash','salt',1);
      INSERT INTO product_specification_records(id,specification_name,customer_id,customer_name,item_id,item_name,attributes_json,created_by_user_id,updated_by_user_id)
        VALUES(1,'Spec','c','Customer','item','Board','{"board_type":"Plant Board","production_stages":["Paper Cutting","Corrugation","Pasting","Rotary / Creasing"]}',1,1);
      INSERT INTO production_plans(id,plan_number,plan_date,created_by_user_id,created_by_name,created_by_email,updated_by_user_id,updated_by_name,updated_by_email)
        VALUES(1,'PLAN-1','2026-01-01',1,'Tester','test@example.com',1,'Tester','test@example.com');
      INSERT INTO production_plan_lines(id,production_plan_id,zoho_customer_id,customer_name,zoho_sales_order_id,sales_order_number,zoho_sales_order_line_item_id,zoho_item_id,item_name,ordered_quantity,balance_quantity,production_quantity,customer_product_specification_id,approved_specification_revision_id)
        VALUES(1,1,'c','Customer','so','SO-1','line','item','Board',10,10,4,1,1);
      INSERT INTO job_cards(id,job_number,production_plan_line_id,status,created_by_user_id,created_by_name,quality_name,manufactured_quantity)
        VALUES(1,'JC-1',1,'IN_PROGRESS',1,'Tester','Tester',3);
      INSERT INTO job_card_process_entries(job_card_id,process_name,process_status,updated_by_user_id) VALUES(1,'Rotary / Creasing','COMPLETED',1);
      INSERT INTO inventory_board_receipts(id,vendor_id,vendor_name,purchase_order_id,purchase_order_number,purchase_order_line_item_id,item_name,po_quantity,ply,length_mm,width_mm,quantity)
        VALUES(1,'v','Vendor','p','PO','line','Board',10,5,1200,800,10);`)
    const compiled=await build({entryPoints:['functions/api/job-tracking.ts'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'auth',setup(b){b.onLoad({filter:/authenticatedUser\.ts$/},()=>({contents:`export async function getAuthenticatedUser(){return {id:1,email:'test@example.com',fullName:'Tester',roleId:1,roleName:'SUPERADMIN'}}`}))}}]})
    const api=await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)
    const wrap=(sql,args=[])=>({bind:(...next)=>wrap(sql,next),first:async()=>db.prepare(sql).get(...args)??null,all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>{const result=db.prepare(sql).run(...args);return {success:true,meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}}}})
    const env={DB:{prepare:sql=>wrap(sql),batch:async statements=>{db.exec('BEGIN');try{const results=[];for(const statement of statements)results.push(await statement.run());db.exec('COMMIT');return results}catch(error){db.exec('ROLLBACK');throw error}}}}
    const patch=async body=>api.onRequestPatch({env,request:new Request('https://example.test/api/job-tracking',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify(body)})})
    const missing=await patch({jobCardId:1,status:'COMPLETED'});assert.equal(missing.status,409)
    const selected=await patch({action:'selectBoard',jobCardId:1,processName:'Rotary / Creasing',boardId:1});assert.equal(selected.status,200)
    assert.equal(db.prepare('SELECT current_stock FROM inventory_board_balances WHERE id=1').get().current_stock,10)
    db.exec("CREATE TRIGGER fail_test_completion BEFORE UPDATE OF status ON job_cards WHEN NEW.status='COMPLETED' BEGIN SELECT RAISE(ABORT,'simulated failure'); END")
    const originalError=console.error; console.error=()=>{}
    try { assert.equal((await patch({jobCardId:1,status:'COMPLETED'})).status,409) } finally { console.error=originalError }
    assert.equal(db.prepare('SELECT current_stock FROM inventory_board_balances WHERE id=1').get().current_stock,10)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM job_card_board_consumptions').get().n,0)
    db.exec('DROP TRIGGER fail_test_completion')
    const completed=await patch({jobCardId:1,status:'COMPLETED'});assert.equal(completed.status,200)
    assert.equal(db.prepare('SELECT current_stock FROM inventory_board_balances WHERE id=1').get().current_stock,6)
    assert.equal(db.prepare('SELECT quantity FROM job_card_board_consumptions WHERE job_card_id=1').get().quantity,4)
    assert.equal((await patch({jobCardId:1,status:'COMPLETED'})).status,200)
    assert.equal(db.prepare('SELECT current_stock FROM inventory_board_balances WHERE id=1').get().current_stock,6)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory_stock_ledger').get().n,0)
    const reportBundle=await build({entryPoints:['functions/api/stock-report.ts'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'auth',setup(b){b.onLoad({filter:/authenticatedUser\.ts$/},()=>({contents:`export async function getAuthenticatedUser(){return {id:1,email:'test@example.com',fullName:'Tester',roleId:1,roleName:'SUPERADMIN'}}`}))}}]})
    const reportApi=await import(`data:text/javascript;base64,${Buffer.from(reportBundle.outputFiles[0].text).toString('base64')}`)
    const report=await (await reportApi.onRequestGet({env,request:new Request('https://example.test/api/stock-report?as_on_date=2099-01-01&material_type=Boards')})).json()
    assert.equal(report.rows[0].closing_stock,6)
    assert.equal(report.rows[0].issued_qty,4)
    const transactions=await (await reportApi.onRequestGet({env,request:new Request('https://example.test/api/stock-report?as_on_date=2099-01-01&transactions=1&inventory_stock_id=-1')})).json()
    assert.equal(transactions.transactions.at(-1).balance,6)
    assert.equal(transactions.transactions.at(-1).out_qty,4)
    const ledgerBundle=await build({entryPoints:['functions/api/stock-ledger.ts'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'auth',setup(b){b.onLoad({filter:/authenticatedUser\.ts$/},()=>({contents:`export async function getAuthenticatedUser(){return {id:1,email:'test@example.com',fullName:'Tester',roleId:1,roleName:'SUPERADMIN'}}`}))}}]})
    const ledgerApi=await import(`data:text/javascript;base64,${Buffer.from(ledgerBundle.outputFiles[0].text).toString('base64')}`)
    const ledger=await (await ledgerApi.onRequestGet({env,request:new Request('https://example.test/api/stock-ledger?material=PCB-0001')})).json()
    const movement=ledger.transactions.find(entry=>entry.transaction_type==='PRODUCTION_CONSUMPTION')
    assert.equal(movement.out_qty,4)
    assert.equal(movement.balance,6)
    assert.equal(movement.uom,'Boards')
  } finally {db.close()}
})
