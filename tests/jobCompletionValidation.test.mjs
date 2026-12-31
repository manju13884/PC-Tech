import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

function loadModule(path, imports = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8') + (path.endsWith('job-tracking.ts') ? '\nexport { completeProcess };' : ''), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  runInNewContext(code, { exports, Response, console, require(name) {
    assert.ok(name in imports, `Unexpected dependency: ${name}`);
    return imports[name];
  } });
  return exports;
}
const validation = loadModule('src/utils/jobCompletionValidation.ts');
const cancellation = loadModule('functions/lib/jobTrackingCancellation.ts');
const { onRequestPatch, completeProcess } = loadModule('functions/api/job-tracking.ts', {
  '../../src/utils/jobCompletionValidation': validation,
  '../lib/jobTrackingCancellation': cancellation,
  '../lib/authenticatedUser': { getAuthenticatedUser: async () => ({ id: 1, roleName: 'SUPERADMIN', fullName: 'Tester', email: 'test@example.com' }) },
});
const stages = ['Paper Cutting', 'Corrugation', 'Pasting', 'Creasing', 'Slotting', 'RS4'];
function job(assigned, statuses) {
  return {
    quality_name: 'Quality inspector', dispatch_name: 'Dispatch operator', manufactured_quantity: 500,
    job_number: 'JC-000010',
    attributes_json: JSON.stringify({ production_stages: assigned }),
    process_entries_json: JSON.stringify(statuses.map((status, index) => ({ process_entry_id: index + 1, process_name: assigned[index], process_status: status }))),
  };
}
async function complete(record, currentStatus = 'IN_PROGRESS', failBatch = false, boardSelection = null) {
  const batches = [];
  const reads = [];
  const db = {
    prepare(sql) {
      const statement = {
        sql, values: [],
        bind(...values) { this.values = values; return this; },
        async first() {
          reads.push(statement);
          if (sql === 'SELECT status FROM job_cards WHERE id = ?') return { status: currentStatus };
          if (sql.includes('SELECT card.job_number, spec.attributes_json')) return record;
          if (sql.includes('SELECT s.board_receipt_id')) return boardSelection;
          if (sql.includes('inventory_reel_reservations') || sql.includes('inventory_stock_id IS NOT NULL')) return null;
          assert.fail(`Unexpected read: ${sql}`);
        },
        async all() { return { results: [] }; },
      };
      return statement;
    },
    async batch(statements) { if (failBatch) throw new Error('Simulated transaction failure'); batches.push(statements); return statements.map(() => ({ meta: { changes: 1 } })); },
  };
  const response = await onRequestPatch({ env: { DB: db }, request: new Request('https://example.com/api/job-tracking', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jobCardId: 10, status: 'COMPLETED' }),
  }) });
  return { response, body: await response.json(), batches, reads };
}

test('Plant Board skips paper processes and deducts Job Card Board Qty only when completed', async () => {
  const record=job(['Paper Cutting','Corrugation','Pasting','Rotary / Creasing'],['NOT_STARTED','NOT_STARTED','NOT_STARTED','COMPLETED']);
  record.attributes_json=JSON.stringify({board_type:'Plant Board',production_stages:['Paper Cutting','Corrugation','Pasting','Rotary / Creasing']});
  record.production_quantity=8;
  assert.equal(validation.jobCompletionError(record),null);
  const missing=await complete(record);
  assert.equal(missing.response.status,409);
  assert.match(missing.body.error,/Select a Board/);
  assert.equal(missing.batches.length,0);
  const insufficient=await complete(record,'IN_PROGRESS',false,{board_receipt_id:1,process_name:'Rotary / Creasing',current_stock:7});
  assert.equal(insufficient.response.status,409);
  assert.equal(insufficient.batches.length,0);
  const result=await complete(record,'IN_PROGRESS',false,{board_receipt_id:1,process_name:'Rotary / Creasing',current_stock:10});
  assert.equal(result.response.status,200);
  assert.match(result.batches[0][0].sql,/INSERT INTO job_card_board_consumptions/);
  assert.deepEqual(result.batches[0][0].values,[10,1,8,10,2,1]);
  assert.match(result.batches[0][1].sql,/UPDATE job_cards SET status='COMPLETED'/);
});

