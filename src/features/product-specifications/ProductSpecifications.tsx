import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createPortal } from 'react-dom'
import { CircleCheck, Copy, Eye, Pencil, Plus, Printer, Save, X } from 'lucide-react'
import { getCustomers, type Customer } from '../../customerService'
import { getItems, type Item } from '../../itemService'
import { formatIstDateTime } from '../../utils/dateTimeFormatting'
import { calculateRotarySize, calculateSlottingSize } from './rotarySizeCalculations'
import { calculatePartitionSummary, partitionTypes, validatePartition } from './partitionSpecifications'
import { isTwoPlyRoll, twoPlyRollLayerName } from '../production-planning/twoPlyRollComposition'
import './product-specifications.css'

type PaperLayer = {
  layer_name: string; paper_grade: string; gsm: string; bf_rct: string
  deckle_size: string; shade: string; flute: string
}
type FormState = {
  specification_name: string; polar_canvas_item_code: string; product_name: string
  specification_type: string; length_mm: string; width_mm: string; height_mm: string
  ply: string; gsm: string; bf: string; print_required: boolean; print_colors: string; notes: string
  flute_type: string; paper_type: string; material: string; shade_color: string
  finish: string; thickness_micron: string; roll_length_m: string; joint_type: string; board_type: string; board_creasing_allowance: string
  partition_type: string; partition_rows: string; partition_columns: string; cell_length_mm: string; cell_width_mm: string; slot_width_mm: string; slot_depth_mm: string
  paper_layers: PaperLayer[]; production_stages: string[]
}
const emptyForm: FormState = {
  specification_name: '', polar_canvas_item_code: '', product_name: '', specification_type: 'GENERAL', length_mm: '', width_mm: '', height_mm: '', ply: '', gsm: '', bf: '',
  print_required: false, print_colors: '', notes: '', flute_type: '', paper_type: '', material: '',
  shade_color: '', finish: '', thickness_micron: '', roll_length_m: '', joint_type: '', board_type: '', board_creasing_allowance: '',
  partition_type: '', partition_rows: '', partition_columns: '', cell_length_mm: '', cell_width_mm: '', slot_width_mm: '', slot_depth_mm: '',
  paper_layers: [], production_stages: [],
}
type Specification = Omit<FormState, 'print_required'> & {
  id: number; customer_id: string; customer_name: string; item_id: string; item_name: string
  item_sku: string; print_required: boolean | number; created_at: string; updated_at: string; attributes_json?: string
  locked_sales_orders?: string; locked_production_plans?: string
}

const customerDisplayName = (customer: Customer) => customer.gst_number
  ? `${customer.customer_name} - ${customer.gst_number}`
  : customer.customer_name

const specificationLockMessage = (specification: Specification) => specification.locked_sales_orders
  ? `This Product Specification cannot be edited because it is mapped to Sales Order ${specification.locked_sales_orders}.${specification.locked_production_plans ? ` Associated Production Plan: ${specification.locked_production_plans}.` : ''} Clone it to create a new specification.`
  : ''

const attributeKeys = ['flute_type', 'paper_type', 'material', 'shade_color', 'finish', 'thickness_micron', 'roll_length_m', 'joint_type', 'board_type', 'board_creasing_allowance', 'partition_type', 'partition_rows', 'partition_columns', 'cell_length_mm', 'cell_width_mm', 'slot_width_mm', 'slot_depth_mm'] as const
type AttributeFields = Pick<FormState, (typeof attributeKeys)[number]>
const emptyAttributes = Object.fromEntries(attributeKeys.map((key) => [key, ''])) as AttributeFields
const productionStageOptions = [
  'Paper Cutting', 'Corrugation', 'Pasting', 'Rotary / Creasing', 'Slotting', 'Printing',
  'RS4', 'Die Cutting', 'Stitching / Gluing', 'Quality Inspection', 'Bundling / Packing',
] as const

function normalizeProductionStages(stages: unknown[]): string[] {
  const selectedStages = new Set(stages.flatMap((stage) => {
    if (stage === 'Board / Sheet Cutting' || stage === 'Creasing') return ['Rotary / Creasing']
    return typeof stage === 'string' ? [stage] : []
  }))

  return productionStageOptions.filter((stage) => selectedStages.has(stage))
}

function defaultProductionStages(type: string, printRequired: boolean): string[] {
  if (type === 'BOX' || type === 'PARTITIONS') return productionStageOptions.filter((stage) => stage !== 'Die Cutting' && (stage !== 'Printing' || printRequired))
  if (type === 'BOARD / SHEET') return ['Paper Cutting', 'Corrugation', 'Pasting', 'Rotary / Creasing', 'Quality Inspection', 'Bundling / Packing']
  if (type === 'PAPER / ROLL') return ['Paper Cutting', 'Quality Inspection', 'Bundling / Packing']
  return [...(printRequired ? ['Printing'] : []), 'Quality Inspection', 'Bundling / Packing']
}

function readAttributes(value?: string): AttributeFields & { paper_layers: PaperLayer[]; production_stages: string[] } {
  try {
    const parsed: unknown = JSON.parse(value || '{}')
    if (!parsed || typeof parsed !== 'object') return { ...emptyAttributes, paper_layers: [], production_stages: [] }
    const record = parsed as Record<string, unknown>
    const paperLayers = Array.isArray(record.paper_layers) ? record.paper_layers
      .filter((layer): layer is Record<string, unknown> => Boolean(layer) && typeof layer === 'object')
      .map((layer) => ({
        layer_name: String(layer.layer_name ?? ''),
        paper_grade: String(layer.paper_grade ?? layer.paper_type ?? ''),
        gsm: String(layer.gsm ?? ''),
        bf_rct: String(layer.bf_rct ?? layer.bf ?? ''),
        deckle_size: String(layer.deckle_size ?? ''),
        shade: String(layer.shade ?? ''),
        flute: String(layer.flute ?? ''),
      })) : []
    const productionStages = Array.isArray(record.production_stages)
      ? normalizeProductionStages(record.production_stages)
      : []
    return { ...Object.fromEntries(attributeKeys.map((key) => [key, String(record[key] ?? '')])) as AttributeFields, paper_layers: paperLayers, production_stages: productionStages }
  } catch { return { ...emptyAttributes, paper_layers: [], production_stages: [] } }
}

function formFromSpecification(specification: Specification, itemCode = specification.polar_canvas_item_code): FormState {
  const attributes = readAttributes(specification.attributes_json)
  const printRequired = specification.print_required === true || specification.print_required === 1
  const savedPly = specification.ply?.toString() ?? ''
  return {
    specification_name: specification.specification_name,
    polar_canvas_item_code: itemCode,
    product_name: specification.product_name || '',
    specification_type: specification.specification_type || 'GENERAL',
    length_mm: specification.length_mm?.toString() ?? '', width_mm: specification.width_mm?.toString() ?? '',
    height_mm: specification.height_mm?.toString() ?? '', ply: savedPly,
    gsm: specification.gsm?.toString() ?? '', bf: specification.bf?.toString() ?? '',
    print_required: printRequired,
    print_colors: specification.print_colors ?? '', notes: specification.notes ?? '',
    ...attributes,
    paper_layers: attributes.paper_layers.length > 0 ? attributes.paper_layers : buildPaperLayers(savedPly, []),
    production_stages: attributes.production_stages.length > 0 ? attributes.production_stages : defaultProductionStages(specification.specification_type, printRequired),
  }
}

