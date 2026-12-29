import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import test from 'node:test'
import { build } from 'esbuild'

async function fixture(roll = false) {
  const compiled = await build({
    stdin: { contents: `export * as plans from './functions/api/production-plans'; export * as prepare from './functions/api/production-planning/prepare'; export * as customers from './functions/api/production-planning/customers';`, resolveDir: process.cwd() },
    bundle: true, write: false, platform: 'node', format: 'esm',
    plugins: [{ name: 'test-services', setup(builder) {
      builder.onLoad({ filter: /authenticatedUser\.ts$/ }, () => ({ contents: `export async function getAuthenticatedUser() { return { id: 1, roleId: 1, roleName: 'SUPERADMIN', fullName: 'Test', email: 'test@example.com' } }` }))
      builder.onLoad({ filter: /salesOrderCache\.ts$/ }, () => ({ contents: `export async function cachedSalesOrder(env, id, load) { return load() }; export async function cachedProductionPlanningOrders(env, load) { return load() }; export async function cachedProductionPlanningCustomerIds(env, load) { return load() }` }))
      builder.onLoad({ filter: /productionPlanningItems\.ts$/ }, () => ({ contents: `export async function readProductionPlanningItems() { return new Set(['item1']) }` }))
      builder.onLoad({ filter: /salesOrders\.ts$/ }, () => ({ contents: `export async function getZohoSalesOrderById() { return { salesorder_id: 'so1', salesorder_number: 'SO-1', customer_id: 'c1', customer_name: 'Customer', status: 'open', line_items: [{ line_item_id: 'line1', item_id: 'item1', name: 'Box', description: 'Box', quantity: 1000, quantity_invoiced: 0, unit: 'pcs' }] } }; export async function getProductionPlanningOrders() { return [{ salesorder_id: 'so1' }, { salesorder_id: 'unrequested' }] }; export async function getProductionPlanningCustomerIds() { return [] }` }))
    } }],
  })
  const api = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].text).toString('base64')}`)
  const sqlite = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').filter((file) => /^\d+.*\.sql$/.test(file)).sort()) sqlite.exec(readFileSync(`migrations/${file}`, 'utf8'))
  sqlite.exec(`
    INSERT INTO users (id,email,full_name,password_hash,password_salt,role_id)
      VALUES (1,'test@example.com','Test','test','test',(SELECT id FROM roles WHERE name='SUPERADMIN'));
    INSERT INTO product_specification_records (id,specification_name,customer_id,customer_name,item_id,item_name,
      specification_type,length_mm,width_mm,height_mm,ply,attributes_json,created_by_user_id,updated_by_user_id)
      VALUES (1,'Box','c1','Customer','item1','${roll ? '2PLY corrugated ROLL' : 'Box'}','Box',355,385,160,5,'{"paper_layers":[{"flute":"B"}]}',1,1);
    INSERT INTO so_specification_mappings (sales_order_id,sales_order_number,customer_id,customer_name,
      sales_order_line_item_id,item_id,item_name,product_specification_id,created_by_user_id,updated_by_user_id)
      VALUES ('so1','SO-1','c1','Customer','line1','item1','Box',1,1,1);
    INSERT INTO so_prod_requests (sales_order_id,sales_order_line_item_id,quantity,ordered_quantity,invoiced_quantity,created_by_user_id)
      VALUES ('so1','line1',1000,1000,0,1);
  `)
  const db = {
    prepare(sql: string) {
      return {
        values: [] as SQLInputValue[],
        bind(...values: SQLInputValue[]) { this.values = values; return this },
        async first() { return sqlite.prepare(sql).get(...this.values) ?? null },
        async all() { return { results: sqlite.prepare(sql).all(...this.values) } },
        run() { return { meta: { changes: Number(sqlite.prepare(sql).run(...this.values).changes) } } },
      }
    },
    async batch(statements: Array<{ run(): unknown }>) {
      sqlite.exec('BEGIN')
      try { const results = statements.map((statement) => statement.run()); sqlite.exec('COMMIT'); return results }
      catch (error) { sqlite.exec('ROLLBACK'); throw error }
    },
  }
  const context = (path: string, method = 'GET', body?: unknown) => ({ env: { DB: db }, request: new Request(`https://example.com${path}`, { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }) })
  const input = { salesOrderId: 'so1', lineItemId: 'line1', productionQuantity: 1000, topSheetQuantity: 1000, twoPlyQuantity: 2000, fluteRun: 'B', ups: 2, deckleSize: '110.00', cutLengthCm: 154.2, productionDate: '2099-01-01', deliveryDate: '2099-01-02' }
  const plan = (values = input) => api.plans.onRequestPost(context('/api/production-plans', 'POST', { action: 'generate', lines: [values] }))
  const read = () => api.plans.onRequestGet(context('/api/production-plans?view=lines'))
  const unplan = (id: number, remove = false) => api.plans.onRequestDelete(context(`/api/production-plans?line_id=${id}&remove_job_cards=${remove}`, 'DELETE'))
  const prepare = () => api.prepare.onRequestPost(context('/api/production-planning/prepare', 'POST', { salesOrderIds: ['so1'] }))
  const requestOrders = () => api.customers.onRequestGet(context('/api/production-planning/customers?orders=true&requested=true'))
  return { sqlite, input, plan, read, unplan, prepare, requestOrders }
}

