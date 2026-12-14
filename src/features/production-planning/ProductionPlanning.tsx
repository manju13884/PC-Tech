import { formatLayerGsm } from './paperLayerDisplay'
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Factory,
  Save,
  X,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  getCustomers,
  getCustomersError,
  type Customer,
} from '../../customerService'
import {
  type SalesOrder,
} from '../../salesOrderService'
import { calculateTwoPlyQuantity } from './productionPlanningCalculations'
import { dimensionsForProductionLine, initializeProductionMachine, updateProductionUps } from './productionMachineDimensions'
import { parseProductionUps } from './productionUps'
import { calculatedCutLengthCm } from './cutLength'
import { isTwoPlyRoll, twoPlyRollLayers } from './twoPlyRollComposition'
import '../product-specifications/product-specifications.css'
import './production-planning.css'

interface PlanLine {
  customerId: string
  customerName: string
  salesOrderId: string
  salesOrderNumber: string
  deliveryDate: string
  lineItemId: string
  itemName: string
  itemDescription: string
  orderedQuantity: number
  invoicedQuantity: number
  remainingQuantity: number
  previouslyPlannedQuantity: number
  balanceQuantity: number
  productionQuantity: number
  topSheetQuantity: number | null
  twoPlyQuantity: number | null
  fluteRun: string
  restoredMachineSettings?: boolean
  previousDeckleSize?: string
  previousCutLengthCm?: number
  ups: number | null
  deckleSize: string
  cutLengthCm: number | null
  productionDate: string
  uom: string
  specificationCode: string
  productType: string
  lengthMm: number | null
  widthMm: number | null
  heightMm: number | null
  ply: number | null
  productionStatus: string
  included: boolean
  specificationAttributes?: {
    paper_layers?: PaperLayer[]
    production_stages?: string[]
    material?: string
    joint_type?: string
    board_type?: string
    finish?: string
  }
}
interface PaperLayer { layer_name?: string; gsm?: string; bf_rct?: string; deckle_size?: string; shade?: string; paper_grade?: string; flute?: string }
const formatPlanDate = (value: string) => {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  return match ? `${match[3]}-${months[Number(match[2]) - 1]}-${match[1]}` : value
}
const numberText = (value: number | null) => value == null ? '—' : Number(value).toLocaleString('en-IN')
const layerForFlute = (line: PlanLine, flute: string) => line.specificationAttributes?.paper_layers?.find((layer) => layer.flute === flute)
const linerAfterFlute = (line: PlanLine, flute: string) => {
  const layers = line.specificationAttributes?.paper_layers ?? []
  const index = layers.findIndex((layer) => layer.flute === flute)
  return index >= 0 ? layers.slice(index + 1).find((layer) => !layer.flute) : undefined
}
const topLayer = (line: PlanLine) => line.specificationAttributes?.paper_layers?.find((layer) => !layer.flute)
const millimetresToCentimetres = (value: string | number) => {
  const millimetres = Number(value)
  return Number.isFinite(millimetres) ? String(Number((millimetres / 10).toFixed(3))) : ''
}
const calculatedDeckleSize = (line: PlanLine) => line.widthMm != null && line.heightMm != null
  ? millimetresToCentimetres(line.widthMm + line.heightMm + 20)
  : line.widthMm == null ? '' : millimetresToCentimetres(line.widthMm)
const preloadedDeckleSize = (line: PlanLine) => {
  const savedDeckle = line.specificationAttributes?.paper_layers?.find((layer) => layer.deckle_size?.trim())?.deckle_size
  const savedDeckleMm = Number(savedDeckle)
  return Number.isFinite(savedDeckleMm) && savedDeckleMm > 0
    ? millimetresToCentimetres(savedDeckleMm)
    : calculatedDeckleSize(line)
}
const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const customerDisplayName = (customer: Customer) => customer.gst_number
  ? `${customer.customer_name} - ${customer.gst_number}`
  : customer.customer_name