const paperCompositionByPly: Record<string, string[]> = {
  '2': ['Liner', 'Fluting'],
  '3': ['Top Liner', 'Fluting', 'Bottom Liner'],
  '5': ['Top Liner', 'Fluting 1', 'Middle Liner', 'Fluting 2', 'Bottom Liner'],
  '7': ['Top', 'Fluting 1', 'Liner 1', 'Fluting 2', 'Liner 2', 'Fluting 3', 'Bottom'],
  '9': ['Top', 'Fluting 1', 'Liner 1', 'Fluting 2', 'Liner 2', 'Fluting 3', 'Liner 3', 'Fluting 4', 'Bottom'],
}

const fluteOptions = ['A', 'B', 'C', 'E', 'F'] as const

function buildPaperLayers(ply: string, current: PaperLayer[]): PaperLayer[] {
  return (paperCompositionByPly[ply] ?? []).map((layerName, index) => ({
    layer_name: layerName,
    paper_grade: current[index]?.paper_grade ?? '',
    gsm: current[index]?.gsm ?? '',
    bf_rct: current[index]?.bf_rct ?? '',
    deckle_size: current[index]?.deckle_size ?? '',
    shade: current[index]?.shade ?? '',
    flute: layerName.toLowerCase().includes('fluting') ? current[index]?.flute ?? '' : '',
  }))
}

function paperLayerDisplayName(layerName: string, isPartition: boolean, flute: string): string {
  if (!isPartition || !flute) return layerName
  if (layerName === 'Top Liner') return 'Top'
  if (layerName === 'Bottom Liner' || layerName === 'Bottom') return `${flute} Liner`
  if (layerName === 'Fluting') return `${flute} Flute`
  if (layerName.startsWith('Fluting ')) return `${flute} Flute ${layerName.slice('Fluting '.length)}`
  return layerName
}

function detectType(item?: Item): string {
  const value = `${item?.item_name ?? ''} ${item?.description ?? ''}`.toLowerCase()
  if (/\b(?:3|5)\s*ply\s+packing\s+tray\b/.test(value)) return 'BOX'
  if (/\bcorrugated\s+partitions?\b/.test(value)) return 'PARTITIONS'
  if (/box|carton/.test(value)) return 'BOX'
  if (/board|sheet/.test(value)) return 'BOARD / SHEET'
  if (/stretch|film|shrink/.test(value)) return 'FILM'
  if (/tape/.test(value)) return 'TAPE'
  if (/roll|paper|reel/.test(value)) return 'PAPER / ROLL'
  return 'GENERAL'
}

function matchingPlyItem(items: Item[], currentItem: Item | undefined, ply: string): Item | undefined {
  if (!currentItem || !ply) return undefined
  const expectedName = currentItem.item_name.replace(/\b\d+\s*ply\b/i, `${ply} Ply`)
  if (expectedName === currentItem.item_name) return undefined
  return items.find((candidate) => candidate.item_name.trim().toLowerCase() === expectedName.trim().toLowerCase())
}

function specificationSize(specification: Specification): string {
  const value = (input: string | number | null | undefined) => input == null || input === '' ? '' : String(input)
  const length = value(specification.length_mm)
  const width = value(specification.width_mm)
  const height = value(specification.height_mm)
  if (specification.specification_type === 'BOX' || specification.specification_type === 'PARTITIONS') return [length, width, height].filter(Boolean).join(' × ') + (length || width || height ? ' mm' : '') || '—'
  if (specification.specification_type === 'BOARD / SHEET') return [length, width].filter(Boolean).join(' × ') + (length || width ? ' mm' : '') || '—'
  const attributes = readAttributes(specification.attributes_json)
  const parts = [width ? `${width} mm wide` : '', attributes.thickness_micron ? `${attributes.thickness_micron} μ` : '', attributes.roll_length_m ? `${attributes.roll_length_m} m roll` : ''].filter(Boolean)
  return parts.join(' · ') || '—'
}

function IsometricBoxDrawing({ length, width, height, creasingAllowance }: { length: string; width: string; height: string; creasingAllowance: string }) {
  const dimension = (value: string) => value ? `${value} mm` : '—'
  const numericLength = Number(length)
  const numericWidth = Number(width)
  const numericHeight = Number(height)
  const numericCreasingAllowance = Number(creasingAllowance)
  const hasDimensions = numericLength > 0 && numericWidth > 0 && numericHeight > 0
  const rotaryCalculation = calculateRotarySize(numericWidth, numericHeight, numericCreasingAllowance)
  const rotary = rotaryCalculation?.rotarySize ?? 0
  const deckle = hasDimensions ? numericWidth + numericHeight + 20 : 0
  const sheetDimension = hasDimensions ? `${calculatedNumber(deckle)} × ${calculatedNumber(rotary)} mm` : '—'
  const deckleFormula = hasDimensions ? `(${calculatedNumber(numericWidth)} + ${calculatedNumber(numericHeight)} + 20) ×` : '—'
  const rotaryFormula = rotaryCalculation ? `(${calculatedNumber(rotaryCalculation.topFlap)} + ${calculatedNumber(numericHeight)} + ${calculatedNumber(rotaryCalculation.bottomFlap)})` : ''
  return <svg className="spec-report-box-drawing" viewBox="0 0 1000 330" role="img" aria-label={`Isometric box dimensions: length ${dimension(length)}, width ${dimension(width)}, height ${dimension(height)}; sheet size ${sheetDimension}`}>
    <defs><marker id="spec-dimension-arrow" markerWidth="9" markerHeight="9" refX="4.5" refY="4.5" orient="auto-start-reverse"><path d="M0,0 L9,4.5 L0,9 Z" /></marker></defs>
    <g className="box-faces">
      <path className="box-top" d="M90 95 L195 35 L570 35 L465 95 Z" />
      <path className="box-front" d="M90 95 L465 95 L465 245 L90 245 Z" />
      <path className="box-side" d="M465 95 L570 35 L570 185 L465 245 Z" />
    </g>
    <g className="box-edges"><path d="M90 95 L195 35 L570 35 L570 185 L465 245 L90 245 Z" /><path d="M90 95 L465 95 L570 35 M465 95 L465 245" /></g>
    <g className="dimension-lines">
      <path d="M90 282 L465 282" markerStart="url(#spec-dimension-arrow)" markerEnd="url(#spec-dimension-arrow)" />
      <path d="M482 270 L568 220" markerStart="url(#spec-dimension-arrow)" markerEnd="url(#spec-dimension-arrow)" />
      <path d="M625 95 L625 245" markerStart="url(#spec-dimension-arrow)" markerEnd="url(#spec-dimension-arrow)" />
    </g>
    <g className="dimension-labels"><text x="277" y="315" textAnchor="middle">LENGTH · {dimension(length)}</text><text x="530" y="295" textAnchor="middle">WIDTH · {dimension(width)}</text><text x="602" y="170" transform="rotate(-90 602 170)" textAnchor="middle">HEIGHT · {dimension(height)}</text></g>
    <text className="box-reference-label" x="278" y="178" textAnchor="middle">POLAR CANVAS</text>
    <g className="sheet-drawing"><text x="825" y="28" textAnchor="middle">SHEET SIZE</text><rect x="710" y="48" width="230" height="210" /><text x="825" y="125" textAnchor="middle">{sheetDimension}</text><text className="sheet-formula" x="825" y="158" textAnchor="middle"><tspan x="825">{deckleFormula}</tspan><tspan x="825" dy="18">{rotaryFormula}</tspan></text><text className="sheet-axis-label" x="825" y="282" textAnchor="middle">DECKLE × ROTARY</text></g>
  </svg>
}

