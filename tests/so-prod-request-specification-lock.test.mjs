import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync } from 'node:fs'
import { build } from 'esbuild'

test('submitted request locks its mappings while other lines remain editable', async () => {
  const bundled = await build({ entryPoints: ['functions/api/so-specification-mappings.ts'], bundle: true, write: false, platform: 'node', format: 'esm', plugins: [{ name: 'fixture', setup(builder) {
    builder.onLoad({ filter: /authenticatedUser\.ts$/ }, () => ({ contents: `export async function getAuthenticatedUser() { return { id:1, roleId:1, roleName:'SUPERADMIN' } }` }))
    builder.onLoad({ filter: /salesOrderCache\.ts$/ }, () => ({ contents: `export async function cachedSalesOrder(env,id,load) { return load() }; export async function cachedCustomerSalesOrders(env,id,load) { return load() }` }))
    builder.onLoad({ filter: /salesOrders\.ts$/ }, () => ({ contents: `export async function getZohoSalesOrdersByCustomer() { return [{ salesorder_id:'so1' }] }; export async function getZohoSalesOrderById() { return {salesorder_id:'so1',salesorder_number:'SO-1',status:'open',line_items:[{line_item_id:'line1',item_id:'item1',name:'A'},{line_item_id:'line2',item_id:'item2',name:'B'}]} }` }))
  } }] })
  const api = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`)
  const sqlite = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter(name => /^\d+.*\.sql$/.test(name)).sort()) sqlite.exec(readFileSync(`migrations/${file}`, 'utf8'))
  sqlite.exec(`INSERT INTO users(id,email,full_name,password_hash,password_salt,role_id) VALUES(1,'test@example.com','Test','hash','salt',(SELECT id FROM roles WHERE name='SUPERADMIN'));
    INSERT INTO product_specification_records(id,specification_name,customer_id,customer_name,item_id,item_name,specification_type,created_by_user_id,updated_by_user_id) VALUES
      (1,'A','c1','Customer','item1','A','Box',1,1),(2,'B','c1','Customer','item2','B','Box',1,1),(3,'C','c1','Customer','item2','C','Box',1,1);
    INSERT INTO so_specification_mappings(sales_order_id,sales_order_number,customer_id,customer_name,sales_order_line_item_id,item_id,item_name,product_specification_id,created_by_user_id,updated_by_user_id) VALUES
      ('so1','SO-1','c1','Customer','line1','item1','A',1,1,1),('so1','SO-1','c1','Customer','line2','item2','B',2,1,1);
    INSERT INTO so_prod_requests(sales_order_id,sales_order_line_item_id,quantity,ordered_quantity,invoiced_quantity,created_by_user_id) VALUES ('so1','line1',10,100,0,1);`)
  const db = { prepare(sql) { return { values: [], bind(...values) { this.values=values; return this }, async first() { return sqlite.prepare(sql).get(...this.values) ?? null }, async all() { return { results: sqlite.prepare(sql).all(...this.values) } }, run() { return { meta:{changes:Number(sqlite.prepare(sql).run(...this.values).changes)} } } } }, async batch(statements) { sqlite.exec('BEGIN'); try { const results=statements.map(statement => statement.run()); sqlite.exec('COMMIT'); return results } catch (error) { sqlite.exec('ROLLBACK'); throw error } } }
  const ctx = (url, body) => ({ env:{DB:db}, request:new Request(`https://example.com${url}`,body ? {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)} : {}) })
  const save = (first, second) => api.onRequestPost(ctx('/api/so-specification-mappings', {customerId:'c1',salesOrderId:'so1',mappings:[{lineItemId:'line1',specificationId:first},{lineItemId:'line2',specificationId:second}]}))
  try {
    assert.deepEqual((await (await api.onRequestGet(ctx('/api/so-specification-mappings?sales_order_id=so1'))).json()).lockedLineIds,['line1'])
    assert.throws(() => sqlite.exec("UPDATE product_specification_records SET item_name='changed' WHERE id=2"), /submitted_request_specification_locked/)
    assert.throws(() => sqlite.exec("UPDATE so_specification_mappings SET product_specification_id=3 WHERE sales_order_line_item_id='line1'"), /submitted_request_specification_locked/)
    assert.throws(() => sqlite.exec("INSERT INTO so_line_child_specifications(sales_order_id,sales_order_line_item_id,product_specification_id,display_order,is_active,created_by_user_id,updated_by_user_id,quantity) VALUES('so1','line1',3,1,1,1,1,10)"), /submitted_request_specification_locked/)
    sqlite.exec("UPDATE product_specification_records SET item_name='Unmapped editable' WHERE id=3")
    assert.equal((await save(3,3)).status,409)
    const result=await save(1,3)
    assert.equal(result.status,200,await result.text())
    assert.equal(sqlite.prepare("SELECT product_specification_id FROM so_specification_mappings WHERE sales_order_line_item_id='line2'").get().product_specification_id,3)
    assert.throws(() => sqlite.exec("UPDATE product_specification_records SET item_name='changed' WHERE id=3"), /submitted_request_specification_locked/)
  } finally { sqlite.close() }
})
