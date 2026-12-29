import { getAuthenticatedUser } from '../lib/authenticatedUser'
import { attachSpecificationLocks } from '../lib/productSpecificationLocks'

interface Env { DB?: D1Database }
interface Context { request: Request; env: Env }

const response = (payload: unknown, status = 200) => Response.json(payload, {
  status,
  headers: { 'Cache-Control': 'no-store' },
})

async function hasPermission(db: D1Database, roleId: number, roleName: string, action: 'view' | 'save') {
  if (roleName === 'SUPERADMIN') return true
  if (action === 'view') {
    const row = await db.prepare(
      `SELECT 1 AS allowed
       FROM role_menu_permissions
       WHERE role_id = ?
         AND menu_key IN ('product-specifications', 'so-specification-mapping')
         AND (can_full = 1 OR can_view = 1)
       LIMIT 1`,
    ).bind(roleId).first<{ allowed: number }>()
    return Boolean(row)
  }
  const row = await db.prepare(
    `SELECT can_full, can_view, can_create, can_edit
     FROM role_menu_permissions WHERE role_id = ? AND menu_key = 'product-specifications'`,
  ).bind(roleId).first<{ can_full: number; can_view: number; can_create: number; can_edit: number }>()
  return Boolean(row && (row.can_full === 1 || (action === 'view' ? row.can_view === 1 : row.can_create === 1 || row.can_edit === 1)))
}

interface SpecificationLock {
  specification_id: number
  sales_orders: string
  production_plans: string
}

async function specificationLock(db: D1Database, specificationId: number): Promise<SpecificationLock | null> {
  return db.prepare(
    `SELECT specification_id,
       GROUP_CONCAT(DISTINCT sales_order_number) AS sales_orders,
       GROUP_CONCAT(DISTINCT production_plan) AS production_plans
     FROM (
       SELECT line.customer_product_specification_id AS specification_id,
         line.sales_order_number,
         plan.plan_number || ' (' || plan.status || ')' AS production_plan
       FROM production_plan_lines line
       INNER JOIN production_plans plan ON plan.id = line.production_plan_id
       WHERE line.customer_product_specification_id = ? OR line.approved_specification_revision_id = ?
       UNION ALL
       SELECT child.product_specification_id AS specification_id,
         line.sales_order_number,
         plan.plan_number || ' (' || plan.status || ')' AS production_plan
       FROM so_line_child_specifications child
       INNER JOIN production_plan_lines line
         ON line.zoho_sales_order_id = child.sales_order_id
        AND line.zoho_sales_order_line_item_id = child.sales_order_line_item_id || ':child:' || child.product_specification_id
       INNER JOIN production_plans plan ON plan.id = line.production_plan_id
       WHERE child.product_specification_id = ?
     ) associations
     GROUP BY specification_id`,
  ).bind(specificationId, specificationId, specificationId).first<SpecificationLock>()
}

export async function onRequestGet(context: Context): Promise<Response> {
  if (!context.env.DB) return response({ error: 'Product specification database is unavailable.' }, 503)
  const user = await getAuthenticatedUser(context.request, context.env.DB)
  if (!user) return response({ error: 'Authentication required.' }, 401)
  if (!await hasPermission(context.env.DB, user.roleId, user.roleName, 'view')) return response({ error: 'View access required.' }, 403)

  const url = new URL(context.request.url)
  const customerId = url.searchParams.get('customer_id')?.trim()
  const itemId = url.searchParams.get('item_id')?.trim()
  if (customerId && !itemId) {
    const specifications = await context.env.DB.prepare(
      `SELECT id, specification_name, polar_canvas_item_code, product_name, customer_id, customer_name, item_id, item_name, item_sku, specification_type,
        length_mm, width_mm, height_mm, ply, gsm, bf, print_required, print_colors, notes, attributes_json, created_at, updated_at
       FROM product_specification_records
       WHERE customer_id = ?
       ORDER BY item_name ASC, polar_canvas_item_code ASC, updated_at DESC`,
    ).bind(customerId).all()
    return response({ specifications: await attachSpecificationLocks(context.env.DB, specifications.results ?? []) })
  }
  if (!customerId || !itemId) {
    const specifications = await context.env.DB.prepare(
      `SELECT id, specification_name, polar_canvas_item_code, product_name, customer_id, customer_name, item_id, item_name, item_sku, specification_type,
        length_mm, width_mm, height_mm, ply, gsm, bf, print_required, print_colors, notes, attributes_json, created_at, updated_at
       FROM product_specification_records
       ORDER BY updated_at DESC, customer_name ASC, item_name ASC`,
    ).all()
    return response({ specifications: await attachSpecificationLocks(context.env.DB, specifications.results ?? []) })
  }

  const specification = await context.env.DB.prepare(
    `SELECT id, specification_name, polar_canvas_item_code, product_name, customer_id, customer_name, item_id, item_name, item_sku, specification_type,
      length_mm, width_mm, height_mm, ply, gsm, bf, print_required, print_colors, notes, attributes_json, created_at, updated_at
     FROM product_specification_records WHERE customer_id = ? AND item_id = ? ORDER BY updated_at DESC LIMIT 1`,
  ).bind(customerId, itemId).first()
  if (!specification) return response({ specification: null })
  const [record] = await attachSpecificationLocks(context.env.DB, [specification])
  return response({ specification: record })
}