const isProductionSalesOrder = (order: SalesOrder) => {
  const status = (order.status ?? '').toLowerCase().replace(/[^a-z]/g, '')
  return status === 'open' || status === 'confirmed' || status === 'partiallyinvoiced' || status === 'overdue'
}
const request = async <T,>(url: string, body: unknown, signal?: AbortSignal): Promise<T> => {
  const response = await fetch(url, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  })
  if (response.status === 503) {
    throw new Error('Production Planning is temporarily unavailable. Please retry.')
  }
  const text = await response.text()
  let data: { error?: string } & Partial<T>
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    throw new Error(
      `Production Planning service returned an invalid response (${response.status}).`,
    )
  }
  if (response.status === 401) {
    window.dispatchEvent(new Event('pc-tech-session-expired'))
    throw new Error('Your sign-in session has expired. Please sign in again.')
  }
  if (!response.ok)
    throw new Error(
      data.error || `Production Planning request failed (${response.status}).`,
    )
  return data as T
}

async function prepareOrders(salesOrderIds: string[], signal: AbortSignal): Promise<{ lines: PlanLine[] }> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request<{ lines: PlanLine[] }>('/api/production-planning/prepare', { salesOrderIds }, signal)
    } catch (error) {
      if (signal.aborted || attempt >= 2 || !(error instanceof Error) || error.message !== 'Production Planning is temporarily unavailable. Please retry.') throw error
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => { signal.removeEventListener('abort', cancel); resolve() }, 1000 * (attempt + 1))
        const cancel = () => { window.clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')) }
        signal.addEventListener('abort', cancel, { once: true })
      })
    }
  }
}

const PlanningGridHeader = () => (
  <thead>
    <tr className="production-grid-groups">
      <th rowSpan={2}>Sl. No.</th>
      <th className="group-order" colSpan={2}>Order &amp; Item</th>
      <th className="group-product" colSpan={1}>Customer</th>
      <th className="group-production" colSpan={2}>Schedule</th>
      <th className="group-production" colSpan={3}>Production</th>
      <th className="group-product" colSpan={1}>Product</th>
      <th className="group-construction" colSpan={5}>Outer Dimensions (OD) in mm &amp; Construction</th>
      <th className="group-machine" colSpan={4}>Machine Setup</th>
      <th className="group-paper" colSpan={12}>Paper Composition</th>
    </tr>
    <tr className="production-grid-columns">
      <th>Sale Order<br />No.</th><th>PC Item<br />Code <span className="production-required-mark" aria-label="required">*</span></th><th>Customer</th>
      <th>Production<br />Date <span className="production-required-mark" aria-label="required">*</span></th><th>Delivery<br />Date <span className="production-required-mark" aria-label="required">*</span></th><th>Box<br />Qty <span className="production-required-mark" aria-label="required">*</span></th><th>Top<br />Sheet <span className="production-required-mark" aria-label="required">*</span></th><th>2 Ply<br />Qty <span className="production-required-mark" aria-label="required">*</span></th>
      <th>Product Description</th>
      <th>L</th><th>W</th><th>H</th><th>Product<br />Type</th><th>Ply</th>
      <th className="machine-flute-header">Flute<br />Run</th><th className="machine-ups-header">Ups <span className="production-required-mark" aria-label="required">*</span></th><th className="machine-deckle-header">Deckle Size<br />(CM) <span className="production-required-mark" aria-label="required">*</span></th><th className="machine-cut-length-header">Cut Length<br />(CM) <span className="production-required-mark" aria-label="required">*</span></th><th>Top<br />GSM (G/N)</th><th>Top<br />BF</th>
      <th>B Flute<br />GSM (G/N)</th><th>B Flute<br />BF</th><th>B Liner<br />GSM (G/N)</th><th>B Liner<br />BF</th>
      <th>A Flute<br />GSM (G/N)</th><th>A Flute<br />BF</th><th>A Liner<br />GSM (G/N)</th>
      <th>C Flute<br />GSM (G/N)</th><th>C Flute<br />BF</th><th>C Liner<br />GSM (G/N)</th>
    </tr>
  </thead>
)

const PlanningGridColumns = () => (
  <colgroup>
    <col className="col-serial" />
    <col className="col-order-number" /><col className="col-code" /><col className="col-customer" />
    <col className="col-date" /><col className="col-date" />
    <col className="col-quantity" /><col className="col-quantity" /><col className="col-quantity" />
    <col className="col-description" />
    <col className="col-dimension" /><col className="col-dimension" /><col className="col-dimension" />
    <col className="col-product-type" /><col className="col-ply" /><col className="col-flute-run" />
    <col className="col-ups" /><col className="col-deckle" /><col className="col-cut-length" />
    {Array.from({ length: 12 }, (_, index) => <col className="col-paper" key={index} />)}
  </colgroup>
)