test('planning offers and accepts only outstanding submitted quantities', async () => {
  const f = await fixture()
  try {
    f.sqlite.exec('DELETE FROM so_prod_requests')
    assert.deepEqual(await (await f.requestOrders()).json(), [])
    assert.deepEqual((await (await f.prepare()).json()).lines, [])
    assert.equal((await f.plan({ ...f.input, productionQuantity: 1 })).status, 409)
    f.sqlite.exec("INSERT INTO so_prod_requests (sales_order_id,sales_order_line_item_id,quantity,ordered_quantity,invoiced_quantity,created_by_user_id) VALUES ('so1','line1',300,1000,0,1)")
    assert.deepEqual(await (await f.requestOrders()).json(), [{ salesorder_id: 'so1' }])
    assert.equal((await (await f.prepare()).json()).lines[0].balanceQuantity, 300)
    assert.equal((await f.plan({ ...f.input, productionQuantity: 301 })).status, 409)
    assert.equal((await f.plan({ ...f.input, productionQuantity: 100 })).status, 201)
    assert.equal((await (await f.prepare()).json()).lines[0].balanceQuantity, 200)
    const before = (await (await f.read()).json()).lines[0]
    assert.equal(before.production_quantity, 100)
    assert.equal((await f.unplan(before.id)).status, 200)
    assert.equal((await (await f.prepare()).json()).lines[0].balanceQuantity, 300)
  } finally { f.sqlite.close() }
})

test('unrequested missing-specification items do not appear in planning', async () => {
  const f = await fixture()
  try {
    f.sqlite.exec('DELETE FROM so_prod_requests; DELETE FROM so_specification_mappings')
    assert.deepEqual((await (await f.prepare()).json()).lines, [])
  } finally { f.sqlite.close() }
})

test('request migration preserves existing plans and allows their quantity to be replanned', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(`CREATE TABLE users(id INTEGER PRIMARY KEY);
      CREATE TABLE production_plans(id INTEGER PRIMARY KEY, status TEXT, deleted_at TEXT);
      CREATE TABLE production_plan_lines(id INTEGER PRIMARY KEY, production_plan_id INTEGER,
        zoho_sales_order_id TEXT, zoho_sales_order_line_item_id TEXT, ordered_quantity REAL, production_quantity REAL);
      INSERT INTO production_plans VALUES (1, 'PLANNED', NULL);
      INSERT INTO production_plan_lines VALUES (1, 1, 'so1', 'line1', 100, 40);`)
    db.exec(readFileSync('migrations/0074_create_so_prod_requests.sql', 'utf8'))
    db.exec(readFileSync('migrations/0075_correct_so_prod_request_balance.sql', 'utf8'))
    assert.deepEqual({ ...db.prepare('SELECT * FROM production_plan_lines WHERE id=1').get() }, {
      id: 1, production_plan_id: 1, zoho_sales_order_id: 'so1', zoho_sales_order_line_item_id: 'line1', ordered_quantity: 100, production_quantity: 40,
    })
    assert.equal(db.prepare('SELECT quantity FROM so_prod_requests').get()!.quantity, 40)
    assert.throws(() => db.exec("INSERT INTO production_plan_lines VALUES (2, 1, 'so1', 'line1', 100, 1)"), /production_quantity_exceeds_request/)
    db.exec("UPDATE production_plans SET deleted_at='2026-01-01' WHERE id=1; INSERT INTO production_plans VALUES (2, 'PLANNED', NULL); INSERT INTO production_plan_lines VALUES (2, 2, 'so1', 'line1', 100, 40)")
    assert.equal(db.prepare('SELECT production_quantity FROM production_plan_lines WHERE id=2').get()!.production_quantity, 40)
  } finally { db.close() }
})

test('2 ply rolls may be planned without cut length, while boxes require it', async () => {
  const f = await fixture()
  try {
    const missing = { ...f.input, cutLengthCm: null } as unknown as typeof f.input
    assert.equal((await f.plan(missing)).status, 400)
  } finally { f.sqlite.close() }
  const roll = await fixture(true)
  try {
    const missing = { ...roll.input, cutLengthCm: null } as unknown as typeof roll.input
    assert.equal((await roll.plan(missing)).status, 201)
    assert.equal(roll.sqlite.prepare('SELECT cut_length_cm FROM production_plan_lines').get()!.cut_length_cm, null)
  } finally { roll.sqlite.close() }
})