for (const incomplete of ['IN_PROGRESS', 'NOT_STARTED', 'CANCELLED', null, 'SKIPPED']) {
  test(`UI validation and direct API completion reject ${incomplete} without writes`, async () => {
    const record = job(stages, [...Array(5).fill('COMPLETED'), incomplete]);
    assert.match(validation.jobCompletionError(record), /JC-000010 cannot be completed.*RS4/);
    const { response, body, batches, reads } = await complete(record);
    assert.equal(response.status, 409);
    assert.match(body.error, /Complete all Job Process Steps/);
    assert.equal(batches.length, 0);
    const query = reads.find(({ sql }) => sql.includes('SELECT card.job_number'));
    assert.deepEqual(query.values, [10]);
    assert.match(query.sql, /entry.job_card_id=card.id/);
    assert.match(query.sql, /spec.id=line.approved_specification_revision_id/);
  });
}
for (const count of [3, 6]) {
  test(`${count} assigned and completed steps permit the existing completion and plan closure batch`, async () => {
    const record = job(stages.slice(0, count), Array(count).fill('COMPLETED'));
    assert.equal(validation.jobCompletionError(record), null);
    const { response, batches } = await complete(record);
    assert.equal(response.status, 200);
    assert.equal(batches.length, 1);
    assert.equal(batches[0].length, 3);
    assert.match(batches[0][0].sql, /UPDATE job_cards SET status='COMPLETED'/);
    assert.match(batches[0][1].sql, /INSERT INTO production_plan_status_history/);
    assert.match(batches[0][2].sql, /closure_status = 'CLOSED'/);
  });
}
test('no configured processes blocks completion even when orphan entries are completed', async () => {
  const record = job([], []);
  record.process_entries_json = job(stages, Array(6).fill('COMPLETED')).process_entries_json;
  const { response, body, batches } = await complete(record);
  assert.equal(response.status, 409);
  assert.match(body.error, /no Job Process Steps are configured/);
  assert.equal(batches.length, 0);
});
test('assigned step with no persisted entry is Not Started; unassigned steps do not block', async () => {
  const record = job(stages, Array(5).fill('COMPLETED'));
  assert.match(validation.jobCompletionError(record), /RS4 – Not Started/);
  assert.equal((await complete(record)).response.status, 409);
  const configured = job(stages.slice(0, 3), Array(3).fill('COMPLETED'));
  configured.process_entries_json = JSON.stringify([...JSON.parse(configured.process_entries_json), { process_name: 'RS4', process_status: 'NOT_STARTED' }]);
  assert.equal((await complete(configured)).response.status, 200);
});
test('fresh backend statuses reject completion despite a previously eligible UI snapshot', async () => {
  assert.equal(validation.jobCompletionError(job(stages, Array(6).fill('COMPLETED'))), null);
  const result = await complete(job(stages, [...Array(5).fill('COMPLETED'), 'IN_PROGRESS']));
  assert.equal(result.response.status, 409);
  assert.equal(result.batches.length, 0);
});
test('missing or malformed configuration and statuses fail closed', () => {
  for (const attributes_json of [null, '{}', 'null', '{broken']) {
    assert.match(validation.jobCompletionError({ job_number: 'JC-000010', attributes_json }), /no Job Process Steps/);
  }
  const record = job(stages, []);
  record.process_entries_json = '{broken';
  assert.match(validation.jobCompletionError(record), /RS4 – Not Started/);
});

