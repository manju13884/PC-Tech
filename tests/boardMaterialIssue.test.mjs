import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { build } from 'esbuild'

test('Board issue API saves a draft, completes once and preserves Paper stock', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    for (const file of readdirSync('migrations').filter(name => /^\d{4}_.+\.sql$/.test(name)).sort()) db.exec(readFileSync(`migrations/${file}`, 'utf8'))
    db.exec(`INSERT OR IGNORE INTO roles(id,name) VALUES(1,'Test Role');
      INSERT INTO users(id,email,full_name,password_hash,password_salt,role_id) VALUES(1,'test@example.com','Tester','hash','salt',1);
      INSERT INTO inventory_board_receipts(vendor_id,vendor_name,purchase_order_id,purchase_order_number,purchase_order_line_item_id,item_name,po_quantity,ply,length_mm,width_mm,quantity)
      VALUES('v','Vendor','p','PO','l','Board',10,5,1200,800,10);`)
    const compiled=await build({entryPoints:['functions/api/material-issues.ts'],bundle:true,write:false,platform:'node',format:'esm',plugins:[{name:'fixtures',setup(b){
      b.onLoad({filter:/authenticatedUser\.ts$/},()=>({contents:`export async function getAuthenticatedUser(){return {id:1,email:'test@example.com',fullName:'Tester',roleId:1,roleName:'SUPERADMIN'}}`}))
      b.onLoad({filter:/[\\/]lib[\\/]invoices\.ts$/},()=>({contents:`export async function getZohoInvoiceById(){return {customer_id:'c',invoice_number:'INV',status:'open'}}`}))
      b.onLoad({filter:/[\\/]lib[\\/]customers\.ts$/},()=>({contents:`export async function getZohoCustomers(){return [{customer_id:'c',customer_name:'Customer'}]}`}))
    }}]})
    const api=await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)
    const env={DB:{prepare(sql){const make=(args=[])=>({bind:(...next)=>make(next),first:async()=>db.prepare(sql).get(...args)??null,
      all:async()=>({results:db.prepare(sql).all(...args)}),run:async()=>({meta:{last_row_id:Number(db.prepare(sql).run(...args).lastInsertRowid)}})});return make()}}}
    const post=async body=>api.onRequestPost({env,request:new Request('https://example.test/api/material-issues',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})})
    const created=await post({action:'save_draft',issue_date:'2026-12-01',zoho_customer_id:'c',zoho_invoice_id:'i',invoice_number:'INV',material_type:'Boards',inventory_stock_id:-1,issue_quantity:4})
    assert.equal(created.status,201)
    const {id}=await created.json()
    assert.equal(id,-1)
    assert.equal(db.prepare('SELECT current_stock FROM inventory_board_balances WHERE id=1').get().current_stock,10)
    assert.equal((await post({action:'complete',id})).status,200)
    assert.equal(db.prepare('SELECT current_stock FROM inventory_board_balances WHERE id=1').get().current_stock,6)
    assert.equal((await post({action:'complete',id})).status,200)
    assert.equal(db.prepare('SELECT current_stock FROM inventory_board_balances WHERE id=1').get().current_stock,6)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM inventory_stock_ledger').get().n,0)
  } finally { db.close() }
})
