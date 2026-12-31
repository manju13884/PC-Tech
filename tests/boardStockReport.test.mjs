import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { build } from 'esbuild'

test('material stock reports board receipts with filters, units and transactions', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    for (const file of readdirSync('migrations').filter(f => /^\d{4}_.+\.sql$/.test(f)).sort()) db.exec(readFileSync(`migrations/${file}`, 'utf8'))
    db.prepare(`INSERT INTO inventory_board_receipts (vendor_id,vendor_name,purchase_order_id,purchase_order_number,purchase_order_line_item_id,item_name,po_quantity,ply,length_mm,width_mm,quantity,created_at) VALUES ('v','Vendor','po','PO-1','line','Board',100,5,1200,800,25,'2026-01-01')`).run()
    const compiled = await build({ entryPoints: ['functions/api/stock-report.ts'], bundle: true, write: false, platform: 'node', format: 'esm', plugins: [{ name: 'auth', setup(b) { b.onLoad({filter: /authenticatedUser\.ts$/}, () => ({contents: `export async function getAuthenticatedUser() { return { id: 1, roleId: 1, roleName: 'SUPERADMIN' } }`})) } }] })
    const api = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)
    const env = { DB: { prepare(sql) { return { bind(...args) { return { first: async () => db.prepare(sql).get(...args) ?? null, all: async () => ({results: db.prepare(sql).all(...args)}) } } } } } }
    const get = async query => (await api.onRequestGet({env, request: new Request(`https://example.test/api/stock-report?as_on_date=2026-12-14&${query}`)})).json()
    const all = await get('')
    assert.equal(all.rows.length, 1)
    assert.equal(all.rows[0].material_no, 'PCB-0001')
    assert.equal(all.rows[0].closing_stock, 25)
    assert.equal(all.totals[0].uom, 'Boards')
    assert.equal((await get('material_type=Paper')).rows.length, 0)
    assert.equal((await get('material_type=Boards')).rows.length, 1)
    assert.equal((await get('material_type=Boards&ply=5&board_length_mm=1200&board_width_mm=800')).rows.length, 1)
    assert.equal((await get('material_type=Boards&ply=3')).rows.length, 0)
    assert.equal((await get('material_type=Boards&board_length_mm=999')).rows.length, 0)
    assert.equal((await get('material_type=Boards&board_width_mm=999')).rows.length, 0)
    assert.equal((await get('transactions=1&inventory_stock_id=-1')).transactions[0].balance, 25)
  } finally { db.close() }
})
