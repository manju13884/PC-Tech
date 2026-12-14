import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

test('board receipts retain PO details and enforce valid ply and dimensions', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY)')
    db.exec(readFileSync('migrations/0071_create_inventory_board_receipts.sql', 'utf8'))
    const insert = db.prepare(`INSERT INTO inventory_board_receipts (vendor_id,vendor_name,purchase_order_id,purchase_order_number,purchase_order_line_item_id,item_name,po_quantity,ply,length_mm,width_mm,quantity) VALUES ('v','Vendor','po','PO-1','line','Board',100,?,?,?,?)`)
    insert.run(5, 1200, 800, 25)
    assert.deepEqual({ ...db.prepare('SELECT ply, length_mm, width_mm, quantity, quantity_unit FROM inventory_board_receipts').get() }, { ply: 5, length_mm: 1200, width_mm: 800, quantity: 25, quantity_unit: 'boards' })
    assert.throws(() => insert.run(4, 1200, 800, 25))
    assert.throws(() => insert.run(3, 0, 800, 25))
  } finally { db.close() }
})