function calculatedDeckle(form: FormState): string {
  const width = Number(form.width_mm)
  const height = Number(form.height_mm)
  let deckleMm: number | null = null
  if (form.specification_type === 'BOX' && width > 0 && height > 0) deckleMm = width + height + 20
  if (form.specification_type === 'BOARD / SHEET' && width > 0) deckleMm = width
  if (deckleMm == null) return '—'
  const format = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/\.00$/, '')
  return `${format(deckleMm)} mm (${format(deckleMm / 10)} cm)`
}

const fluteDrawRatios: Record<string, number> = { A: 1.45, B: 1.36, C: 1.43, E: 1.225, F: 1.2 }
const calculatedNumber = (value: number, decimals = 2) => Number.isFinite(value)
  ? value.toFixed(decimals).replace(/\.00$/, '').replace(/(\.\d*[1-9])0+$/, '$1')
  : ''

function calculatedSpecificationValues(form: FormState) {
  const length = Number(form.length_mm)
  const width = Number(form.width_mm)
  const height = Number(form.height_mm)
  const creasingAllowance = Number(form.board_creasing_allowance)
  const hasBoxDimensions = form.specification_type === 'BOX' && length > 0 && width > 0 && height > 0
  const hasSheetDimensions = form.specification_type === 'BOARD / SHEET' && length > 0 && width > 0
  const rotaryCalculation = form.specification_type === 'BOX' ? calculateRotarySize(width, height, creasingAllowance) : null
  const slottingSizeMm = form.specification_type === 'BOX' ? calculateSlottingSize(width, creasingAllowance) : null
  const rotaryMm = rotaryCalculation?.rotarySize ?? (hasSheetDimensions ? length : 0)
  const deckleMm = hasBoxDimensions ? width + height + 20 : hasSheetDimensions ? width : 0
  const validLayers = form.paper_layers.map((layer) => {
    const isFluting = layer.layer_name.toLowerCase().includes('fluting')
    return { gsm: Number(layer.gsm), bf: Number(layer.bf_rct), ratio: isFluting ? fluteDrawRatios[layer.flute] ?? 0 : 1 }
  })
  const hasCompleteGsm = validLayers.length > 0 && validLayers.every((layer) => layer.gsm > 0 && layer.ratio > 0)
  const hasCompleteBf = validLayers.length > 0 && validLayers.every((layer) => layer.gsm > 0 && layer.bf > 0)
  const boardGsm = hasCompleteGsm ? validLayers.reduce((total, layer) => total + (layer.gsm * layer.ratio), 0) : 0
  const sheetAreaSqM = rotaryMm > 0 && deckleMm > 0 ? (rotaryMm * deckleMm) / 1_000_000 : 0
  const boxWeightG = sheetAreaSqM > 0 && boardGsm > 0 ? sheetAreaSqM * boardGsm * 1.05 : 0
  const burstingStrength = hasCompleteBf
    ? validLayers.reduce((total, layer) => total + ((layer.gsm * layer.bf) / 1000), 0)
    : 0
  return {
    creasingAllowance: creasingAllowance > 0 ? `${calculatedNumber(creasingAllowance)} mm` : '—',
    adjustedWidth: rotaryCalculation ? `${calculatedNumber(rotaryCalculation.adjustedWidth)} mm` : '—',
    topFlap: rotaryCalculation ? `${calculatedNumber(rotaryCalculation.topFlap)} mm` : '—',
    boxHeight: rotaryCalculation ? `${calculatedNumber(height)} mm` : '—',
    bottomFlap: rotaryCalculation ? `${calculatedNumber(rotaryCalculation.bottomFlap)} mm` : '—',
    rotarySize: rotaryCalculation
      ? `${calculatedNumber(rotaryCalculation.topFlap)} + ${calculatedNumber(height)} + ${calculatedNumber(rotaryCalculation.bottomFlap)} = ${calculatedNumber(rotaryMm)} mm (${calculatedNumber(rotaryMm / 10)} cm)`
      : rotaryMm ? `${calculatedNumber(rotaryMm)} mm (${calculatedNumber(rotaryMm / 10)} cm)` : '—',
    sheetSize: rotaryMm && deckleMm
      ? `${calculatedNumber(deckleMm)} × ${calculatedNumber(rotaryMm)} mm (${calculatedNumber(deckleMm / 10)} × ${calculatedNumber(rotaryMm / 10)} cm)`
      : '—',
    slottingSize: slottingSizeMm == null ? '—' : `${calculatedNumber(slottingSizeMm)} mm`,
    boxWeight: boxWeightG ? `${calculatedNumber(boxWeightG)} g (${calculatedNumber(boxWeightG / 1000, 3)} kg)` : '—',
    boardGsm: boardGsm ? `${calculatedNumber(boardGsm)} gsm` : '—',
    burstingStrength: burstingStrength ? `${calculatedNumber(burstingStrength)} kg/cm² (est.)` : '—',
    moisture: 'Lab test required',
  }
}