export default function ProductionPlanning() {
  const [customers, setCustomers] = useState<Customer[]>([]),
    [customerId, setCustomerId] = useState('')
  const [orders, setOrders] = useState<SalesOrder[]>([]),
    [orderId, setOrderId] = useState('')
  const [showMissingSpecifications, setShowMissingSpecifications] = useState(false)
  const [lines, setLines] = useState<PlanLine[]>([])
  const [step, setStep] = useState<'select' | 'plan' | 'done'>('select'),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false)
  const [error, setError] = useState(''),
    [message, setMessage] = useState('')
  const [viewingSpecification, setViewingSpecification] = useState<PlanLine | null>(null)
  useEffect(() => {
    let active = true
    const controller = new AbortController()
    async function load() {
      try {
        const [values, response] = await Promise.all([
          getCustomers(),
          fetch('/api/production-planning/customers?orders=true', { cache: 'no-store', signal: controller.signal }),
        ])
        if (!response.ok) throw new Error('Unable to load eligible Sales Orders.')
        const result: unknown = await response.json()
        if (!Array.isArray(result)) throw new Error('Invalid Sales Order response.')
        const eligible = (result as (SalesOrder & { customer_id?: string; customer_name?: string })[])
          .filter((order) => order.customer_id && isProductionSalesOrder(order))
          .sort((a, b) => b.salesorder_number.localeCompare(a.salesorder_number, undefined, { numeric: true, sensitivity: 'base' }))
        if (!active) return
        setOrders(eligible)
        const ids = new Set(eligible.map((order) => order.customer_id))
        setCustomers(values.filter((customer) => ids.has(customer.customer_id)))
        setError(getCustomersError() ?? '')
        // Two workers prepare small batches concurrently while limiting upstream requests.
        let nextOffset = 0
        const orderPosition = new Map(eligible.map((order, index) => [order.salesorder_id, index]))
        async function prepareBatches() {
          while (active && nextOffset < eligible.length) {
          const offset = nextOffset
          nextOffset += 10
          const batch = eligible.slice(offset, offset + 10)
          const data = await prepareOrders(batch.map((order) => order.salesorder_id), controller.signal)
          if (!active) return
          setLines((current) => [...current, ...data.lines.map((value) => initializeProductionMachine({
            ...value,
            productionDate: value.productionDate || todayIso(),
            topSheetQuantity: value.productionQuantity,
            twoPlyQuantity: calculateTwoPlyQuantity(value.productionQuantity, value.ply),
            fluteRun: value.fluteRun ?? (value.specificationAttributes?.paper_layers ?? []).filter((layer) => layer.flute).map((layer) => layer.flute).join(' + '),
            ups: parseProductionUps(value.ups) ?? 1,
            deckleSize: value.deckleSize ?? preloadedDeckleSize(value),
            cutLengthCm: value.restoredMachineSettings ? value.cutLengthCm : value.cutLengthCm != null && Number.isFinite(value.cutLengthCm) && value.cutLengthCm > 0 ? value.cutLengthCm : calculatedCutLengthCm(value.lengthMm, value.widthMm),
            included: false,
          }))].sort((a, b) => (orderPosition.get(a.salesOrderId) ?? 0) - (orderPosition.get(b.salesOrderId) ?? 0)))
          }
        }
        await Promise.all([prepareBatches(), prepareBatches()])
      } catch (reason) {
        if (active) {
          controller.abort()
          setError(reason instanceof Error ? reason.message : 'Unable to load Sales Orders.')
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    const timer = window.setTimeout(() => void load(), 0)
    return () => { active = false; window.clearTimeout(timer); controller.abort() }
  }, [])
  const visibleLines = lines.filter((line) =>
    (!customerId || line.customerId === customerId) &&
    (!orderId || line.salesOrderId === orderId) &&
    (showMissingSpecifications || line.productionStatus !== 'SPECIFICATION_MISSING'),
  )
  const included = lines.filter(
      (v) => v.included && v.productionStatus === 'READY',
    ),
    invalid = included.some(
      (v) =>
        !Number.isFinite(v.productionQuantity) ||
        v.productionQuantity <= 0 ||
        v.productionQuantity > v.balanceQuantity ||
        !Number.isFinite(v.topSheetQuantity) ||
        (v.topSheetQuantity ?? 0) <= 0 ||
        parseProductionUps(v.ups) == null ||
        !Number.isFinite(v.twoPlyQuantity) ||
        (v.twoPlyQuantity ?? -1) < 0 ||
        !Number.isFinite(Number(v.deckleSize)) ||
        Number(v.deckleSize) <= 0 ||
        (v.cutLengthCm == null
          ? !isTwoPlyRoll(v.itemName, v.itemDescription, v.productType)
          : !Number.isFinite(v.cutLengthCm) || v.cutLengthCm <= 0) ||
        !v.productionDate ||
        v.productionDate < todayIso() ||
        !v.deliveryDate,
    )
  const submit = async (action: 'draft' | 'generate') => {
    if (included.some((line) => parseProductionUps(line.ups) == null)) {
      setError('Ups must be a positive whole number.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const data = await request<{ message: string }>('/api/production-plans', {
        action,
        lines: included.map((v) => ({
          salesOrderId: v.salesOrderId,
          lineItemId: v.lineItemId,
          productionQuantity: v.productionQuantity,
          topSheetQuantity: v.topSheetQuantity,
          twoPlyQuantity: v.twoPlyQuantity,
          fluteRun: v.fluteRun,
          ups: v.ups,
          deckleSize: v.deckleSize,
          cutLengthCm: v.cutLengthCm,
          productionDate: v.productionDate,
          deliveryDate: v.deliveryDate,
        })),
      })
      setMessage(data.message)
      setStep('done')
    } catch (e) {
      setError(
        e instanceof Error ? e.message : 'Unable to push the Production Plan.',
      )
    } finally {
      setBusy(false)
    }
  }
  const renderPlanningRow = (v: PlanLine, index: number) => {
    const isCalculated = dimensionsForProductionLine(v, 1) != null
    const layers = v.specificationAttributes?.paper_layers ?? []
    const twoPlyRoll = isTwoPlyRoll(v.itemName, v.itemDescription, v.productType)
    const rollLayers = twoPlyRollLayers(layers)
    const top = twoPlyRoll ? rollLayers.top : topLayer(v)
    const bFlute = twoPlyRoll ? rollLayers.flute : layerForFlute(v, 'B')
    const bLiner = twoPlyRoll ? undefined : linerAfterFlute(v, 'B')
    const aFlute = twoPlyRoll ? undefined : layerForFlute(v, 'A'), aLiner = twoPlyRoll ? undefined : linerAfterFlute(v, 'A')
    const cFlute = twoPlyRoll ? undefined : layerForFlute(v, 'C'), cLiner = twoPlyRoll ? undefined : linerAfterFlute(v, 'C')
    const fluteRun = v.fluteRun || '\u2014'
    const cell = (layer: PaperLayer | undefined, key: 'gsm' | 'bf_rct') => layer?.[key] || '—'
    return <tr key={`${v.salesOrderId}-${v.lineItemId}`} className={v.productionStatus === 'SPECIFICATION_MISSING' ? 'is-missing' : ''}>
      <td><span className="production-row-index">{index + 1}<input type="checkbox" aria-label={`Select ${v.salesOrderNumber} ${v.itemName}`} checked={v.included} disabled={v.productionStatus !== 'READY'} onChange={(e) => setLines((all) => all.map((line) => line.salesOrderId === v.salesOrderId && line.lineItemId === v.lineItemId ? { ...line, included: e.target.checked } : line))} /></span></td><td className="production-text-cell" title={v.salesOrderNumber}>{v.salesOrderNumber}</td><td title={v.specificationCode || 'Specification Missing'}>{v.specificationCode ? <button type="button" className="production-spec-link" onClick={() => setViewingSpecification(v)}>{v.specificationCode}</button> : <span className="production-spec-missing">Specification Missing</span>}</td><td className="production-text-cell" title={v.customerName}>{v.customerName}</td>
      <td><label className="production-date-control" title="Select Production Date"><span>{formatPlanDate(v.productionDate || todayIso())}</span><input className="production-date" aria-label="Production Date" type="date" min={todayIso()} value={v.productionDate || todayIso()} onClick={(e) => e.currentTarget.showPicker?.()} onChange={(e) => setLines((all) => all.map((x) => ({ ...x, productionDate: e.target.value })))} /></label></td>
      <td><label className="production-date-control" title="Select Delivery Date"><span>{v.deliveryDate ? formatPlanDate(v.deliveryDate) : 'Select date'}</span><input className="production-date" aria-label="Delivery Date" type="date" value={v.deliveryDate || ''} onClick={(e) => e.currentTarget.showPicker?.()} onChange={(e) => setLines((all) => all.map((x) => x.salesOrderId === v.salesOrderId && x.lineItemId === v.lineItemId ? { ...x, deliveryDate: e.target.value } : x))} /></label></td>
      <td><input aria-label="Box Qty" title={`Maximum available quantity: ${v.balanceQuantity}`} className="production-quantity" type="number" min="0.001" max={v.balanceQuantity} step="any" value={v.productionQuantity} disabled={!v.included} onChange={(e) => { const productionQuantity = Number(e.target.value); setLines((all) => all.map((x) => x.salesOrderId === v.salesOrderId && x.lineItemId === v.lineItemId ? { ...x, productionQuantity, twoPlyQuantity: calculateTwoPlyQuantity(productionQuantity, x.ply) } : x)) }} /></td>
      <td><input aria-label="Top Sheet" className="production-quantity" type="number" min="0.001" step="any" required value={v.topSheetQuantity ?? ''} disabled={!v.included} onChange={(e) => { const topSheetQuantity = e.target.value === '' ? null : Number(e.target.value); setLines((all) => all.map((x) => x.salesOrderId === v.salesOrderId && x.lineItemId === v.lineItemId ? { ...x, topSheetQuantity } : x)) }} /></td>
      <td><input aria-label="2 Ply Qty" className="production-quantity" type="number" min="0" step="any" required value={v.twoPlyQuantity ?? ''} disabled={!v.included} onChange={(e) => { const twoPlyQuantity = e.target.value === '' ? null : Number(e.target.value); setLines((all) => all.map((x) => x.salesOrderId === v.salesOrderId && x.lineItemId === v.lineItemId ? { ...x, twoPlyQuantity } : x)) }} /></td>
      <td className="production-description" title={v.itemDescription}>{v.itemDescription || v.itemName}</td>
      <td className="numeric">{numberText(v.lengthMm)}</td><td className="numeric">{numberText(v.widthMm)}</td><td className="numeric">{numberText(v.heightMm)}</td>
      <td>{v.productType || '—'}</td><td>{v.ply ? `${v.ply} Ply` : '—'}</td><td>{fluteRun}</td><td className="machine-ups-cell"><input aria-label="Ups" className="production-quantity production-ups" type="number" min="1" step="1" required value={v.ups ?? ''} disabled={!v.included} aria-invalid={v.included && parseProductionUps(v.ups) == null} title="Ups must be a positive whole number" onChange={(e) => { const ups = e.target.value === '' ? null : Number(e.target.value); setLines((all) => all.map((x) => x.salesOrderId === v.salesOrderId && x.lineItemId === v.lineItemId ? updateProductionUps(x, ups) : x)) }} /></td><td className="machine-deckle-cell"><input aria-label="Deckle Size" title="Deckle Size in CM" className="production-quantity" required type="text" value={v.deckleSize ?? preloadedDeckleSize(v)} disabled={!v.included} onBlur={() => setLines((all) => all.map((x) => x.salesOrderId === v.salesOrderId && x.lineItemId === v.lineItemId && !isCalculated && !x.deckleSize.trim() ? { ...x, deckleSize: calculatedDeckleSize(x) } : x))} onChange={(e) => { const deckleSize = e.target.value; setLines((all) => all.map((x) => x.salesOrderId === v.salesOrderId && x.lineItemId === v.lineItemId ? { ...x, deckleSize } : x)) }} /></td><td className="machine-cut-length-cell"><input aria-label="Cut Length in CM" title={twoPlyRoll ? "Cut Length in CM (optional for 2 Ply Rolls)" : "Cut Length in CM"} className="production-quantity" type="number" min="0.001" step="any" required={!twoPlyRoll} value={v.cutLengthCm ?? ''} disabled={!v.included} onBlur={() => setLines((all) => all.map((x) => x.salesOrderId === v.salesOrderId && x.lineItemId === v.lineItemId && !isCalculated && x.cutLengthCm == null ? { ...x, cutLengthCm: calculatedCutLengthCm(x.lengthMm, x.widthMm) } : x))} onChange={(e) => { const cutLengthCm = e.target.value === '' ? null : Number(e.target.value); setLines((all) => all.map((x) => x.salesOrderId === v.salesOrderId && x.lineItemId === v.lineItemId ? { ...x, cutLengthCm } : x)) }} /></td>
      {twoPlyRoll ? <td colSpan={12} className="two-ply-roll-composition"><div>
        <span><b>Top GSM</b>{formatLayerGsm(top)}</span><span><b>Top BF</b>{cell(top, 'bf_rct')}</span>
        <span><b>Flute GSM</b>{formatLayerGsm(bFlute)}</span><span><b>Flute BF</b>{cell(bFlute, 'bf_rct')}</span>
      </div></td> : <>
        <td className="numeric">{formatLayerGsm(top)}</td><td className="numeric">{cell(top, 'bf_rct')}</td>
        <td className="numeric">{formatLayerGsm(bFlute)}</td><td className="numeric">{cell(bFlute, 'bf_rct')}</td><td className="numeric">{formatLayerGsm(bLiner)}</td><td className="numeric">{cell(bLiner, 'bf_rct')}</td>
        <td className="numeric">{formatLayerGsm(aFlute)}</td><td className="numeric">{cell(aFlute, 'bf_rct')}</td><td className="numeric">{formatLayerGsm(aLiner)}</td>
        <td className="numeric">{formatLayerGsm(cFlute)}</td><td className="numeric">{cell(cFlute, 'bf_rct')}</td><td className="numeric">{formatLayerGsm(cLiner)}</td>
      </>}
    </tr>
  }
  return (
    <div className="coc-form product-spec-form production-planning-workspace">
      <div className="product-spec-toolbar">
        <div>
          <strong>Production Planning</strong>
          <span>
            {step === 'select'
              ? `${included.length} production lines selected`
              : `${included.length} production lines`}
          </span>
        </div>
      </div>
      {error && (
        <p className="production-planning-message is-error" role="alert">
          <AlertCircle size={14} />
          {error}
        </p>
      )}
      {included.some((line) => parseProductionUps(line.ups) == null) && <p className="production-planning-message is-error" role="alert">Ups must be a positive whole number.</p>}
      {step === 'select' && (
        <>
          <section className="product-spec-filterbar production-planning-filterbar">
            <label>
              <span>Customer</span>
              <select
                value={customerId}
                onChange={(e) => { setCustomerId(e.target.value); setOrderId('') }}
              >
                <option value="">All customers</option>
                {customers.map((v) => (
                  <option key={v.customer_id} value={v.customer_id}>
                    {customerDisplayName(v)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Sales Order</span>
              <select
                value={orderId}
                disabled={!orders.length}
                onChange={(e) => setOrderId(e.target.value)}
              >
                <option value="">All Sales Orders</option>
                {orders.filter((order) => !customerId || order.customer_id === customerId).map((order) => (
                  <option key={order.salesorder_id} value={order.salesorder_id}>{order.salesorder_number}</option>
                ))}
              </select>
            </label>
            <label className="production-missing-filter">
              <input type="checkbox" checked={showMissingSpecifications} onChange={(e) => setShowMissingSpecifications(e.target.checked)} />
              <span>Show Specification Missing sales orders</span>
            </label>
          </section>
          <section className="product-spec-panel production-selection-panel">
            <header>
              <div>
                <h3>
                  <Factory size={16} />
                  Sales Orders for Production
                </h3>
                <p>Only customers with Open, Confirmed, Partially Invoiced, or Overdue sales orders are shown. The Sales Order list includes only orders with these statuses.</p>
              </div>
            </header>
            <div className="production-order-table-wrap production-lines-scroll">
              <table className="production-planning-grid">
                <PlanningGridColumns />
                <PlanningGridHeader />
                <tbody>
                  {visibleLines.map(renderPlanningRow)}
                  {!loading && !visibleLines.length && (
                    <tr>
                      <td colSpan={31} className="production-planning-empty">
                        No eligible Sales Orders found.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <footer>
              <div className="production-selection-meta">
                <span>{loading ? 'Loading Sales Orders?' : `${included.length} lines selected`}</span>
                <span className="production-required-note"><b>*</b> Mandatory to push</span>
              </div>
              <button
                disabled={!included.length || invalid || busy}
                onClick={() => void submit('generate')}
              >
                <Factory size={14} />
                {busy ? 'Pushing…' : 'Push to Production'}
              </button>
            </footer>
          </section>
        </>
      )}
      {step === 'plan' && (
        <>
          <section className="product-spec-panel production-lines-panel">
            <header>
              <div>
                <h3>Selected Sales Orders</h3>
                <p>
                  Missing specifications remain visible and cannot be submitted.
                </p>
              </div>
            </header>
            <div className="production-order-table-wrap production-lines-scroll">
              <table className="production-planning-grid">
                <PlanningGridColumns />
                <PlanningGridHeader />
                <tbody>
                  {lines.map(renderPlanningRow)}
                  {false && lines.map((v) => (
                    <tr
                      key={`${v.salesOrderId}-${v.lineItemId}`}
                      className={
                        v.productionStatus === 'SPECIFICATION_MISSING'
                          ? 'is-missing'
                          : v.included &&
                              (v.productionQuantity <= 0 ||
                                v.productionQuantity > v.balanceQuantity)
                            ? 'is-invalid'
                          : ''
                      }
                    >
                      <td>
                        <input
                          type="checkbox"
                          checked={v.included}
                          disabled={v.productionStatus !== 'READY'}
                          onChange={(e) =>
                            setLines((all) =>
                              all.map((x) =>
                                x.lineItemId === v.lineItemId
                                  ? { ...x, included: e.target.checked }
                                  : x,
                              ),
                            )
                          }
                        />
                      </td>
                      <td>{v.customerName}</td>
                      <td>{v.salesOrderNumber}</td>
                      <td>
                        <strong>{v.itemName}</strong>
                        <small>{v.itemDescription}</small>
                      </td>
                      <td className="numeric">{v.orderedQuantity}</td>
                      <td className="numeric">{v.previouslyPlannedQuantity}</td>
                      <td className="numeric">{v.balanceQuantity}</td>
                      <td>
                        <input
                          className="production-quantity"
                          type="number"
                          min="0.001"
                          max={v.balanceQuantity}
                          step="any"
                          value={v.productionQuantity}
                          disabled={!v.included}
                          onChange={(e) =>
                            setLines((all) =>
                              all.map((x) =>
                                x.salesOrderId === v.salesOrderId && x.lineItemId === v.lineItemId
                                  ? {
                                      ...x,
                                      productionQuantity: Number(
                                        e.target.value,
                                      ),
                                      twoPlyQuantity: calculateTwoPlyQuantity(
                                        Number(e.target.value),
                                        x.ply,
                                      ),
                                    }
                                  : x,
                              ),
                            )
                          }
                        />
                      </td>
                      <td>{v.uom || '—'}</td>
                      <td>{v.specificationCode || '—'}</td>
                      <td>{v.productType || '—'}</td>
                      <td>{v.ply ? `${v.ply} Ply` : '—'}</td>
                      <td>
                        <span
                          className={`production-status is-${v.productionStatus.toLowerCase()}`}
                        >
                          {v.productionStatus.replace(/_/g, ' ')}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <footer className="production-actions">
              <button className="secondary" onClick={() => setStep('select')}>
                <ArrowLeft size={14} />
                Back
              </button>
              <div>
                <button
                  disabled={busy}
                  className="secondary"
                  onClick={() => setStep('select')}
                >
                  Cancel
                </button>
                <button
                  disabled={!included.length || invalid || busy}
                  onClick={() => void submit('draft')}
                >
                  <Save size={14} />
                  Save as Draft
                </button>
                <button
                  disabled={!included.length || invalid || busy}
                  onClick={() => void submit('generate')}
                >
                  <Check size={14} />
                  Generate Production Plan
                </button>
              </div>
            </footer>
          </section>
        </>
      )}
      {step === 'done' && (
        <section className="product-spec-panel production-summary">
          <Check size={28} />
          <h3>{message}</h3>
          <button
            onClick={() => {
              window.location.reload()
            }}
          >
            Plan Another Order
          </button>
        </section>
      )}
      {viewingSpecification && createPortal(
        <div className="production-spec-modal-backdrop" role="presentation" onMouseDown={() => setViewingSpecification(null)}>
          <section className="production-spec-modal" role="dialog" aria-modal="true" aria-labelledby="production-spec-title" onMouseDown={(event) => event.stopPropagation()}>
            <header>
              <div><small>PRODUCT SPECIFICATION</small><h3 id="production-spec-title">{viewingSpecification.specificationCode}</h3></div>
              <button type="button" aria-label="Close Product Specification" onClick={() => setViewingSpecification(null)}><X size={17} /></button>
            </header>
            <div className="production-spec-summary">
              <span><small>Customer</small><strong>{viewingSpecification.customerName}</strong></span>
              <span><small>Product</small><strong>{viewingSpecification.itemDescription || viewingSpecification.itemName}</strong></span>
              <span><small>Type</small><strong>{viewingSpecification.productType || '—'}</strong></span>
              <span><small>Ply</small><strong>{viewingSpecification.ply ? `${viewingSpecification.ply} Ply` : '—'}</strong></span>
            </div>
            <section className="production-spec-modal-section">
              <h4>Technical Specification</h4>
              <div className="production-spec-technical">
                <span><small>Length (OD)</small><strong>{numberText(viewingSpecification.lengthMm)} mm</strong></span>
                <span><small>Width (OD)</small><strong>{numberText(viewingSpecification.widthMm)} mm</strong></span>
                <span><small>Height (OD)</small><strong>{numberText(viewingSpecification.heightMm)} mm</strong></span>
                <span><small>Material</small><strong>{viewingSpecification.specificationAttributes?.material || '—'}</strong></span>
                <span><small>Board Type</small><strong>{viewingSpecification.specificationAttributes?.board_type || '—'}</strong></span>
                <span><small>Joint Type</small><strong>{viewingSpecification.specificationAttributes?.joint_type || '—'}</strong></span>
                <span><small>Finish</small><strong>{viewingSpecification.specificationAttributes?.finish || '—'}</strong></span>
              </div>
            </section>
            <section className="production-spec-modal-section">
              <h4>Paper Composition</h4>
              <div className="production-spec-paper"><table><thead><tr><th>#</th><th>Layer</th><th>GSM</th><th>BF/RCT</th><th>Shade</th><th>Grade</th><th>Flute</th></tr></thead><tbody>
                {(viewingSpecification.specificationAttributes?.paper_layers ?? []).map((layer, index) => <tr key={`${layer.layer_name}-${index}`}><td>{index + 1}</td><td>{isTwoPlyRoll(viewingSpecification.itemName, viewingSpecification.itemDescription, viewingSpecification.productType) ? (/flut/i.test(layer.layer_name ?? '') ? 'Flute' : 'Top') : layer.layer_name || '—'}</td><td>{layer.gsm || '—'}</td><td>{layer.bf_rct || '—'}</td><td>{layer.shade || '—'}</td><td>{layer.paper_grade || '—'}</td><td>{layer.flute || '—'}</td></tr>)}
                {!viewingSpecification.specificationAttributes?.paper_layers?.length && <tr><td colSpan={7}>Paper composition is not available.</td></tr>}
              </tbody></table></div>
            </section>
            <section className="production-spec-modal-section">
              <h4>Production Stages</h4>
              <div className="production-spec-stages">{(viewingSpecification.specificationAttributes?.production_stages ?? []).map((stage, index) => <span key={stage}><b>{index + 1}</b>{stage}</span>)}{!viewingSpecification.specificationAttributes?.production_stages?.length && <em>Production stages are not available.</em>}</div>
            </section>
          </section>
        </div>,
        document.body,
      )}
    </div>
  )
}
