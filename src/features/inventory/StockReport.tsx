import { useEffect, useState } from "react";
import { ClipboardCheck, Download, Eye, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { formatIstDateTime } from "../../utils/dateTimeFormatting";
import {
  deleteMaterialStock,
  loadStockReport,
  loadStockTransactions,
  type StockReportResult,
  type StockReportRow,
  type StockTransaction,
} from "./stockReportService";
import "./stock-report.css";
import { MaterialEditApprovals, MaterialEditDialog } from "./MaterialEditWorkflow";

const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const n = (value: number) =>
  new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 }).format(value);
const date = (value: string) =>
  value ? formatIstDateTime(new Date(value)) : "—";
const initial = () => ({
  as_on_date: today(),
  material_type: "",
  material: "",
  paper_type: "",
  reel_number: "",
  gsm: "",
  bf: "",
  reel_size: "",
  color: "",
  ply: "",
  board_length_mm: "",
  board_width_mm: "",
  supplier: "",
  po_number: "",
  stock_status: "IN_STOCK",
  sort: "material_type",
  direction: "asc",
  page: "1",
  page_size: "50",
});
const esc = (v: unknown) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

export default function StockReport({ username, userRole = "" }: { username: string; userRole?: string }) {
  const [filters, setFilters] = useState(initial);
  const [report, setReport] = useState<StockReportResult>({
    rows: [],
    totals: [],
    page: 1,
    pageSize: 50,
    total: 0,
    lowStockAvailable: false,
    asOnDate: today(),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [transactions, setTransactions] = useState<StockTransaction[] | null>(
    null,
  );
  const [transactionTitle, setTransactionTitle] = useState("");
  const [deleteRow, setDeleteRow] = useState<StockReportRow | null>(null);
  const [deleteReason, setDeleteReason] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [editRow, setEditRow] = useState<StockReportRow | null>(null);
  const [showApprovals, setShowApprovals] = useState(false);
  const load = async (next = filters) => {
    setBusy(true);
    setError("");
    try {
      setReport(await loadStockReport(next));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load Stock Report.");
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load(initial());
  }, []);
  const change = (key: string, value: string) =>
    setFilters((current) => key === "material_type"
      ? { ...current, material_type: value, paper_type: "", reel_number: "", gsm: "", bf: "", reel_size: "", color: "", ply: "", board_length_mm: "", board_width_mm: "", sort: ["gsm", "bf", "reel_size"].includes(current.sort) && value !== "Paper" ? "material_type" : current.sort, page: "1" }
      : { ...current, [key]: value, page: "1" });
  const viewTransactions = async (row: StockReportRow) => {
    setBusy(true);
    setError("");
    try {
      setTransactions(await loadStockTransactions(row.id, filters.as_on_date));
      setTransactionTitle([row.material_no, row.reel_number].filter(Boolean).join(" | "));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Unable to load transactions.");
    } finally {
      setBusy(false);
    }
  };
  const confirmDelete = async () => {
    if (!deleteRow || !deleteReason.trim() || deleting) return;
    setDeleting(true);
    setError("");
    setNotice("");
    try {
      const message = await deleteMaterialStock(
        deleteRow.id,
        deleteReason.trim(),
      );
      setDeleteRow(null);
      setDeleteReason("");
      await load(filters);
      setNotice(message);
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Unable to delete the Material Stock row.",
      );
    } finally {
      setDeleting(false);
    }
  };
  const exportExcel = async () => {
    setBusy(true);
    setError("");
    try {
      const exported = await loadStockReport({
        ...filters,
        export: "1",
        page: "1",
        page_size: "10000",
      });
      const headers = [
        "Sl. No.",
        "Material Type",
        "Material",
        "Reel / Lot No.",
        "Reel Status",
        "Reserved For Job",
        "Paper Type",
        "GSM",
        "BF",
        "Reel Size",
        "Color",
        "Board Ply",
        "Board Length (mm)",
        "Board Width (mm)",
        "Received Qty",
        "Issued Qty",
        "Closing Stock",
        "UOM",
        "Supplier",
        "PO Number",
        "Location",
        "Opening Stock",
        "Returned Qty",
        "Adjustment Increase",
        "Adjustment Decrease",
        "Last Transaction Date",
      ];
      const rows = exported.rows.map((v, i) => [
        i + 1,
        v.material_type,
        v.material_no,
        v.reel_number,
        v.reel_status,
        v.reserved_for_job || "-",
        v.paper_type,
        v.gsm ?? "",
        v.bf ?? "",
        v.reel_size_cm ?? "",
        v.color,
        v.ply ?? "",
        v.board_length_mm ?? "",
        v.board_width_mm ?? "",
        v.received_qty,
        v.issued_qty,
        v.closing_stock,
        v.uom,
        v.supplier,
        v.purchase_order_number,
        v.location_name || "-",
        v.opening_stock,
        v.returned_qty,
        v.adjustment_increase,
        v.adjustment_decrease,
        date(v.last_transaction_date),
      ]);
      const numeric = new Set([0, 7, 8, 9, 11, 12, 13, 14, 15, 16, 21, 22, 23, 24]);
      const rowXml = rows
        .map(
          (row) =>
            `<Row>${row.map((cell, index) => `<Cell><Data ss:Type="${numeric.has(index) && cell !== "" ? "Number" : "String"}">${esc(cell)}</Data></Cell>`).join("")}</Row>`,
        )
        .join("");
      const metadata = [
        `<Row><Cell><Data ss:Type="String">Stock Report</Data></Cell></Row>`,
        `<Row><Cell><Data ss:Type="String">As On Date</Data></Cell><Cell><Data ss:Type="String">${esc(exported.asOnDate)}</Data></Cell></Row>`,
        `<Row><Cell><Data ss:Type="String">Generated Date/Time</Data></Cell><Cell><Data ss:Type="String">${esc(formatIstDateTime(new Date()))}</Data></Cell></Row>`,
        `<Row><Cell><Data ss:Type="String">Generated By</Data></Cell><Cell><Data ss:Type="String">${esc(username)}</Data></Cell></Row>`,
      ].join("");
      const xml = `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Stock Report"><Table>${metadata}<Row>${headers.map((h) => `<Cell><Data ss:Type="String">${h}</Data></Cell>`).join("")}</Row>${rowXml}</Table></Worksheet></Workbook>`;
      const link = document.createElement("a");
      link.href = URL.createObjectURL(
        new Blob([xml], { type: "application/vnd.ms-excel" }),
      );
      link.download = `Stock-Report-${exported.asOnDate}.xls`;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Unable to export Stock Report.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stock-report-page">
      {error && (
        <p className="stock-report-message" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="stock-report-message success" role="status">{notice}</p>}
      <section className="stock-report-filters">
        <label>
          <span>Material Type</span>
          <select
            value={filters.material_type}
            onChange={(e) => change("material_type", e.target.value)}
          >
            <option value="">All</option>
            <option>Paper</option>
            <option>Boards</option>
          </select>
        </label>
        {[
          ["as_on_date", "As On Date", "date"],
          ...(filters.material_type === "Paper" ? [["reel_number", "Reel / Lot No.", "text"], ["gsm", "GSM", "number"], ["bf", "BF", "number"], ["reel_size", "Reel Size", "number"]] : []),
          ...(filters.material_type === "Boards" ? [["ply", "Ply", "number"], ["board_length_mm", "Length (mm)", "number"], ["board_width_mm", "Width (mm)", "number"]] : []),
          ["po_number", "PO Number", "text"],
        ].map(([key, label, type]) => (
          <label key={key}>
            <span>{label}</span>
            <input
              type={type}
              value={filters[key as keyof typeof filters]}
              onChange={(e) => change(key, e.target.value)}
            />
          </label>
        ))}
        <label>
          <span>Material</span>
          <input
            placeholder="Material no. or name"
            value={filters.material}
            onChange={(e) => change("material", e.target.value)}
          />
        </label>
        {filters.material_type === "Paper" && <><label>
          <span>Paper Type</span>
          <input
            value={filters.paper_type}
            onChange={(e) => change("paper_type", e.target.value)}
          />
        </label>
        <label>
          <span>Color</span>
          <input
            value={filters.color}
            onChange={(e) => change("color", e.target.value)}
          />
        </label></>}
        <label>
          <span>Supplier</span>
          <input
            value={filters.supplier}
            onChange={(e) => change("supplier", e.target.value)}
          />
        </label>
        <label>
          <span>Location / Warehouse</span>
          <select disabled>
            <option>Not configured</option>
          </select>
        </label>
        <label>
          <span>Stock Status</span>
          <select
            value={filters.stock_status}
            onChange={(e) => change("stock_status", e.target.value)}
          >
            <option value="">All</option>
            <option value="IN_STOCK">In Stock</option>
            <option value="LOW_STOCK" disabled>
              Low Stock — threshold not configured
            </option>
            <option value="ZERO_STOCK">Zero Stock</option>
          </select>
        </label>
        <label>
          <span>Sort By</span>
          <select
            value={filters.sort}
            onChange={(e) => change("sort", e.target.value)}
          >
            <option value="material_type">Material Type</option>
            <option value="material">Material</option>
            {filters.material_type === "Paper" && <><option value="gsm">GSM</option>
            <option value="bf">BF</option>
            <option value="reel_size">Reel Size</option></>}
            <option value="closing_stock">Closing Stock</option>
            <option value="last_transaction">Last Transaction</option>
          </select>
        </label>
        <label>
          <span>Direction</span>
          <select
            value={filters.direction}
            onChange={(e) => change("direction", e.target.value)}
          >
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
        </label>
        <div className="stock-report-actions">
          <button onClick={() => void load(filters)} disabled={busy}>
            Apply Filters
          </button>
          <button
            className="secondary"
            onClick={() => {
              const reset = initial();
              setFilters(reset);
              void load(reset);
            }}
          >
            <RotateCcw size={13} /> Reset
          </button>
          <button
            className="export"
            onClick={() => void exportExcel()}
            disabled={busy}
          >
            <Download size={13} /> Export Excel
          </button>
          {userRole === "SUPERADMIN" && <button className="approvals" onClick={() => setShowApprovals(true)}><ClipboardCheck size={13}/> Edit Approvals</button>}
        </div>
      </section>
      <section className="stock-report-summary">
        <article>
          <span>Total Materials</span>
          <strong>{report.total}</strong>
        </article>
        {report.totals.map((v) => (
          <article key={v.uom}>
            <span>Total Stock ({v.uom})</span>
            <strong>{n(v.total_stock)}</strong>
          </article>
        ))}
        <article>
          <span>In Stock (Records)</span>
          <strong>
            {report.totals.reduce((a, v) => a + Number(v.in_stock), 0)}
          </strong>
        </article>
        <article>
          <span>Zero Stock (Records)</span>
          <strong>
            {report.totals.reduce((a, v) => a + Number(v.zero_stock), 0)}
          </strong>
        </article>
        <article>
          <span>Low Stock</span>
          <strong title="Threshold not configured">—</strong>
        </article>
      </section>
      <section className="stock-report-grid">
        <div className="stock-report-scroll">
          <table>
            <thead>
              <tr>
                {[
                  "Sl. No.",
                  "Material Type",
                  "Material",
                  "Reel / Lot No.",
                  "Reel Status",
                  "Reserved For Job",
                  "Paper Type",
                  "GSM",
                  "BF",
                  "Reel Size",
                  "Color",
                  "Board Ply",
                  "Board Length (mm)",
                  "Board Width (mm)",
                  "Received Qty",
                  "Issued Qty",
                  "Closing Stock",
                  "UOM",
                  "Supplier",
                  "PO Number",
                  "Location",
                  "Opening Stock",
                  "Returned Qty",
                  "Adjustment Increase",
                  "Adjustment Decrease",
                  "Last Transaction Date",
                  "Actions",
                ].map((v) => (
                  <th key={v}>{v}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {report.rows.map((v, i) => (
                <tr
                  key={v.id}
                  className={v.closing_stock < 0 ? "negative" : v.reel_status === "Consumed" ? "is-consumed" : ""}
                >
                  <td>{(report.page - 1) * report.pageSize + i + 1}</td>
                  <td>{v.material_type}</td>
                  <td>{v.material_no}{v.material_type === "Boards" && <small>{v.item_name}</small>}</td>
                  <td>{v.reel_number}</td>
                  <td>
                    <span
                      className={`stock-reel-status is-${v.reel_status.toLowerCase()}`}
                    >
                      {v.reel_status}
                    </span>
                  </td>
                  <td>{v.reserved_for_job || "-"}</td>
                  <td>{v.paper_type || "-"}</td>
                  <td>{v.gsm ?? "-"}</td>
                  <td>{v.bf ?? "-"}</td>
                  <td>{v.reel_size_cm ?? "-"}</td>
                  <td>{v.color || "-"}</td>
                  <td>{v.ply ?? "-"}</td>
                  <td>{v.board_length_mm ?? "-"}</td>
                  <td>{v.board_width_mm ?? "-"}</td>
                  <td>{n(v.received_qty)}</td>
                  <td>{n(v.issued_qty)}</td>
                  <td>{n(v.closing_stock)}</td>
                  <td>{v.uom}</td>
                  <td>{v.supplier || "-"}</td>
                  <td>{v.purchase_order_number || "-"}</td>
                  <td>{v.location_name || "-"}</td>
                  <td>{n(v.opening_stock)}</td>
                  <td>{n(v.returned_qty)}</td>
                  <td>{n(v.adjustment_increase)}</td>
                  <td>{n(v.adjustment_decrease)}</td>
                  <td>{date(v.last_transaction_date)}</td>
                  <td>
                    <span className="stock-report-row-actions">
                      <button title="View Transactions" onClick={() => void viewTransactions(v)}>
                        <Eye size={13} />
                      </button>
                      {Boolean(v.edit_pending) ? <span className="edit-pending-badge">Edit Pending Approval</span> : <button
                        className="edit"
                        disabled={!Boolean(v.can_edit)}
                        title={v.can_edit ? "Edit material" : "Cannot edit – material already consumed/issued."}
                        onClick={() => { setEditRow(v); setError(""); setNotice("") }}
                      ><Pencil size={13}/></button>}
                      <button
                        className="delete"
                        disabled={!Boolean(v.can_delete)}
                        title={v.can_delete ? "Delete unused stock row" : "This row cannot be deleted because it is mapped, used, or you do not have delete access"}
                        onClick={() => {
                          setDeleteRow(v); setDeleteReason(""); setError(""); setNotice("");
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    </span>
                  </td>
                </tr>
              ))}
              {!report.rows.length && (
                <tr>
                  <td className="empty" colSpan={27}>
                    No stock records match the selected filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <footer>
          <span>
            Showing {report.rows.length} of {report.total}
          </span>
          <div>
            <button
              disabled={busy || report.page <= 1}
              onClick={() => {
                const next = { ...filters, page: String(report.page - 1) };
                setFilters(next);
                void load(next);
              }}
            >
              Previous
            </button>
            <span>
              Page {report.page} of{" "}
              {Math.max(1, Math.ceil(report.total / report.pageSize))}
            </span>
            <button
              disabled={busy || report.page * report.pageSize >= report.total}
              onClick={() => {
                const next = { ...filters, page: String(report.page + 1) };
                setFilters(next);
                void load(next);
              }}
            >
              Next
            </button>
          </div>
        </footer>
      </section>
      {transactions && (
        <div className="stock-report-modal" role="dialog" aria-modal="true">
          <section>
            <header>
              <div>
                <h3>Stock Transactions</h3>
                <p>
                  {transactionTitle} · As on {filters.as_on_date}
                </p>
              </div>
              <button onClick={() => setTransactions(null)}>
                <X size={15} />
              </button>
            </header>
            <div className="stock-report-scroll">
              <table>
                <thead>
                  <tr>
                    {[
                      "Date",
                      "Transaction Type",
                      "Reference No.",
                      "Reel No.",
                      "IN Qty",
                      "OUT Qty",
                      "Balance",
                      "UOM",
                      "Source",
                      "Created By",
                      "Approved By",
                    ].map((v) => (
                      <th key={v}>{v}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {transactions.map((v, i) => (
                    <tr key={`${v.transaction_date}-${i}`}>
                      <td>{date(v.transaction_date)}</td>
                      <td>{v.transaction_type}</td>
                      <td>
                        {v.source === "Job Consumption" ? (
                          <a
                            href="#job-tracking"
                            title={`Open Job ${v.reference_number}`}
                          >
                            {v.reference_number}
                          </a>
                        ) : (
                          v.reference_number
                        )}
                      </td>
                      <td>{v.reel_number || "-"}</td>
                      <td>{n(v.in_qty)}</td>
                      <td>{n(v.out_qty)}</td>
                      <td>{n(v.balance)}</td>
                      <td>{v.uom}</td>
                      <td>{v.source}</td>
                      <td>{v.created_by || "-"}</td>
                      <td>{v.approved_by || "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}
      {deleteRow && (
        <div className="stock-report-modal stock-delete-modal" role="dialog" aria-modal="true" aria-labelledby="delete-material-title">
          <section>
            <header>
              <div><h3 id="delete-material-title">Delete Material Stock</h3><p>{deleteRow.material_no} · Reel {deleteRow.reel_number}</p></div>
              <button disabled={deleting} onClick={() => setDeleteRow(null)}><X size={15} /></button>
            </header>
            <div className="stock-delete-body">
              <p>This row can be deleted only because it has not been mapped to or consumed by a Job Card and has no stock transactions.</p>
              <label>
                <span>Reason for deletion <b aria-label="required">*</b></span>
                <textarea maxLength={500} rows={4} value={deleteReason} onChange={(event) => setDeleteReason(event.target.value)} placeholder="Enter reason for deleting this Material Stock row" autoFocus />
              </label>
              <small>{deleteReason.length}/500</small>
            </div>
            <footer>
              <button className="secondary" disabled={deleting} onClick={() => setDeleteRow(null)}>Cancel</button>
              <button className="danger" disabled={deleting || !deleteReason.trim()} onClick={() => void confirmDelete()}>{deleting ? "Deleting…" : "Delete Row"}</button>
            </footer>
          </section>
        </div>
      )}
      {editRow && (
        <MaterialEditDialog row={editRow} onClose={() => setEditRow(null)} onDone={(message) => { setEditRow(null); setNotice(message); void load(filters) }} />
      )}
      {showApprovals && (
        <MaterialEditApprovals onClose={() => setShowApprovals(false)} onChanged={() => void load(filters)} />
      )}
    </div>
  );
}