export default function ProductSpecifications() {
  const editorRef = useRef<HTMLElement>(null)
  const [customers, setCustomers] = useState<Customer[]>([])
  const [items, setItems] = useState<Item[]>([])
  const [customerId, setCustomerId] = useState('')
  const [itemId, setItemId] = useState('')
  const [form, setForm] = useState<FormState>(emptyForm)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [specifications, setSpecifications] = useState<Specification[]>([])
  const [specificationsLoaded, setSpecificationsLoaded] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [listCustomerId, setListCustomerId] = useState('')
  const [listItemId, setListItemId] = useState('')
  const [editingId, setEditingId] = useState<number | null>(null)
  const [readOnlyMode, setReadOnlyMode] = useState(false)
  const [reportOpen, setReportOpen] = useState(false)
  const [reportTarget, setReportTarget] = useState<Specification | null>(null)
  const reportEditorBackup = useRef<{ customerId: string; itemId: string; form: FormState; editingId: number | null } | null>(null)
  const customer = customers.find((value) => value.customer_id === customerId) ?? (reportTarget ? { customer_id: reportTarget.customer_id, customer_name: reportTarget.customer_name, gst_number: '' } : undefined)
  const item = items.find((value) => value.item_id === itemId) ?? (reportTarget ? { item_id: reportTarget.item_id, item_name: reportTarget.item_name, sku: reportTarget.item_sku, description: '' } : undefined)
  const reportSpecification = editingId ? specifications.find((value) => value.id === editingId) : undefined
  const displayedSpecifications = listCustomerId
    ? specifications.filter((specification) => specification.customer_id === listCustomerId)
    : []
  const showsHeight = form.specification_type === 'BOX'
  const showsDimensions = form.specification_type === 'BOX' || form.specification_type === 'BOARD / SHEET'
  const showsBoardFields = (form.specification_type === 'BOX' || form.specification_type === 'PARTITIONS') || form.specification_type === 'BOARD / SHEET'
  const isPartition = form.specification_type === 'PARTITIONS'
  const showsBoxCalculations = form.specification_type === 'BOX'
  const showsRollFields = form.specification_type === 'PAPER / ROLL'
  const showsFlexibleFields = form.specification_type === 'TAPE' || form.specification_type === 'FILM'
  const twoPlyRoll = isTwoPlyRoll(item?.item_name, item?.description, form.product_name)
  const showsPaperComposition = showsBoardFields || twoPlyRoll
  const calculatedValues = calculatedSpecificationValues(form)
  const partitionSummary = calculatePartitionSummary({ partitionType: form.partition_type, lengthMm: form.length_mm, widthMm: form.width_mm, heightMm: form.height_mm, rows: form.partition_rows, columns: form.partition_columns, cellLengthMm: form.cell_length_mm, cellWidthMm: form.cell_width_mm })

  const loadSpecifications = async () => {
    const response = await fetch('/api/product-specifications', { credentials: 'include' })
    if (response.status === 401) {
      window.dispatchEvent(new CustomEvent('pc-tech-session-expired'))
      throw new Error('Your sign-in session has expired. Please sign in again.')
    }
    if (!response.ok) throw new Error('Unable to load product specifications.')
    const payload = await response.json() as { specifications?: Specification[] }
    setSpecifications(Array.isArray(payload.specifications) ? payload.specifications : [])
    setSpecificationsLoaded(true)
  }

  useEffect(() => {
    let active = true
    const reportError = (reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Some product specification data could not be loaded.')
    }
    void getCustomers().then(values => { if (active) setCustomers(values) }).catch(reportError)
    void getItems().then(values => { if (active) setItems(values) }).catch(reportError)
    void loadSpecifications().catch(reportError).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  const update = (key: keyof FormState, value: string | boolean) => setForm((current) => ({ ...current, [key]: value }))
  const updateDesignType = (specificationType: string) => setForm((current) => ({
    ...current,
    specification_type: specificationType,
    production_stages: defaultProductionStages(specificationType, current.print_required),
    ...(specificationType === 'PARTITIONS' ? {} : { partition_type: '', partition_rows: '', partition_columns: '', cell_length_mm: '', cell_width_mm: '', slot_width_mm: '', slot_depth_mm: '' }),
  }))
  const updatePrintRequired = (printRequired: boolean) => setForm((current) => ({
    ...current,
    print_required: printRequired,
    production_stages: printRequired
      ? current.production_stages.includes('Printing') ? current.production_stages : [...current.production_stages, 'Printing']
      : current.production_stages.filter((stage) => stage !== 'Printing'),
  }))
  const toggleProductionStage = (stage: string) => setForm((current) => ({
    ...current,
    production_stages: current.production_stages.includes(stage)
      ? current.production_stages.filter((value) => value !== stage)
      : productionStageOptions.filter((value) => [...current.production_stages, stage].includes(value)),
  }))
  const updatePly = (ply: string) => {
    setForm((current) => {
      const paperLayers = buildPaperLayers(ply, current.paper_layers)
      return {
        ...current,
        ply,
        paper_layers: current.specification_type === 'PARTITIONS' && current.flute_type
          ? paperLayers.map((layer) => layer.layer_name.toLowerCase().includes('fluting') ? { ...layer, flute: current.flute_type } : layer)
          : paperLayers,
      }
    })
    if (!ply) return
    const matchingItem = matchingPlyItem(items, item, ply)
    if (!matchingItem) {
      setError(`A matching ${ply} Ply item is not available for ${item?.item_name || 'the selected item'}.`)
      return
    }
    setItemId(matchingItem.item_id)
    setListItemId(matchingItem.item_id)
    setError('')
  }
  const updatePartitionFlute = (flute: string) => setForm((current) => ({
    ...current,
    flute_type: flute,
    paper_layers: current.paper_layers.map((layer) => layer.layer_name.toLowerCase().includes('fluting') ? { ...layer, flute } : layer),
  }))
  const updatePaperLayer = (index: number, key: keyof Omit<PaperLayer, 'layer_name'>, value: string) => setForm((current) => ({
    ...current,
    paper_layers: (current.paper_layers.length > 0 ? current.paper_layers : buildPaperLayers(current.ply, []))
      .map((layer, layerIndex) => layerIndex === index ? { ...layer, [key]: value } : layer),
  }))
  const nextItemCode = () => `PC-${String(specifications.reduce((maximum, value) => Math.max(maximum, value.id), 0) + 1).padStart(4, '0')}`
  const scrollToEditor = () => window.setTimeout(() => editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  const startAdd = () => {
    if (!listCustomerId || !listItemId) { setError('Select a customer and item before adding a specification.'); return }
    const selectedItem = items.find((value) => value.item_id === listItemId)
    const specificationType = detectType(selectedItem)
    const selectedIsTwoPlyRoll = isTwoPlyRoll(selectedItem?.item_name, selectedItem?.description)
    setEditingId(null); setReadOnlyMode(false); setCustomerId(listCustomerId); setItemId(listItemId); setForm({ ...emptyForm, polar_canvas_item_code: nextItemCode(), specification_type: specificationType, ...(selectedIsTwoPlyRoll ? { ply: '2', paper_layers: buildPaperLayers('2', []) } : {}), production_stages: defaultProductionStages(specificationType, false) }); setMessage(''); setError(''); setShowForm(true)
  }
  const edit = (specification: Specification) => {
    const lockMessage = specificationLockMessage(specification)
    setEditingId(specification.id); setReadOnlyMode(Boolean(lockMessage)); setListCustomerId(specification.customer_id); setListItemId(specification.item_id); setCustomerId(specification.customer_id); setItemId(specification.item_id); setShowForm(true); setMessage(''); setError(lockMessage)
    setForm(formFromSpecification(specification))
    scrollToEditor()
  }
  const openSavedReport = (specification: Specification) => {
    reportEditorBackup.current = { customerId, itemId, form, editingId }
    setReportTarget(specification)
    setCustomerId(specification.customer_id)
    setItemId(specification.item_id)
    setForm(formFromSpecification(specification))
    setEditingId(specification.id)
    setReportOpen(true)
  }
  const closeReport = () => {
    const previous = reportEditorBackup.current
    if (previous) {
      setCustomerId(previous.customerId); setItemId(previous.itemId)
      setForm(previous.form); setEditingId(previous.editingId)
      reportEditorBackup.current = null
    }
    setReportTarget(null)
    setReportOpen(false)
  }
  const clone = (specification: Specification) => {
    setEditingId(null); setReadOnlyMode(false); setListCustomerId(specification.customer_id); setListItemId(specification.item_id); setCustomerId(specification.customer_id); setItemId(specification.item_id); setShowForm(true); setError('')
    setForm(formFromSpecification(specification, nextItemCode()))
    setMessage(`Cloned from ${specification.polar_canvas_item_code}. Review and save as a new specification.`)
    scrollToEditor()
  }
  async function save(event: FormEvent) {
    event.preventDefault(); if (readOnlyMode || !customer || !item) return
    if (form.specification_type === 'PARTITIONS') {
      const validationError = validatePartition({ partitionType: form.partition_type, lengthMm: form.length_mm, widthMm: form.width_mm, heightMm: form.height_mm, rows: form.partition_rows, columns: form.partition_columns, cellLengthMm: form.cell_length_mm, cellWidthMm: form.cell_width_mm, ply: form.ply, fluteType: form.flute_type })
      if (validationError) { setError(validationError); setMessage(''); return }
    }
    setSaving(true); setError(''); setMessage('')
    try {
      const response = await fetch('/api/product-specifications', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, cell_length_mm: partitionSummary.cellLengthMm ?? '', cell_width_mm: partitionSummary.cellWidthMm ?? '', id: editingId, customer_id: customer.customer_id, customer_name: customer.customer_name, item_id: item.item_id, item_name: item.item_name, item_sku: item.sku }),
      })
      const responseText = await response.text()
      let payload: { error?: string; specification?: { id?: number; polar_canvas_item_code?: string } }
      try {
        payload = JSON.parse(responseText) as typeof payload
      } catch {
        throw new Error('The specification service returned an invalid response. Please retry after refreshing the page.')
      }
      if (!response.ok) throw new Error(payload.error || 'Unable to save specification.')
      if (payload.specification?.id) setEditingId(payload.specification.id)
      if (payload.specification?.polar_canvas_item_code) setForm((current) => ({ ...current, polar_canvas_item_code: payload.specification?.polar_canvas_item_code ?? '' }))
      setMessage('Product specification saved successfully.')
      await loadSpecifications()
    } catch (caught) { setError(caught instanceof Error ? caught.message : 'Unable to save specification.') }
    finally { setSaving(false) }
  }

  const printReport = () => {
    const previousTitle = document.title
    document.title = `${form.polar_canvas_item_code || 'Product-Specification'}-Report`
    document.body.classList.add('printing-product-spec-report')
    const cleanup = () => { document.body.classList.remove('printing-product-spec-report'); document.title = previousTitle }
    window.addEventListener('afterprint', cleanup, { once: true })
    window.print()
  }

  return <form className="coc-form product-spec-form" onSubmit={save}>
    <div className="product-spec-toolbar"><div><strong>Product Specification Master</strong>{listCustomerId && <span>{displayedSpecifications.length} record{displayedSpecifications.length === 1 ? '' : 's'}</span>}</div></div>
    <section className="product-spec-filterbar">
      <label><span className="spec-field-label">Customer <b className="spec-required-mark" aria-label="required">*</b></span><select value={listCustomerId} onChange={(event) => { setListCustomerId(event.target.value); setListItemId(''); setShowForm(false) }}><option value="">Select customer</option>{customers.map((value) => <option key={value.customer_id} value={value.customer_id}>{customerDisplayName(value)}</option>)}</select></label>
      <label><span className="spec-field-label">Item <b className="spec-required-mark" aria-label="required">*</b></span><select value={listItemId} onChange={(event) => { setListItemId(event.target.value); setShowForm(false) }}><option value="">All items</option>{items.map((value) => <option key={value.item_id} value={value.item_id}>{value.item_name}{value.sku ? ` (${value.sku})` : ''}</option>)}</select></label>
      <button type="button" onClick={startAdd}><Plus size={15} /> Add Specification</button>
    </section>
    {showForm && <>
    <section ref={editorRef} className="product-spec-panel product-spec-editor-heading">
      <div className="product-spec-form-title"><strong>{readOnlyMode ? 'View Specification · Read only' : editingId ? 'Edit Specification' : 'Add Specification'}</strong><button type="button" onClick={() => setShowForm(false)} aria-label="Close form"><X size={15} /></button></div>
      <div className="product-spec-editor-context"><span>Customer<strong>{customer?.customer_name}</strong></span><span>Item<strong>{item?.item_name}{item?.sku ? ` (${item.sku})` : ''}</strong></span><button type="button" onClick={() => setReportOpen(true)}><Printer size={14} /> Product Specification Report</button></div>
    </section>
    {customer && item && <section className="product-spec-panel product-spec-technical">
      <header><div><h3>Technical Specification</h3><p>Length, Width and Height are captured as Outer Dimensions (OD).</p></div><span className="spec-type-badge">{form.specification_type}</span></header>
      <fieldset className="product-spec-readonly-fields" disabled={readOnlyMode} aria-label={readOnlyMode ? 'Read-only product specification' : undefined}>
      <div className="product-spec-grid">
        <label>Product Name<input type="text" maxLength={200} value={form.product_name} onChange={(e) => update('product_name', e.target.value)} /></label>
        <label>Polar Canvas Item Code<input value={form.polar_canvas_item_code} readOnly aria-readonly="true" /></label>
        <label><span className="spec-field-label">Design Type <b className="spec-required-mark" aria-label="required">*</b></span><select required value={form.specification_type} onChange={(e) => updateDesignType(e.target.value)}><option>BOX</option><option value="PARTITIONS">Corrugated Partitions</option><option>BOARD / SHEET</option><option>PAPER / ROLL</option><option>TAPE</option><option>FILM</option><option>GENERAL</option></select></label>
        {showsDimensions && <label>Length - OD (mm)<input className="spec-dimension-input" type="number" min="0" step="0.01" value={form.length_mm} onChange={(e) => update('length_mm', e.target.value)} /></label>}
        {(showsDimensions || showsFlexibleFields || showsRollFields) && <label>{twoPlyRoll ? 'Deckle / Width (cm)' : showsRollFields ? 'Deckle / Width (mm)' : 'Width - OD (mm)'}<input className="spec-dimension-input" type="number" min="0" step="0.01" value={twoPlyRoll && form.width_mm !== '' ? String(Number(form.width_mm) / 10) : form.width_mm} onChange={(e) => update('width_mm', twoPlyRoll && e.target.value !== '' ? String(Number((Number(e.target.value) * 10).toFixed(8))) : e.target.value)} /></label>}
        {showsHeight && <label>Height - OD (mm)<input className="spec-dimension-input" type="number" min="0" step="0.01" value={form.height_mm} onChange={(e) => update('height_mm', e.target.value)} /></label>}
        {showsBoardFields && !isPartition && <label>Ply<select value={form.ply} onChange={(e) => updatePly(e.target.value)}><option value="">Select ply</option><option value="2">2 Ply</option><option value="3">3 Ply</option><option value="5">5 Ply</option><option value="7">7 Ply</option><option value="9">9 Ply</option></select></label>}
        {showsRollFields && <label>GSM<input type="number" min="0" step="0.01" value={form.gsm} onChange={(e) => update('gsm', e.target.value)} /></label>}
        {showsRollFields && <label>BF/RCT<input type="number" min="0" step="0.01" value={form.bf} onChange={(e) => update('bf', e.target.value)} /></label>}
        {showsRollFields && <label>Paper Grade<input value={form.paper_type} onChange={(e) => update('paper_type', e.target.value)} placeholder="Kraft / Test liner" /></label>}
        <label>Material<input value={form.material} onChange={(e) => update('material', e.target.value)} /></label>
        {(showsRollFields || showsFlexibleFields || form.specification_type === 'GENERAL') && <label>Colour / Shade<input value={form.shade_color} onChange={(e) => update('shade_color', e.target.value)} /></label>}
        {showsFlexibleFields && <label>Thickness (micron)<input type="number" min="0" step="0.01" value={form.thickness_micron} onChange={(e) => update('thickness_micron', e.target.value)} /></label>}
        {(showsFlexibleFields || showsRollFields) && <label>Roll Length (m)<input type="number" min="0" step="0.01" value={form.roll_length_m} onChange={(e) => update('roll_length_m', e.target.value)} /></label>}
        {showsHeight && <label>Joint Type<select value={form.joint_type} onChange={(e) => update('joint_type', e.target.value)}><option value="">Select joint</option><option value="Glue">Glue</option><option value="Stitch">Stitch</option><option value="Pinning">Pinning</option><option value="Brass Pinning">Brass Pinning</option><option value="SS Pinning">SS Pinning</option><option value="GI Pinning">GI Pinning</option><option value="Glue & Stitch">Glue &amp; Stitch</option><option value="Self Lock">Self Lock</option><option value="Not Applicable">Not Applicable</option>{form.joint_type && !['Glue', 'Stitch', 'Pinning', 'Brass Pinning', 'SS Pinning', 'GI Pinning', 'Glue & Stitch', 'Self Lock', 'Not Applicable'].includes(form.joint_type) && <option value={form.joint_type}>{form.joint_type}</option>}</select></label>}
        {showsBoardFields && !isPartition && <label>Board Type<select value={form.board_type} onChange={(e) => update('board_type', e.target.value)}><option value="">Select board type</option><option value="Plant Board">Plant Board</option><option value="Manual Board">Manual Board</option>{form.board_type && !['Plant Board', 'Manual Board'].includes(form.board_type) && <option value={form.board_type}>{form.board_type}</option>}</select></label>}
        <label>Finish<select value={form.finish} onChange={(e) => update('finish', e.target.value)}><option value="">Select finish</option><option value="Normal">Normal</option><option value="Gloss Lamination">Gloss Lamination</option><option value="Matt Lamination">Matt Lamination</option><option value="Varnish">Varnish</option><option value="UV Coating">UV Coating</option><option value="Water Resistant">Water Resistant</option><option value="Not Applicable">Not Applicable</option>{form.finish && !['Normal', 'Gloss Lamination', 'Matt Lamination', 'Varnish', 'UV Coating', 'Water Resistant', 'Not Applicable'].includes(form.finish) && <option value={form.finish}>{form.finish}</option>}</select></label>
        {form.specification_type !== 'PAPER / ROLL' && <label>Print<select value={form.print_required ? 'YES' : 'NO'} onChange={(e) => updatePrintRequired(e.target.value === 'YES')}><option>NO</option><option>YES</option></select></label>}
        {showsBoardFields && !isPartition && <label>Board / Creasing Allowance<select value={form.board_creasing_allowance} onChange={(e) => update('board_creasing_allowance', e.target.value)}><option value="">Select allowance</option>{['6', '7', '8', '10'].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>}
        {form.print_required && <label>Print Colours<input value={form.print_colors} onChange={(e) => update('print_colors', e.target.value)} placeholder="e.g. 2 colours" /></label>}
        {showsBoxCalculations && <label>Adjusted Width<input value={calculatedValues.adjustedWidth} readOnly aria-readonly="true" /></label>}
        {showsBoxCalculations && <label>Top Flap<input value={calculatedValues.topFlap} readOnly aria-readonly="true" /></label>}
        {showsBoxCalculations && <label>Box Height<input value={calculatedValues.boxHeight} readOnly aria-readonly="true" /></label>}
        {showsBoxCalculations && <label>Bottom Flap<input value={calculatedValues.bottomFlap} readOnly aria-readonly="true" /></label>}
        {showsBoxCalculations && <label className="product-spec-rotary-result">Rotary Size<input value={calculatedValues.rotarySize} readOnly aria-readonly="true" /></label>}
        {showsBoxCalculations && <label>Sheet Size (Deckle × Rotary)<input value={calculatedValues.sheetSize} readOnly aria-readonly="true" title="Sheet Size = Deckle Size × Rotary Size" /></label>}
        {showsBoxCalculations && <label>Slotting Size<input value={calculatedValues.slottingSize} readOnly aria-readonly="true" /></label>}
        {showsBoxCalculations && <label>Box Weight<input value={calculatedValues.boxWeight} readOnly aria-readonly="true" /></label>}
        {showsBoxCalculations && <label>Board GSM<input value={calculatedValues.boardGsm} readOnly aria-readonly="true" /></label>}
        {showsBoxCalculations && <label>BS<input value={calculatedValues.burstingStrength} readOnly aria-readonly="true" /></label>}
        {showsBoxCalculations && <label>Moisture<input value={calculatedValues.moisture} readOnly aria-readonly="true" /></label>}
        <label className="spec-notes">Specification Notes<textarea value={form.notes} onChange={(e) => update('notes', e.target.value)} placeholder="Add material, flute, tolerance or finishing instructions" /></label>
      </div>
      {isPartition && <section className="partition-configuration">
        <div className="partition-section-heading"><strong>Partition Configuration</strong><span>Define the finished divider grid and slot dimensions.</span></div>
        <div className="partition-type-row">
          <label><span className="spec-field-label">Partition Type <b className="spec-required-mark" aria-label="required">*</b></span><select required value={form.partition_type} onChange={(e) => update('partition_type', e.target.value)}><option value="">Select partition type</option>{partitionTypes.map((type) => <option key={type} value={type}>{type}</option>)}</select></label>
        </div>
        <div className="partition-subsection"><strong>Overall Dimensions</strong><div className="partition-field-grid partition-three-columns">
          <label><span className="spec-field-label">Length (mm) <b className="spec-required-mark" aria-label="required">*</b></span><input className="spec-dimension-input" required type="number" min="0.01" step="0.01" value={form.length_mm} onChange={(e) => update('length_mm', e.target.value)} /></label>
          <label><span className="spec-field-label">Width (mm) <b className="spec-required-mark" aria-label="required">*</b></span><input className="spec-dimension-input" required type="number" min="0.01" step="0.01" value={twoPlyRoll && form.width_mm !== '' ? String(Number(form.width_mm) / 10) : form.width_mm} onChange={(e) => update('width_mm', twoPlyRoll && e.target.value !== '' ? String(Number((Number(e.target.value) * 10).toFixed(8))) : e.target.value)} /></label>
          <label><span className="spec-field-label">Partition Height (mm) <b className="spec-required-mark" aria-label="required">*</b></span><input className="spec-dimension-input" required type="number" min="0.01" step="0.01" value={form.height_mm} onChange={(e) => update('height_mm', e.target.value)} /></label>
        </div></div>
        <div className="partition-subsection"><strong>Cell Configuration</strong><div className="partition-field-grid partition-three-columns">
          <label><span className="spec-field-label">No. of Rows <b className="spec-required-mark" aria-label="required">*</b></span><input className="spec-dimension-input" required type="number" min="1" step="1" value={form.partition_rows} onChange={(e) => update('partition_rows', e.target.value)} /></label>
          <label><span className="spec-field-label">No. of Columns <b className="spec-required-mark" aria-label="required">*</b></span><input className="spec-dimension-input" required type="number" min="1" step="1" value={form.partition_columns} onChange={(e) => update('partition_columns', e.target.value)} /></label>
          <label>Total Cells<input value={partitionSummary.totalCells || ''} readOnly aria-readonly="true" /></label>
        </div></div>
        <div className="partition-subsection"><strong>Cell Size</strong><div className="partition-field-grid partition-three-columns">
          <label>Cell Length (mm)<input className="spec-dimension-input" type="number" min="0.01" step="0.01" value={form.partition_type === 'Standard Equal Cell' ? partitionSummary.cellLengthMm ?? '' : form.cell_length_mm} readOnly={form.partition_type === 'Standard Equal Cell'} aria-readonly={form.partition_type === 'Standard Equal Cell'} onChange={(e) => update('cell_length_mm', e.target.value)} /></label>
          <label>Cell Width (mm)<input className="spec-dimension-input" type="number" min="0.01" step="0.01" value={form.partition_type === 'Standard Equal Cell' ? partitionSummary.cellWidthMm ?? '' : form.cell_width_mm} readOnly={form.partition_type === 'Standard Equal Cell'} aria-readonly={form.partition_type === 'Standard Equal Cell'} onChange={(e) => update('cell_width_mm', e.target.value)} /></label>
          <label>Cell Size<input value={partitionSummary.cellLengthMm !== null && partitionSummary.cellWidthMm !== null ? `${calculatedNumber(partitionSummary.cellLengthMm)} × ${calculatedNumber(partitionSummary.cellWidthMm)} mm` : ''} readOnly aria-readonly="true" /></label>
        </div></div>
        <div className="partition-subsection"><strong>Partition Construction</strong><div className="partition-field-grid partition-three-columns">
          <label><span className="spec-field-label">Partition Ply <b className="spec-required-mark" aria-label="required">*</b></span><select required value={form.ply} onChange={(e) => updatePly(e.target.value)}><option value="">Select partition ply</option><option value="3">3 Ply</option><option value="5">5 Ply</option><option value="7">7 Ply</option></select></label>
          <label><span className="spec-field-label">Flute / Flute Run <b className="spec-required-mark" aria-label="required">*</b></span><select required value={form.flute_type} onChange={(e) => updatePartitionFlute(e.target.value)}><option value="">Select flute</option>{fluteOptions.map((flute) => <option key={flute} value={flute}>{flute} Flute</option>)}</select></label>
        </div></div>
        {partitionSummary.longPieces !== null && partitionSummary.crossPieces !== null && <div className="partition-pieces">
          <label>Long Partitions<input value={`${partitionSummary.longPieces} pcs × ${partitionSummary.longPieceLengthMm ?? ''} × ${partitionSummary.longPieceHeightMm ?? ''} mm`} readOnly aria-readonly="true" /></label>
          <label>Cross Partitions<input value={`${partitionSummary.crossPieces} pcs × ${partitionSummary.crossPieceLengthMm ?? ''} × ${partitionSummary.crossPieceHeightMm ?? ''} mm`} readOnly aria-readonly="true" /></label>
        </div>}
        <div className="partition-slot-details"><strong>Slot Details</strong><div className="partition-field-grid"><label>Slot Width (mm)<input className="spec-dimension-input" type="number" min="0" step="0.01" value={form.slot_width_mm} onChange={(e) => update('slot_width_mm', e.target.value)} /></label><label>Slot Depth (mm)<input className="spec-dimension-input" type="number" min="0" step="0.01" value={form.slot_depth_mm} onChange={(e) => update('slot_depth_mm', e.target.value)} /></label></div></div>
      </section>}
      {showsPaperComposition && <div className="paper-composition">
        <div className="paper-composition-heading"><strong>Paper Composition{form.ply ? ` · ${form.ply} Ply` : ''}</strong><span>{form.paper_layers.length > 0 ? form.paper_layers.map((layer) => twoPlyRoll ? twoPlyRollLayerName(layer.layer_name, true) : paperLayerDisplayName(layer.layer_name, isPartition, form.flute_type)).join(' + ') : isPartition ? 'Select Partition Ply above to enter paper composition.' : 'Select Ply above to enter paper composition.'}</span></div>
        {form.paper_layers.length > 0 && <div className="paper-composition-table"><table><thead><tr><th>#</th><th>Layer Type</th><th>GSM</th><th>BF/RCT</th><th>{twoPlyRoll ? 'Deckle Size (cm)' : 'Deckle Size'}</th><th>Shade</th><th>Paper Grade</th><th>Flute</th></tr></thead><tbody>
          {form.paper_layers.map((layer, index) => {
            const isFluting = layer.layer_name.toLowerCase().includes('fluting')
            return <tr key={`${layer.layer_name}-${index}`}><td>{index + 1}</td><td><strong>{twoPlyRoll ? twoPlyRollLayerName(layer.layer_name, true) : paperLayerDisplayName(layer.layer_name, isPartition, form.flute_type)}</strong></td><td><input type="number" min="0" step="0.01" value={layer.gsm} onChange={(e) => updatePaperLayer(index, 'gsm', e.target.value)} placeholder="GSM" /></td><td><input type="number" min="0" step="0.01" value={layer.bf_rct} onChange={(e) => updatePaperLayer(index, 'bf_rct', e.target.value)} placeholder="BF / RCT" /></td><td><input type="text" value={layer.deckle_size || calculatedDeckle(form)} onChange={(e) => updatePaperLayer(index, 'deckle_size', e.target.value)} placeholder={twoPlyRoll ? 'Deckle size (cm)' : 'Deckle size'} /></td><td><select value={layer.shade} onChange={(e) => updatePaperLayer(index, 'shade', e.target.value)}><option value="">Select</option><option value="GYT">GYT</option><option value="Natural">Natural</option><option value="White">White</option></select></td><td><input value={layer.paper_grade} onChange={(e) => updatePaperLayer(index, 'paper_grade', e.target.value)} placeholder={isFluting ? 'Fluting medium' : 'Kraft liner'} /></td><td>{isFluting ? <select value={layer.flute} onChange={(e) => updatePaperLayer(index, 'flute', e.target.value)}><option value="">Select</option><option value="A">A</option><option value="B">B</option><option value="C">C</option><option value="E">E</option><option value="F">F</option></select> : <span className="not-applicable">—</span>}</td></tr>
          })}
        </tbody></table></div>}
      </div>}
      <div className="production-stages">
        <div className="production-stages-heading"><strong>Production Stages</strong><span>Select the stages required for this client/item specification.</span></div>
        <div className="production-stage-grid">
          {productionStageOptions.map((stage, index) => <label key={stage} className={form.production_stages.includes(stage) ? 'is-selected' : ''}>
            <input type="checkbox" checked={form.production_stages.includes(stage)} onChange={() => toggleProductionStage(stage)} />
            <span><b>{index + 1}</b>{stage}{stage === 'Die Cutting' && <em>if required</em>}</span>
          </label>)}
        </div>
      </div>
      {form.specification_type === 'BOX' && <div className="product-spec-box-preview">
        <div className="product-spec-box-preview-heading"><strong>Box Dimension Drawing (Isometric Projection)</strong><span>Generated from the Length, Width and Height above.</span></div>
        <IsometricBoxDrawing length={form.length_mm} width={form.width_mm} height={form.height_mm} creasingAllowance={form.board_creasing_allowance} />
      </div>}
      </fieldset>
      <footer><div>{error && <span className={readOnlyMode ? 'spec-lock-notice' : 'spec-error'}>{error}</span>}{message && <span className="spec-success"><CircleCheck size={14} />{message}</span>}</div>{!readOnlyMode && <button type="submit" disabled={saving}><Save size={15} />{saving ? 'Saving…' : 'Save Specification'}</button>}</footer>
    </section>}
    {error && !item && <p className="spec-error">{error}</p>}
    </>}
    <section className="product-spec-list product-spec-panel">
      <header><div><h3>Saved Specifications</h3><p>Customer-wise specifications. Items are available irrespective of the selected customer. Once a Product Specification is mapped to a Sales Order, it cannot be edited.</p></div></header>
      <div className="product-spec-table-wrap"><table><thead><tr><th>#</th><th>PC Item Code</th><th>Product Name</th><th>Item</th><th>Size</th><th>Type</th><th>Print</th><th>Specification Notes</th><th>Updated</th><th aria-label="Actions" /></tr></thead><tbody>
        {displayedSpecifications.map((specification, index) => <tr key={specification.id} className={showForm && editingId === specification.id ? 'is-current-specification' : undefined} aria-current={showForm && editingId === specification.id ? 'true' : undefined}><td>{index + 1}</td><td><button type="button" className="spec-code-button" onClick={() => openSavedReport(specification)} title={`View Product Specification Report for ${specification.polar_canvas_item_code}`}>{specification.polar_canvas_item_code}</button></td><td>{specification.product_name || ''}</td><td><strong>{specification.item_name}</strong>{specification.item_sku && <small>{specification.item_sku}</small>}</td><td>{specificationSize(specification)}</td><td><span className="spec-type-badge">{specification.specification_type}</span></td><td>{specification.print_required ? 'Yes' : 'No'}</td><td className="specification-notes" title={specification.notes || undefined}>{specification.notes || '—'}</td><td>{formatIstDateTime(specification.updated_at)}</td><td><div className="spec-row-actions"><button type="button" className={`spec-edit-button${specification.locked_sales_orders ? ' is-locked' : ''}`} title={specificationLockMessage(specification) || `Edit ${specification.polar_canvas_item_code}`} onClick={() => edit(specification)}>{specification.locked_sales_orders ? <Eye size={13} /> : <Pencil size={13} />} {specification.locked_sales_orders ? 'Locked' : 'Edit'}</button><button type="button" className="spec-clone-button" onClick={() => clone(specification)} title={`Clone ${specification.polar_canvas_item_code}`}><Copy size={13} /> Clone</button></div></td></tr>)}
        {!loading && !specificationsLoaded && <tr><td colSpan={10} className="product-spec-empty spec-error">Unable to load saved specifications. Refresh after checking the local backend.</td></tr>}
        {!loading && specificationsLoaded && !listCustomerId && <tr><td colSpan={10} className="product-spec-empty">Select a customer to display saved specifications.</td></tr>}
        {!loading && specificationsLoaded && listCustomerId && displayedSpecifications.length === 0 && <tr><td colSpan={10} className="product-spec-empty">No product specifications are saved for this customer.</td></tr>}
      </tbody></table></div>
    </section>
    {reportOpen && customer && item && createPortal(<div className="product-spec-report-backdrop" role="dialog" aria-modal="true" aria-label="Product Specification Report">
      <div className="product-spec-report-dialog">
        <header><strong>Product Specification Report</strong><div><button type="button" onClick={printReport}><Printer size={14} /> Print</button><button type="button" onClick={closeReport} aria-label="Close report"><X size={16} /></button></div></header>
        <div className="product-spec-report-scroll">
          <article className="product-spec-report-a4">
            <div className="spec-report-brand"><img src="/assets/Bird Logo-transparent.png" alt="Polar Canvas" /><div><h1>POLAR CANVAS</h1><p>PRODUCT SPECIFICATION</p></div><strong>Polar Canvas Item Code : {form.polar_canvas_item_code}</strong></div>
            <dl className="spec-report-master"><div><dt>Customer</dt><dd>{customer.customer_name}</dd></div><div><dt>Product Name</dt><dd>{form.product_name || '—'}</dd></div><div><dt>Item</dt><dd>{item.item_name}</dd></div><div><dt>Created DateTime</dt><dd>{formatIstDateTime(reportSpecification?.created_at)}</dd></div><div><dt>Updated DateTime</dt><dd>{formatIstDateTime(reportSpecification?.updated_at)}</dd></div><div><dt>Design Type</dt><dd>{form.specification_type}</dd></div>{!isPartition && <div><dt>Board Type</dt><dd>{form.board_type || '—'}</dd></div>}</dl>
            <section><h2>Technical Specification</h2><dl className="spec-report-details">
              <div><dt>Length (OD)</dt><dd>{form.length_mm ? `${form.length_mm} mm` : '—'}</dd></div><div><dt>Width (OD)</dt><dd>{form.width_mm ? `${form.width_mm} mm` : '—'}</dd></div><div><dt>Height (OD)</dt><dd>{form.height_mm ? `${form.height_mm} mm` : '—'}</dd></div><div><dt>{isPartition ? 'Partition Ply' : 'Ply'}</dt><dd>{form.ply ? `${form.ply} Ply` : '—'}</dd></div>
              <div><dt>Material</dt><dd>{form.material || '—'}</dd></div><div><dt>Joint Type</dt><dd>{form.joint_type || '—'}</dd></div>{!isPartition && <div><dt>Board / Creasing Allowance</dt><dd>{form.board_creasing_allowance || '—'}</dd></div>}<div><dt>Finish</dt><dd>{form.finish || '—'}</dd></div><div><dt>Print</dt><dd>{form.print_required ? `Yes${form.print_colors ? ` · ${form.print_colors}` : ''}` : 'No'}</dd></div>
              {showsBoxCalculations && <><div><dt>Adjusted Width</dt><dd>{calculatedValues.adjustedWidth}</dd></div><div><dt>Top Flap</dt><dd>{calculatedValues.topFlap}</dd></div><div><dt>Box Height</dt><dd>{calculatedValues.boxHeight}</dd></div><div><dt>Bottom Flap</dt><dd>{calculatedValues.bottomFlap}</dd></div><div><dt>Rotary Size</dt><dd>{calculatedValues.rotarySize}</dd></div><div><dt>Sheet Size (Deckle × Rotary)</dt><dd>{calculatedValues.sheetSize}</dd></div><div><dt>Slotting Size</dt><dd>{calculatedValues.slottingSize}</dd></div><div><dt>Box Weight</dt><dd>{calculatedValues.boxWeight}</dd></div><div><dt>Board GSM</dt><dd>{calculatedValues.boardGsm}</dd></div><div><dt>BS</dt><dd>{calculatedValues.burstingStrength}</dd></div><div><dt>Moisture</dt><dd>{calculatedValues.moisture}</dd></div></>}
              {isPartition && <><div><dt>Partition Type</dt><dd>{form.partition_type}</dd></div><div><dt>Flute / Flute Run</dt><dd>{form.flute_type ? `${form.flute_type} Flute` : '—'}</dd></div><div><dt>Rows</dt><dd>{form.partition_rows}</dd></div><div><dt>Columns</dt><dd>{form.partition_columns}</dd></div><div><dt>Total Cells</dt><dd>{partitionSummary.totalCells ?? '—'}</dd></div><div><dt>Cell Length</dt><dd>{partitionSummary.cellLengthMm !== null ? `${calculatedNumber(partitionSummary.cellLengthMm)} mm` : '—'}</dd></div><div><dt>Cell Width</dt><dd>{partitionSummary.cellWidthMm !== null ? `${calculatedNumber(partitionSummary.cellWidthMm)} mm` : '—'}</dd></div><div><dt>Cell Size</dt><dd>{partitionSummary.cellLengthMm !== null && partitionSummary.cellWidthMm !== null ? `${calculatedNumber(partitionSummary.cellLengthMm)} × ${calculatedNumber(partitionSummary.cellWidthMm)} mm` : '—'}</dd></div><div><dt>Slot Width</dt><dd>{form.slot_width_mm ? `${form.slot_width_mm} mm` : '—'}</dd></div><div><dt>Slot Depth</dt><dd>{form.slot_depth_mm ? `${form.slot_depth_mm} mm` : '—'}</dd></div>{partitionSummary.longPieces !== null && <div><dt>Long Partitions</dt><dd>{partitionSummary.longPieces}</dd></div>}{partitionSummary.crossPieces !== null && <div><dt>Cross Partitions</dt><dd>{partitionSummary.crossPieces}</dd></div>}</>}
            </dl></section>
            {form.paper_layers.length > 0 && <section><h2>Paper Composition</h2><table><thead><tr><th>#</th><th>Layer Type</th><th>GSM</th><th>BF/RCT</th><th>{twoPlyRoll ? 'Deckle Size (cm)' : 'Deckle Size'}</th><th>Shade</th><th>Paper Grade</th><th>Flute</th></tr></thead><tbody>{form.paper_layers.map((layer, index) => <tr key={`${layer.layer_name}-report`}><td>{index + 1}</td><td>{twoPlyRoll ? twoPlyRollLayerName(layer.layer_name, true) : paperLayerDisplayName(layer.layer_name, isPartition, form.flute_type)}</td><td>{layer.gsm || '—'}</td><td>{layer.bf_rct || '—'}</td><td>{layer.deckle_size || calculatedDeckle(form)}</td><td>{layer.shade || '—'}</td><td>{layer.paper_grade || '—'}</td><td>{layer.flute || '—'}</td></tr>)}</tbody></table></section>}
            <section><h2>Production Stages</h2><ol className="spec-report-stages">{form.production_stages.map((stage) => <li key={`${stage}-report`}>{stage}</li>)}</ol></section>
            {form.specification_type === 'BOX' && <section className="spec-report-drawing-section"><h2>Box Dimension Drawing (Isometric Projection)</h2><IsometricBoxDrawing length={form.length_mm} width={form.width_mm} height={form.height_mm} creasingAllowance={form.board_creasing_allowance} /></section>}
            {form.notes && <section><h2>Specification Notes</h2><p className="spec-report-notes">{form.notes}</p></section>}
            <footer><span>Generated by PC-Tech | Confidential | Shred Upon Job Completion</span><span>{formatIstDateTime(new Date())}</span></footer>
          </article>
        </div>
      </div>
    </div>, document.body)}
  </form>
}