for (const [field, value, label] of [
  ['quality_name', '', 'Quality'], ['quality_name', '   ', 'Quality'],
  ['manufactured_quantity', null, 'Manufactured Qty'],
  ['manufactured_quantity', 0, 'Manufactured Qty'], ['manufactured_quantity', -1, 'Manufactured Qty'],
  ['manufactured_quantity', 'invalid', 'Manufactured Qty'],
]) {
  test(`completion blocks missing or invalid ${field} (${value}) without writes`, async () => {
    const record = { ...job(stages, Array(6).fill('COMPLETED')), [field]: value };
    assert.match(validation.jobCompletionError(record), new RegExp(label));
    const result = await complete(record);
    assert.equal(result.response.status, 409);
    assert.match(result.body.error, new RegExp(label));
    assert.equal(result.batches.length, 0);
  });
}
test('lists only missing requirements together', () => {
  const record = { ...job(stages, []), quality_name: '', dispatch_name: '', manufactured_quantity: 0 };
  const error = validation.jobCompletionError(record);
  assert.doesNotMatch(error, /Dispatch/);
  for (const label of ['Production Processes', 'Quality', 'Manufactured Qty']) assert.ok(error.includes(label));
  record.process_entries_json = job(stages, Array(6).fill('COMPLETED')).process_entries_json;
  assert.ok(!validation.jobCompletionError(record).includes('Production Processes'));
});
test('historical completed jobs are unchanged even with missing new requirements', async () => {
  const result = await complete({}, 'COMPLETED');
  assert.equal(result.response.status, 200);
  assert.equal(result.batches.length, 0);
});
test('completion transaction failure never reports success', async () => {
  await assert.rejects(complete(job(stages, Array(6).fill('COMPLETED')), 'IN_PROGRESS', true), /Simulated transaction failure/);
});

async function finishProcess(processName, entry) {
  const batches = [];
  const db = {
    prepare(sql) {
      return { sql, bind() { return this; }, async first() {
        if (sql.includes('SELECT job_number, status')) return { job_number: 'JC-10', status: 'IN_PROGRESS' };
        if (sql.includes('FROM job_card_process_entries')) return entry;
        assert.fail(`Unexpected read: ${sql}`);
      } };
    },
    async batch(statements) { batches.push(statements); },
  };
  return { result: await completeProcess(db, 10, processName, 1), batches };
}
for (const count of [0, 1]) {
  test(`Corrugation with ${count} reels is rejected before inventory writes`, async () => {
    const { result, batches } = await finishProcess('Corrugation', { inventory_stock_id: count ? 1 : null });
    assert.equal(result.status, 400);
    assert.equal(result.error, 'Corrugation requires 2 reels. Please select both reels before completing this process.');
    assert.equal(batches.length, 0);
  });
}
test('Corrugation rejects duplicate reels before inventory writes', async () => {
  const { result, batches } = await finishProcess('Corrugation', { inventory_stock_id: 1, inventory_stock_id_2: 1 });
  assert.equal(result.status, 409);
  assert.match(result.error, /same Inventory Reel/);
  assert.equal(batches.length, 0);
});
test('completing the final process only completes that process', async () => {
  const { result, batches } = await finishProcess('Bundling / Packing', null);
  assert.equal(result.success, true);
  assert.equal(batches.length, 1);
  const sql = batches[0].map(statement => statement.sql).join('\n');
  assert.match(sql, /process_status='COMPLETED'/);
  assert.doesNotMatch(sql, /UPDATE job_cards SET status/);
});
test('Paper Cutting and Corrugation default In Qty to zero without overriding saved values', () => {
  const source = readFileSync('src/features/job-cards/JobCards.tsx', 'utf8');
  const expression = source.match(/defaultValue=\{(entry\?\.in_quantity[^}]+)\}/)[1];
  const value = new Function('entry', 'stage', `return ${expression}`);
  for (const stage of ['Paper Cutting', 'Corrugation']) {
    assert.equal(value(undefined, stage), 0);
    assert.equal(value({ in_quantity: 12 }, stage), 12);
  }
  assert.equal(value(undefined, 'Pasting'), '');
});

for (const dispatch_name of [undefined, null, '', '   ']) {
  test(`Dispatch (${dispatch_name}) is optional for UI and API job completion`, async () => {
    const record = { ...job(stages, Array(6).fill('COMPLETED')), dispatch_name };
    assert.equal(validation.jobCompletionError(record), null);
    const result = await complete(record);
    assert.equal(result.response.status, 200);
    assert.equal(result.batches.length, 1);
  });
}