test('new order lines use the latest plan for the same mapped product', async () => {
  const f = await fixture()
  try {
    assert.equal((await f.plan({ ...f.input, productionQuantity: 100 })).status, 201)
    assert.equal((await f.plan({ ...f.input, productionQuantity: 100, deckleSize: '125.5', cutLengthCm: 170.25 })).status, 201)
    f.sqlite.exec("UPDATE production_plan_lines SET zoho_sales_order_line_item_id='older-order-line'")
    const row = (await (await f.prepare()).json()).lines[0]
    assert.equal(row.previousDeckleSize, '125.5')
    assert.equal(row.previousCutLengthCm, 170.25)
    f.sqlite.exec('UPDATE production_plans SET deleted_at=CURRENT_TIMESTAMP')
    const fallback = (await (await f.prepare()).json()).lines[0]
    assert.equal(fallback.previousDeckleSize, undefined)
    assert.equal(fallback.previousCutLengthCm, undefined)
  } finally { f.sqlite.close() }
})

test('Planning -> Planned -> Unplan -> Replan carries all four values despite specification changes', async () => {
  const f = await fixture()
  try {
    const created = await f.plan()
    assert.equal(created.status, 201, await created.text())
    assert.throws(() => f.sqlite.exec(`UPDATE product_specification_records SET width_mm=900, attributes_json='{"paper_layers":[{"flute":"A"}]}' WHERE id=1`), /submitted_request_specification_locked/)
    const first = (await (await f.read()).json()).lines[0]
    assert.deepEqual([first.flute_run, first.ups, first.deckle_size, first.cut_length_cm], ['B', 2, '1100', 154.2])
    const removed = await f.unplan(first.id)
    assert.equal(removed.status, 200, await removed.text())
    assert.equal((await (await f.read()).json()).lines.length, 0)
    const prepared = await f.prepare()
    assert.equal(prepared.status, 200)
    const restored = (await prepared.json()).lines[0]
    assert.deepEqual([restored.fluteRun, restored.ups, restored.deckleSize, restored.cutLengthCm], ['B', 2, '110', 154.2])
    assert.equal(restored.restoredMachineSettings, true)
    const changed = { ...f.input, ups: 3, deckleSize: '160.25', cutLengthCm: 155.4, fluteRun: restored.fluteRun }
    const replanned = await f.plan(changed)
    assert.equal(replanned.status, 201, await replanned.text())
    const second = (await (await f.read()).json()).lines[0]
    assert.deepEqual([second.flute_run, second.ups, second.deckle_size, second.cut_length_cm], ['B', 3, '1602.5', 155.4])
    assert.equal(second.production_quantity, 1000)
    assert.equal((await f.unplan(second.id)).status, 200)
    const restoredAgain = (await (await f.prepare()).json()).lines[0]
    assert.deepEqual([restoredAgain.fluteRun, restoredAgain.ups, restoredAgain.deckleSize, restoredAgain.cutLengthCm], ['B', 3, '160.25', 155.4])
  } finally { f.sqlite.close() }
})

test('Unplan keeps existing Job Card protection and only retains configuration when removal succeeds', async () => {
  const f = await fixture()
  try {
    assert.equal((await f.plan()).status, 201)
    const line = (await (await f.read()).json()).lines[0]
    f.sqlite.prepare(`INSERT INTO job_cards (job_number,production_plan_line_id,status,created_by_user_id,created_by_name) VALUES ('JC-TEST',?,'CREATED',1,'Test')`).run(line.id)
    assert.equal((await f.unplan(line.id)).status, 409)
    assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM production_planning_machine_settings').get()!.n, 0)
    f.sqlite.exec("UPDATE job_cards SET status='IN_PROGRESS'")
    assert.equal((await f.unplan(line.id, true)).status, 409)
    f.sqlite.exec("UPDATE job_cards SET status='CREATED'")
    const removed = await f.unplan(line.id, true)
    assert.equal(removed.status, 200, await removed.text())
    const restored = (await (await f.prepare()).json()).lines[0]
    assert.equal(restored.ups, 2)
    assert.equal(restored.deckleSize, '110')
  } finally { f.sqlite.close() }
})

test('legacy flute fallback and dimensions survive unplan without changing the specification', async () => {
  const f = await fixture()
  try {
    assert.equal((await f.plan()).status, 201)
    f.sqlite.exec('UPDATE production_plan_lines SET ups=1, flute_run=NULL')
    const line = (await (await f.read()).json()).lines[0]
    assert.equal((await f.unplan(line.id)).status, 200)
    const restored = (await (await f.prepare()).json()).lines[0]
    assert.deepEqual([restored.fluteRun, restored.ups, restored.deckleSize, restored.cutLengthCm], ['B', 1, '110', 154.2])
  } finally { f.sqlite.close() }
})
