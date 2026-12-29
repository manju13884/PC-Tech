import { useEffect, useState } from 'react'
import { AlertCircle, CircleCheck, FileText, Save } from 'lucide-react'
import SearchableDropdown from '../paper-purchase-request/SearchableDropdown'
import '../product-specifications/product-specifications.css'
import '../so-specification-mapping/so-specification-mapping.css'
import './so-prod-request.css'

type Order = { salesorder_id: string; salesorder_number: string; customer_id: string; customer_name: string; status?: string }
type Line = { salesOrderId: string; salesOrderNumber: string; lineItemId: string; itemName: string; itemDescription: string; specificationCode: string; orderedQuantity: number; invoicedQuantity: number; requestedQuantity: number; balanceQuantity: number; productionStatus: string; uom: string }

async function read<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: 'include', cache: 'no-store', ...init })
  const data = await response.json() as T & { error?: string }
  if (!response.ok) throw new Error(data.error || 'Unable to load production requests.')
  return data
}

export default function SoProdRequest() {
  const [orders, setOrders] = useState<Order[]>([])
  const [ordersLoading, setOrdersLoading] = useState(true)
  const [customer, setCustomer] = useState('')
  const [order, setOrder] = useState('')
  const [showMissingSpecifications, setShowMissingSpecifications] = useState(false)
  const [lines, setLines] = useState<Line[]>([])
  const [missingLines, setMissingLines] = useState<Line[]>([])
  const [missingLoading, setMissingLoading] = useState(false)
  const [quantities, setQuantities] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    read<Order[]>('/api/production-planning/customers?orders=true', { signal: controller.signal })
      .then(data => setOrders(data.filter(item => item.customer_id && ['open','confirmed','partiallyinvoiced','overdue'].includes((item.status || '').toLowerCase().replace(/[^a-z]/g, '')))))
      .catch(e => { if (!controller.signal.aborted) setError(e.message) })
      .finally(() => { if (!controller.signal.aborted) setOrdersLoading(false) })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    setLines([]); setSelected({}); setQuantities({})
    if (!order) { setLoading(false); return }
    const controller = new AbortController()
    setLoading(true); setError('')
    read<{ lines: Line[] }>('/api/production-planning/prepare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ salesOrderIds: [order], requestMode: true }), signal: controller.signal })
      .then(data => { setLines(data.lines); setQuantities(Object.fromEntries(data.lines.map(line => [line.lineItemId, String(line.balanceQuantity)]))) })
      .catch(e => { if (!controller.signal.aborted) setError(e.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [order, revision])
  useEffect(() => {
    setMissingLines([])
    setMissingLoading(false)
    if (!showMissingSpecifications || !customer || order || ordersLoading) return
    const controller = new AbortController()
    const customerOrders = orders.filter(item => item.customer_id === customer)
    setMissingLoading(true)
    setError('')
    async function loadMissingLines() {
      let offset = 0
      const results: Line[] = []
      async function worker() {
        while (offset < customerOrders.length) {
          const batch = customerOrders.slice(offset, offset + 10)
          offset += 10
          const data = await read<{ lines: Line[] }>('/api/production-planning/prepare', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ salesOrderIds: batch.map(item => item.salesorder_id), requestMode: true }),
            signal: controller.signal,
          })
          results.push(...data.lines.filter(line => line.productionStatus === 'SPECIFICATION_MISSING'))
        }
      }
      try {
        await Promise.all([worker(), worker()])
        if (!controller.signal.aborted) {
          const position = new Map(customerOrders.map((item, index) => [item.salesorder_id, index]))
          setMissingLines(results.sort((a, b) => (position.get(a.salesOrderId) ?? 0) - (position.get(b.salesOrderId) ?? 0)))
        }
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load Sales Orders.')
      } finally {
        if (!controller.signal.aborted) setMissingLoading(false)
      }
    }
    void loadMissingLines()
    return () => controller.abort()
  }, [customer, order, orders, ordersLoading, showMissingSpecifications, revision])
  const customers = [...new Map(orders.map(item => [item.customer_id, item.customer_name])).entries()].sort((a,b) => a[1].localeCompare(b[1]))
  const customerName = customers.find(([id]) => id === customer)?.[1] || '?'
  const selectedOrder = orders.find(item => item.salesorder_id === order)
  const visibleLines = lines.filter(line => showMissingSpecifications || line.productionStatus !== 'SPECIFICATION_MISSING')
  const chosen = lines.filter(line => selected[line.lineItemId])
  const invalid = chosen.some(line => !Number.isFinite(Number(quantities[line.lineItemId])) || Number(quantities[line.lineItemId]) <= 0 || Number(quantities[line.lineItemId]) > line.balanceQuantity)
  async function submit() {
    setBusy(true); setError(''); setMessage('')
    try {
      const result = await read<{ message: string }>('/api/so-prod-requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ salesOrderId: order, lines: chosen.map(line => ({ lineItemId: line.lineItemId, quantity: Number(quantities[line.lineItemId]) })) }) })
      setMessage(result.message); setRevision(value => value + 1)
    } catch (e) { setError(e instanceof Error ? e.message : 'Unable to submit request.') } finally { setBusy(false) }
  }
  return (
    <div className="coc-form product-spec-form so-mapping-workspace so-prod-request-workspace">
      <div className="product-spec-toolbar"><div>
        <strong>SO Production Request</strong>
        <small className="so-mapping-status-note">Only Open, Confirmed, Partially Invoiced or Overdue Sales Orders are shown.</small>
        {order && !loading && <span>{visibleLines.length} item{visibleLines.length === 1 ? '' : 's'}</span>}
      </div></div>
      <section className="product-spec-filterbar so-mapping-filterbar">
        <label><span>Customer</span><select value={customer} disabled={ordersLoading} onChange={e => { setCustomer(e.target.value); setOrder(''); setMessage(''); setError('') }}><option value="">{ordersLoading ? 'Loading customers?' : 'Select customer'}</option>{customers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <SearchableDropdown key={customer} label="Sales Order" placeholder={!customer ? 'Select a customer first' : 'Type to search Sales Order'} options={orders.filter(item => item.customer_id === customer).map(item => ({ id: item.salesorder_id, label: item.salesorder_number }))} value={order} disabled={!customer || ordersLoading} emptyMessage="No matching Sales Orders." onChange={value => { setOrder(value); setMessage(''); setError('') }} />
        <label className="so-prod-request-missing-filter"><input type="checkbox" checked={showMissingSpecifications} onChange={e => setShowMissingSpecifications(e.target.checked)} /><span>Show Specification Missing sales orders</span></label>
        {error && <p className="so-mapping-error" role="alert"><AlertCircle size={14} />{error}</p>}
        {!ordersLoading && customer && !orders.some(item => item.customer_id === customer) && <p className="so-mapping-empty">No eligible Sales Orders available.</p>}
      </section>
      {loading && <section className="product-spec-panel so-mapping-empty">Loading Sales Order details?</section>}
      {showMissingSpecifications && customer && !order && <section className="product-spec-panel so-order-display" aria-live="polite">
        <header><div><h3><FileText size={16} /> Sales Orders with missing specifications</h3><p>Sales Orders for <strong className="so-prod-request-customer-highlight">{customerName}</strong>. Map a specification before requesting production.</p></div></header>
        <div className="so-order-table-wrap"><table className="so-prod-request-table">
          <thead><tr><th>#</th><th>Sales Order</th><th>Item &amp; Description</th><th>Product Specification</th><th>Ordered</th><th>Invoiced</th><th>Available</th><th>Unit</th></tr></thead>
          <tbody>{missingLines.map((line, index) => <tr key={`${line.salesOrderId}-${line.lineItemId}`}>
            <td>{index + 1}</td><td><button type="button" className="so-prod-request-order-link" onClick={() => setOrder(line.salesOrderId)}>{line.salesOrderNumber}</button></td>
            <td><strong>{line.itemName || '-'}</strong>{line.itemDescription && <small>{line.itemDescription}</small>}</td>
            <td><span className="so-mapping-required">Specification Missing</span></td><td>{line.orderedQuantity.toLocaleString('en-IN')}</td><td>{line.invoicedQuantity.toLocaleString('en-IN')}</td><td>{line.balanceQuantity.toLocaleString('en-IN')}</td><td>{line.uom || '-'}</td>
          </tr>)}{!missingLines.length && <tr><td colSpan={8} className="so-mapping-empty">{missingLoading ? 'Loading eligible Sales Orders...' : error ? 'Unable to load Sales Orders.' : 'No Sales Order items with missing specifications found for this customer.'}</td></tr>}</tbody>
        </table></div>
      </section>}
      {order && !loading && <section className="product-spec-panel so-order-display" aria-live="polite">
        <header><div><h3><FileText size={16} /> Sales Order</h3><p>Select eligible items and enter quantities for Production Planning.</p></div><strong>{selectedOrder?.salesorder_number || '?'}</strong></header>
        <dl className="so-order-summary so-prod-request-summary">
          <div><dt>Customer</dt><dd>{customerName}</dd></div>
          <div><dt>Sales Order Number</dt><dd>{selectedOrder?.salesorder_number || '?'}</dd></div>
          <div><dt>Items</dt><dd>{visibleLines.length}</dd></div>
          <div><dt>Selected</dt><dd>{chosen.length}</dd></div>
        </dl>
        <div className="so-order-table-wrap"><table className="so-prod-request-table">
          <thead><tr><th>#</th><th>Select</th><th>Item &amp; Description</th><th>Product Specification</th><th>Ordered</th><th>Invoiced</th><th>Requested</th><th>Available</th><th>Unit</th><th>Request Qty</th></tr></thead>
          <tbody>
            {visibleLines.map((line, index) => <tr key={line.lineItemId}>
              <td>{index + 1}</td>
              <td><input type="checkbox" aria-label={`Select ${line.itemName}`} disabled={line.productionStatus !== 'READY'} checked={!!selected[line.lineItemId]} onChange={e => { setSelected(values => ({ ...values, [line.lineItemId]: e.target.checked })); setMessage('') }} /></td>
              <td><strong>{line.itemName || '?'}</strong>{line.itemDescription && <small>{line.itemDescription}</small>}</td>
              <td>{line.specificationCode || <span className="so-mapping-required">Specification Missing</span>}</td>
              <td>{line.orderedQuantity.toLocaleString('en-IN')}</td><td>{line.invoicedQuantity.toLocaleString('en-IN')}</td><td>{line.requestedQuantity.toLocaleString('en-IN')}</td><td>{line.balanceQuantity.toLocaleString('en-IN')}</td><td>{line.uom || '?'}</td>
              <td><input aria-label={`Request quantity for ${line.itemName}`} className="so-child-quantity so-prod-request-quantity" type="number" min="0.001" step="any" max={line.balanceQuantity} disabled={!selected[line.lineItemId]} aria-invalid={!!selected[line.lineItemId] && (!Number.isFinite(Number(quantities[line.lineItemId])) || Number(quantities[line.lineItemId]) <= 0 || Number(quantities[line.lineItemId]) > line.balanceQuantity)} value={quantities[line.lineItemId] ?? ''} onChange={e => { setQuantities(values => ({ ...values, [line.lineItemId]: e.target.value })); setMessage('') }} /></td>
            </tr>)}
            {!visibleLines.length && <tr><td colSpan={10} className="so-mapping-empty">No eligible items available for this Sales Order.</td></tr>}
          </tbody>
        </table></div>
        <footer className="so-mapping-footer"><div>
          {invalid && <span className="so-mapping-required">Enter a quantity greater than zero and no more than the available quantity for each selected item.</span>}
          {message && <span className="spec-success" role="status"><CircleCheck size={14} />{message}</span>}
        </div><button type="button" disabled={!chosen.length || invalid || busy} onClick={() => void submit()}><Save size={14} />{busy ? 'Submitting?' : 'Submit Production Request'}</button></footer>
      </section>}
    </div>
  )
}