export async function onRequestPost(context: Context): Promise<Response> {
  if (!context.env.DB) return response({ error: 'Product specification database is unavailable.' }, 503)
  const user = await getAuthenticatedUser(context.request, context.env.DB)
  if (!user) return response({ error: 'Authentication required.' }, 401)
  if (!await hasPermission(context.env.DB, user.roleId, user.roleName, 'save')) return response({ error: 'Create or edit access required.' }, 403)

  const body = await context.request.json<Record<string, unknown>>().catch(() => ({}))
  const text = (key: string) => typeof body[key] === 'string' ? body[key].trim() : ''
  const number = (key: string) => body[key] === '' || body[key] == null ? null : Number(body[key])
  const customerId = text('customer_id')
  const customerName = text('customer_name')
  const itemId = text('item_id')
  const itemName = text('item_name')
  const productName = text('product_name').slice(0, 200)
  const specificationType = text('specification_type') || 'GENERAL'
  const recordId = Number(body.id)
  if (Number.isInteger(recordId) && recordId > 0) {
    const lock = await specificationLock(context.env.DB, recordId)
    if (lock) {
      return response({
        error: `This Product Specification cannot be edited because it is mapped to Sales Order ${lock.sales_orders} and is associated with Production Plan ${lock.production_plans}. Clone it to create a new specification.`,
        salesOrders: lock.sales_orders,
        productionPlans: lock.production_plans,
      }, 409)
    }
    const [mapped] = await attachSpecificationLocks(context.env.DB, [{ id: recordId }]) as Array<{ locked_sales_orders?: string }>
    if (mapped?.locked_sales_orders) return response({ error: `This Product Specification cannot be edited because it is mapped to Sales Order ${mapped.locked_sales_orders}. Clone it to create a new specification.` }, 409)
  }
  if (!customerId || !customerName || !itemId || !itemName) {
    return response({ error: 'Customer and item are required.' }, 400)
  }

  const values = ['length_mm', 'width_mm', 'height_mm', 'ply', 'gsm', 'bf'] as const
  const numbers = Object.fromEntries(values.map((key) => [key, number(key)]))
  if (Object.values(numbers).some((value) => value !== null && (!Number.isFinite(value) || value < 0))) {
    return response({ error: 'Specification measurements must be valid positive numbers.' }, 400)
  }
  const isPartition = specificationType === 'PARTITIONS'
  const partitionType = text('partition_type')
  const partitionRows = number('partition_rows')
  const partitionColumns = number('partition_columns')
  const requestedCellLengthMm = number('cell_length_mm')
  const requestedCellWidthMm = number('cell_width_mm')
  const slotWidthMm = number('slot_width_mm')
  const slotDepthMm = number('slot_depth_mm')
  if (isPartition) {
    if (!['Standard Equal Cell', 'Custom'].includes(partitionType)) return response({ error: 'Select a valid Partition Type.' }, 400)
    if (![numbers.length_mm, numbers.width_mm, numbers.height_mm].every((value) => typeof value === 'number' && value > 0)) return response({ error: 'Partition Length, Width, and Height must be greater than zero.' }, 400)
    if (![partitionRows, partitionColumns].every((value) => typeof value === 'number' && Number.isInteger(value) && value > 0)) return response({ error: 'Partition Rows and Columns must be positive whole numbers.' }, 400)
    if (![3, 5, 7].includes(numbers.ply as number)) return response({ error: 'Corrugated Partitions must use 3 Ply, 5 Ply, or 7 Ply.' }, 400)
    if (!['A', 'B', 'C', 'E', 'F'].includes(text('flute_type'))) return response({ error: 'Select a valid Flute / Flute Run for Corrugated Partitions.' }, 400)
    if (partitionType === 'Custom' && [requestedCellLengthMm, requestedCellWidthMm].some((value) => value !== null && (!Number.isFinite(value) || value <= 0))) return response({ error: 'Custom Cell Length and Cell Width must be greater than zero when entered.' }, 400)
    if ([slotWidthMm, slotDepthMm].some((value) => value !== null && (!Number.isFinite(value) || value < 0))) return response({ error: 'Slot dimensions must be valid non-negative numbers.' }, 400)
  }
  const roundDimension = (value: number) => Math.round(value * 100) / 100
  const cellLengthMm = isPartition && partitionType === 'Standard Equal Cell'
    ? roundDimension((numbers.length_mm as number) / (partitionColumns as number))
    : requestedCellLengthMm
  const cellWidthMm = isPartition && partitionType === 'Standard Equal Cell'
    ? roundDimension((numbers.width_mm as number) / (partitionRows as number))
    : requestedCellWidthMm
  const attributes: Record<string, unknown> = Object.fromEntries([
    'flute_type', 'paper_type', 'material', 'shade_color', 'finish', 'thickness_micron', 'roll_length_m', 'joint_type', 'board_type', 'board_creasing_allowance',
  ].map((key) => [key, text(key)]))
  if (isPartition) {
    attributes.board_type = ''
    attributes.board_creasing_allowance = ''
  }
  Object.assign(attributes, isPartition ? {
    partition_type: partitionType,
    partition_rows: String(partitionRows),
    partition_columns: String(partitionColumns),
    cell_length_mm: cellLengthMm === null ? '' : String(cellLengthMm),
    cell_width_mm: cellWidthMm === null ? '' : String(cellWidthMm),
    slot_width_mm: slotWidthMm === null ? '' : String(slotWidthMm),
    slot_depth_mm: slotDepthMm === null ? '' : String(slotDepthMm),
  } : { partition_type: '', partition_rows: '', partition_columns: '', cell_length_mm: '', cell_width_mm: '', slot_width_mm: '', slot_depth_mm: '' })
  const paperLayers = Array.isArray(body.paper_layers) ? body.paper_layers
    .filter((layer): layer is Record<string, unknown> => Boolean(layer) && typeof layer === 'object')
    .slice(0, 9)
    .map((layer) => ({
      layer_name: typeof layer.layer_name === 'string' ? layer.layer_name.trim().slice(0, 50) : '',
      paper_grade: typeof layer.paper_grade === 'string' ? layer.paper_grade.trim().slice(0, 100) : '',
      gsm: layer.gsm == null || layer.gsm === '' ? '' : String(layer.gsm),
      bf_rct: layer.bf_rct == null || layer.bf_rct === '' ? '' : String(layer.bf_rct),
      deckle_size: typeof layer.deckle_size === 'string' ? layer.deckle_size.trim().slice(0, 100) : '',
      shade: typeof layer.shade === 'string' && ['GYT', 'Natural', 'White'].includes(layer.shade) ? layer.shade : '',
      flute: typeof layer.flute === 'string' && ['A', 'B', 'C', 'E', 'F'].includes(layer.flute) ? layer.flute : '',
    })) : []
  attributes.paper_layers = paperLayers
  const allowedProductionStages = [
    'Paper Cutting', 'Corrugation', 'Pasting', 'Rotary / Creasing', 'Slotting', 'Printing',
    'RS4', 'Die Cutting', 'Stitching / Gluing', 'Quality Inspection', 'Bundling / Packing',
    'Board / Sheet Cutting', 'Creasing',
  ]
  attributes.production_stages = Array.isArray(body.production_stages)
    ? body.production_stages.filter((stage): stage is string => typeof stage === 'string' && allowedProductionStages.includes(stage))
    : []

  const commonValues = [
    productName, customerId, customerName, itemId, itemName, text('item_sku'), specificationType,
    numbers.length_mm, numbers.width_mm, numbers.height_mm, numbers.ply, numbers.gsm, numbers.bf,
    body.print_required === true ? 1 : 0, text('print_colors'), text('notes'), JSON.stringify(attributes), user.id,
  ]
  let saved
  if (Number.isInteger(recordId) && recordId > 0) {
    try {
      saved = await context.env.DB.prepare(
      `UPDATE product_specification_records SET
        product_name = ?, customer_id = ?, customer_name = ?, item_id = ?, item_name = ?, item_sku = ?,
        specification_type = ?, length_mm = ?, width_mm = ?, height_mm = ?, ply = ?, gsm = ?, bf = ?,
        print_required = ?, print_colors = ?, notes = ?, attributes_json = ?, updated_by_user_id = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? RETURNING id, updated_at`,
      ).bind(...commonValues, recordId).first()
    } catch (error) {
      if (String(error).includes('submitted_request_specification_locked')) return response({ error: 'This Product Specification cannot be edited because it is mapped to a Sales Order. Clone it to create a new specification.' }, 409)
      throw error
    }
  } else {
    const inserted = await context.env.DB.prepare(
      `INSERT INTO product_specification_records (
        specification_name, product_name, customer_id, customer_name, item_id, item_name, item_sku, specification_type,
        length_mm, width_mm, height_mm, ply, gsm, bf, print_required, print_colors, notes, attributes_json,
        created_by_user_id, updated_by_user_id
      ) VALUES ('AUTO', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)` ,
    ).bind(...commonValues, user.id).run()
    const newId = Number(inserted.meta.last_row_id)
    const generatedCode = `PC-${String(newId).padStart(4, '0')}`
    saved = await context.env.DB.prepare(
      `UPDATE product_specification_records
       SET specification_name = ?, polar_canvas_item_code = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? RETURNING id, polar_canvas_item_code, updated_at`,
    ).bind(generatedCode, generatedCode, newId).first()
  }
  return response({ success: true, specification: saved })
}
