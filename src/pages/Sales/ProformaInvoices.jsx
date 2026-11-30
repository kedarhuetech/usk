import { useEffect, useMemo, useState } from "react";
import { FiCalendar, FiChevronDown, FiFilter, FiMoreVertical, FiPlus, FiSearch, FiTrendingUp } from "react-icons/fi";
import { useLocation, useNavigate } from "react-router-dom";
import Button from "../../components/Common/Button";
import Card from "../../components/Common/Card";
import EstimateEditor from "./EstimateEditor";
import {
  buildUnifiedDocumentHtml,
  getEffectiveCompanyInfo,
  openPrintWindow,
} from "../../services/unifiedPrintService.js";
import { getAppSettings } from "../../services/appSettingsStorage.js";
import {
  buildTransactionMessage,
  sendMetaWhatsAppMessage,
} from "../../services/transactionMessageService.js";
import { toast, ConfirmModal } from "../../components/Common/Toast.jsx";
import { transactionsDb } from "../../services/databaseRepository.js";
import { notifyBusinessDataChanged } from "../../services/businessDataChanged.js";
import { getScopedStorageKey } from "../../config/businessConfig.js";

const STORAGE_KEY = "ledgerly:proformaInvoices.v1";

function proformaStorageKey() {
  return getScopedStorageKey(STORAGE_KEY);
}
const money = (value) => `₹ ${Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const iso = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const startOfMonth = (date) => new Date(date.getFullYear(), date.getMonth(), 1);
const endOfMonth = (date) => new Date(date.getFullYear(), date.getMonth() + 1, 0);

function normalizeProforma(item) {
  if (!item) return item;
  return {
    ...item,
    id: item.id,
    number: item.documentNumber || item.number || item.refNo || item.invoiceNumber || "",
    customer: item.customer || item.partyName || item.customerName || item.party || item.form?.customer || "Cash Sale",
    date: item.date || item.transactionDate || item.invoiceDate || (item.createdAt ? item.createdAt.slice(0, 10) : new Date().toISOString().slice(0, 10)),
    amount: Number(item.amount ?? item.totalAmount ?? 0),
    status: item.status || "Open",
    phone: item.phone || item.partyPhone || item.form?.phone || "",
    billingAddress: item.billingAddress || item.partyAddress || item.address || "",
    shippingAddress: item.shippingAddress || "",
    description: item.description || item.notes || "",
    terms: item.terms || "",
    rows: (item.rows || item.items || []).map((r) => ({
      id: r.id || crypto.randomUUID(),
      item: r.item || r.itemName || r.name || "",
      description: r.description || "",
      size: r.size || "",
      qty: String(r.qty ?? r.quantity ?? 1),
      unit: r.unit || "NONE",
      price: String(r.price ?? r.unitPrice ?? 0),
      discountPercent: String(r.discountPercent ?? r.discount ?? ""),
      taxRate: String(r.taxRate ?? r.tax ?? "NONE"),
    })),
  };
}

function readProformas() {
  try {
    const saved = JSON.parse(window.localStorage.getItem(proformaStorageKey()) || "[]");
    return Array.isArray(saved) ? saved.map(normalizeProforma) : [];
  } catch { return []; }
}

export default function ProformaInvoices() {
  const navigate = useNavigate();
  const location = useLocation();
  const { pathname } = location;
  const now = new Date();
  const [proformas, setProformas] = useState(readProformas);
  const [dateFrom, setDateFrom] = useState(iso(startOfMonth(now)));
  const [dateTo, setDateTo] = useState(iso(endOfMonth(now)));
  const [preset, setPreset] = useState("This Month");
  const [firm, setFirm] = useState("All Firms");
  const [user, setUser] = useState("All Users");
  const companyInfo = useMemo(() => getEffectiveCompanyInfo(), []);
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState(null);
  const [openMenu, setOpenMenu] = useState("");
  const [menuPosition, setMenuPosition] = useState({ top: 0, right: 8 });
  const [preview, setPreview] = useState(null);
  const [confirmModal, setConfirmModal] = useState({
    isOpen: false,
    title: "",
    message: "",
    confirmText: "Confirm",
    confirmColor: "red",
    onConfirm: null,
  });

  const firms = useMemo(() => ["All Firms", ...new Set(proformas.map((entry) => entry.firm).filter(Boolean))], [proformas]);
  const users = useMemo(() => ["All Users", ...new Set(proformas.map((entry) => entry.user).filter(Boolean))], [proformas]);
  const visible = useMemo(() => proformas.filter((entry) => {
    const query = `${entry.customer || ""} ${entry.number || ""}`.toLowerCase();
    return (!dateFrom || entry.date >= dateFrom) && (!dateTo || entry.date <= dateTo)
      && (firm === "All Firms" || entry.firm === firm)
      && (user === "All Users" || entry.user === user)
      && query.includes(search.trim().toLowerCase());
  }).sort((a, b) => (b.date || "").localeCompare(a.date || "")), [proformas, dateFrom, dateTo, firm, user, search]);
  const totals = visible.reduce((result, entry) => {
    const amount = Number(entry.amount) || 0;
    result.amount += amount;
    if (String(entry.status || "").startsWith("Converted")) result.converted += amount;
    else result.open += amount;
    return result;
  }, { amount: 0, converted: 0, open: 0 });

  useEffect(() => {
    let isMounted = true;
    async function fetchProformas() {
      try {
        const list = await transactionsDb.listByType("proforma");
        if (isMounted && Array.isArray(list)) {
          const normalized = list.map(normalizeProforma);
          setProformas(normalized);
          try {
            window.localStorage.setItem(proformaStorageKey(), JSON.stringify(normalized));
          } catch {}
        }
      } catch {}
    }
    fetchProformas();
    const onDataChanged = () => fetchProformas();
    window.addEventListener("focus", onDataChanged);
    window.addEventListener("storage", onDataChanged);
    window.addEventListener("ledgerly:business-data-changed", onDataChanged);
    return () => {
      isMounted = false;
      window.removeEventListener("focus", onDataChanged);
      window.removeEventListener("storage", onDataChanged);
      window.removeEventListener("ledgerly:business-data-changed", onDataChanged);
    };
  }, []);

  // Handle incoming edit or view state from reports or other pages
  useEffect(() => {
    if (location.state?.editProforma || location.state?.editInvoice) {
      const incoming = location.state.editProforma || location.state.editInvoice;
      setEditor({ mode: "edit", entry: normalizeProforma(incoming) });
    }
  }, [location.state]);

  const persist = (next) => {
    setProformas(next);
    window.localStorage.setItem(proformaStorageKey(), JSON.stringify(next));
    notifyBusinessDataChanged();
  };
  const setDatePreset = (value) => {
    setPreset(value);
    const date = new Date();
    if (value === "This Month") { setDateFrom(iso(startOfMonth(date))); setDateTo(iso(endOfMonth(date))); }
    else if (value === "This Quarter") {
      const firstMonth = Math.floor(date.getMonth() / 3) * 3;
      setDateFrom(iso(new Date(date.getFullYear(), firstMonth, 1)));
      setDateTo(iso(new Date(date.getFullYear(), firstMonth + 3, 0)));
    } else if (value === "This Year") { setDateFrom(`${date.getFullYear()}-01-01`); setDateTo(`${date.getFullYear()}-12-31`); }
    else if (value === "All Time") { setDateFrom(""); setDateTo(""); }
  };
  const saveProforma = async (value) => {
    const saved = { ...value, id: value.id || `proforma-${Date.now()}` };

    try {
      // Save directly to MySQL transactions table
      await transactionsDb.save({
        ...saved,
        transactionType: "proforma",
        type: "proforma",
        documentNumber: saved.number,
        transactionDate: saved.date,
        partyName: saved.customer,
        totalAmount: Number(saved.amount || 0),
        terms: saved.terms || "",
        notes: saved.description || "",
        description: saved.description || "",
        billingAddress: saved.billingAddress || "",
        shippingAddress: saved.shippingAddress || saved.billingAddress || "",
        stateOfSupply: saved.state || "",
        items: (saved.rows || []).map((r) => {
          const gross = Math.max(Number(r.qty || 1), 0) * Math.max(Number(r.price || 0), 0);
          const discount = Math.max(Number(r.discountAmount) || gross * (Number(r.discountPercent) || 0) / 100, 0);
          const taxable = Math.max(gross - discount, 0);
          const rateMatch = String(r.taxRate || "").match(/(\d+(?:\.\d+)?)/);
          const taxRateNum = rateMatch ? Number(rateMatch[1]) : 0;
          const lineTotal = taxable + (taxable * taxRateNum) / 100;
          return {
            itemName: r.item,
            description: r.description,
            size: r.size || "",
            unit: r.unit || "NONE",
            quantity: Number(r.qty || 1),
            unitPrice: Number(r.price || 0),
            discountPercent: r.discountPercent || "",
            discountAmount: r.discountAmount || "",
            taxRate: r.taxRate || "NONE",
            totalAmount: Number(lineTotal.toFixed(2)),
          };
        }),
      });

      persist(editor.mode === "edit" ? proformas.map((entry) => entry.id === saved.id ? saved : entry) : [saved, ...proformas]);
      setEditor(null);
      toast.success(editor.mode === "edit" ? "Proforma updated." : "Proforma created.");
    } catch (err) {
      toast.error(err.message || "Failed to persist proforma invoice.");
      return;
    }

    // Auto-dispatch Meta WhatsApp transaction message if enabled in settings
    try {
      const currentSettings = getAppSettings();
      if ((currentSettings.txnMsgSendToParty ?? true) && currentSettings.txnMsgAutoProformaInvoice) {
        const phone = (saved.phone || "").trim();
        if (phone) {
          const msg = buildTransactionMessage({
            type: "proformaInvoice",
            number: saved.number,
            amount: saved.amount || 0,
            balance: saved.amount || 0,
            settings: currentSettings,
          });
          sendMetaWhatsAppMessage({ phone, message: msg }).catch(() => {});
        }
      }
    } catch {}
  };
  const deleteProforma = (entry) => {
    setConfirmModal({
      isOpen: true,
      title: "Delete Proforma Invoice",
      message: `Delete proforma invoice ${entry.number}?`,
      confirmText: "Delete",
      confirmColor: "red",
      onConfirm: async () => {
        try {
          await transactionsDb.remove(entry.id);
          persist(proformas.filter((value) => value.id !== entry.id));
          setConfirmModal((prev) => ({ ...prev, isOpen: false }));
          toast.success(`Proforma invoice ${entry.number} deleted.`);
        } catch (error) {
          toast.error(error.message || `Could not delete proforma invoice ${entry.number}.`);
        }
      },
    });
    setOpenMenu("");
  };

  const toggleMenu = (menuKey, event, menuHeight = 260) => {
    if (openMenu === menuKey) { setOpenMenu(""); return; }
    const rect = event.currentTarget.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const needed = Math.max(200, (menuHeight || 120) + 24);
    const shouldFlipUp = spaceBelow < needed && spaceAbove > spaceBelow;

    if (shouldFlipUp) {
      setMenuPosition({
        bottom: Math.max(8, window.innerHeight - rect.top + 4),
        right: Math.max(8, window.innerWidth - rect.right),
        maxHeight: Math.min(560, Math.max(100, spaceAbove - 16)),
      });
    } else {
      setMenuPosition({
        top: Math.max(8, rect.bottom + 4),
        right: Math.max(8, window.innerWidth - rect.right),
        maxHeight: Math.min(560, Math.max(100, spaceBelow - 16)),
      });
    }
    setOpenMenu(menuKey);
  };

  const convertProforma = async (entry, destination) => {
    setOpenMenu("");
    if (destination === "Sale") {
      navigate("/sales/sale-invoices/new", { state: { from: pathname, proformaConversion: entry } });
      return;
    }
    if (destination === "Sale Order") {
      navigate("/sales/sale-order", { state: { from: pathname, proformaConversion: entry } });
      return;
    }
    const updated = { ...entry, status: `Converted to ${destination}`, convertedAt: new Date().toISOString(), conversionType: destination };
    try {
      await transactionsDb.save({ ...updated, transactionType: "proforma", type: "proforma", documentNumber: updated.number, transactionDate: updated.date, partyName: updated.customer, totalAmount: Number(updated.amount || 0), terms: updated.terms || "", notes: updated.description || "", description: updated.description || "" });
      persist(proformas.map((value) => value.id === entry.id ? updated : value));
      toast.success(`Converted to ${destination}.`);
    } catch (error) {
      toast.error(error.message || "Could not save proforma conversion.");
    }
  };

  const openDocument = (entry, printNow = false) => {
    const info = getEffectiveCompanyInfo();
    const rows = (entry.rows || []).map((row, index) => ({
      index: index + 1,
      name: row.item,
      description: row.description,
      qty: row.qty,
      unit: row.unit,
      price: row.price,
      amount: Number(row.qty || 0) * Number(row.price || 0),
    }));
    const html = buildUnifiedDocumentHtml({
      docType: "Proforma Invoice",
      docNumber: entry.number,
      docDate: entry.date,
      partyName: entry.customer || "Cash Sale",
      partyPhone: entry.phone || "",
      billToAddress: entry.billingAddress || "",
      shipToAddress: entry.shippingAddress || "",
      status: entry.status,
      items: rows,
      columns: [
        { label: "#", key: "index", width: "40px" },
        { label: "Item", key: "name" },
        { label: "Description", key: "description" },
        { label: "Qty / Unit", align: "center", render: (r) => `${r.qty || 0} ${r.unit || ""}` },
        { label: "Price / Unit", align: "right", render: (r) => money(r.price) },
        { label: "Amount", align: "right", render: (r) => money(r.amount) },
      ],
      totals: [
        { label: "Total Amount", value: money(entry.amount), isGrand: true },
      ],
      totalAmount: entry.amount,
      terms: entry.terms || info.termsAndConditions,
      notes: entry.description,
      company: info,
      autoPrint: printNow,
    });
    openPrintWindow(html, printNow);
  };

  const runAction = (action, entry) => {
    setOpenMenu("");
    if (action === "View/Edit") setEditor({ mode: "edit", entry });
    else if (action === "Delete") deleteProforma(entry);
    else if (action === "Open PDF") openDocument(entry);
    else if (action === "Preview") setPreview(entry);
    else if (action === "Print") openDocument(entry, true);
  };

  if (editor) return <EstimateEditor documentType="Proforma Invoice" estimate={editor.entry} onClose={() => setEditor(null)} onSave={saveProforma} />;

  return <main className="flex h-full min-h-0 flex-col gap-1 bg-slate-100 p-1 text-slate-800">
    <div className="flex min-h-[68px] flex-wrap items-center justify-between gap-3 bg-white px-5 py-3"><h1 className="flex items-center gap-3 text-xl font-bold text-slate-700">Proforma Invoice <FiChevronDown className="h-5 w-5" /></h1><Button onClick={() => setEditor({ mode: "new" })} className="rounded-lg bg-blue-600 hover:bg-blue-700 px-5 py-2 text-sm font-semibold text-white shadow-xs transition inline-flex items-center gap-1.5 cursor-pointer"><FiPlus className="h-4 w-4" /> Add Proforma</Button></div>

    <Card className="px-5 py-4 shadow-sm"><div className="flex flex-wrap items-center gap-3"><span className="text-sm font-bold">Filter by:</span><label className="flex min-h-10 items-center rounded-full bg-blue-50 px-4 text-sm"><select aria-label="Date preset" value={preset} onChange={(event) => setDatePreset(event.target.value)} className="cursor-pointer bg-transparent font-medium outline-none"><option>This Month</option><option>This Quarter</option><option>This Year</option><option>All Time</option><option>Custom</option></select></label><div className="flex min-h-10 flex-wrap items-center gap-2 rounded-full bg-blue-50 px-4 text-sm"><FiCalendar className="text-slate-500" /><input aria-label="Start date" type="date" value={dateFrom} onChange={(event) => { setPreset("Custom"); setDateFrom(event.target.value); }} className="w-[126px] bg-transparent outline-none" /><span>To</span><input aria-label="End date" type="date" value={dateTo} onChange={(event) => { setPreset("Custom"); setDateTo(event.target.value); }} className="w-[126px] bg-transparent outline-none" /></div></div></Card>

    <Card className="min-h-44 p-5 shadow-sm"><div className="w-full max-w-md rounded-lg border border-violet-200 bg-violet-50/50 p-4"><div className="flex items-start justify-between gap-4"><div><p className="text-base text-slate-500">Total Proformas</p><p className="text-2xl font-bold text-slate-800">{money(totals.amount)}</p></div><span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1 text-xs font-bold text-slate-600">{visible.length} proformas <FiTrendingUp /></span></div><div className="mt-5 flex flex-wrap gap-x-3 gap-y-1 text-sm text-slate-500"><span>Converted: <b className="text-slate-800">{money(totals.converted)}</b></span><span className="text-slate-300">|</span><span>Open: <b className="text-slate-800">{money(totals.open)}</b></span></div></div></Card>

    <Card className="flex min-h-0 flex-1 flex-col shadow-sm"><div className="flex min-h-[68px] flex-wrap items-center justify-between gap-3 px-4 py-3"><h2 className="text-lg font-semibold text-slate-700">Transactions</h2><label className="relative text-slate-500"><FiSearch className="absolute left-3 top-2.5 h-4 w-4" /><input aria-label="Search proforma invoices" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search proformas" className="h-9 w-52 rounded-md border border-slate-300 pl-9 pr-3 text-sm outline-none focus:border-blue-500" /></label></div>
      {visible.length ? <div className="min-h-0 flex-1 overflow-auto"><table className="w-full min-w-[900px] border-collapse text-left text-sm"><thead className="sticky top-0 z-10 bg-slate-50 text-xs font-bold text-slate-500"><tr>{["Date", "Reference no", "Party Name", "Amount", "Balance", "Status", "Actions"].map((heading) => <th key={heading} className="border-y border-slate-200 px-3 py-3">{heading}{heading !== "Actions" && <FiFilter className="ml-2 inline h-3.5 w-3.5" />}</th>)}</tr></thead><tbody>{visible.map((entry) => <tr key={entry.id} className="border-b border-slate-100 odd:bg-white even:bg-slate-50/70 hover:bg-sky-50"><td className="px-3 py-4">{entry.date ? new Date(`${entry.date}T00:00:00`).toLocaleDateString("en-GB") : "—"}</td><td className="px-3 py-4 text-right">{entry.number}</td><td className="px-3 py-4 font-medium">{entry.customer || "Cash Sale"}</td><td className="px-3 py-4 text-right">{money(entry.amount)}</td><td className="px-3 py-4 text-right">{String(entry.status || "Open").startsWith("Converted") ? money(0) : money(entry.amount)}</td><td className={`px-3 py-4 font-medium ${String(entry.status || "").startsWith("Converted") ? "text-emerald-600" : "text-amber-600"}`}>{entry.status || "Open"}</td><td className="px-3 py-3"><div className="relative flex items-center gap-1"><button type="button" onClick={(event) => toggleMenu(`convert:${entry.id}`, event, 120)} aria-expanded={openMenu === `convert:${entry.id}`} className="flex items-center gap-2 rounded px-2 py-1.5 font-medium text-blue-600 hover:bg-blue-50">Convert <FiChevronDown /></button>{openMenu === `convert:${entry.id}` && <><div className="fixed inset-0 z-[90] cursor-default bg-transparent" onClick={() => setOpenMenu("")} /><div style={{ ...(menuPosition.bottom != null ? { bottom: menuPosition.bottom } : { top: menuPosition.top }), right: menuPosition.right, maxHeight: menuPosition.maxHeight }} className="fixed z-[100] w-52 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1.5 shadow-xl"><button type="button" onClick={() => convertProforma(entry, "Sale")} className="block w-full rounded-md px-3 py-2.5 text-left hover:bg-blue-50">Convert to Sale</button><button type="button" onClick={() => convertProforma(entry, "Sale Order")} className="block w-full rounded-md px-3 py-2.5 text-left hover:bg-blue-50">Convert to Sale Order</button></div></>}<button type="button" aria-label="More proforma actions" onClick={(event) => toggleMenu(entry.id, event, 260)} className="rounded p-1.5 text-slate-500 hover:bg-slate-200"><FiMoreVertical /></button>{openMenu === entry.id && <><div className="fixed inset-0 z-[90] cursor-default bg-transparent" onClick={() => setOpenMenu("")} /><div style={{ ...(menuPosition.bottom != null ? { bottom: menuPosition.bottom } : { top: menuPosition.top }), right: menuPosition.right, maxHeight: menuPosition.maxHeight }} className="fixed z-[100] w-48 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1.5 shadow-xl">{["View/Edit", "Delete", "Open PDF", "Preview", "Print"].map((action) => <button key={action} type="button" onClick={() => runAction(action, entry)} className={`block w-full rounded-md px-3 py-2.5 text-left hover:bg-blue-50 ${action === "Delete" ? "text-rose-600" : "text-slate-700"}`}>{action}</button>)}</div></>}</div></td></tr>)}</tbody></table></div> : <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-5 py-8 text-center"><div className="grid h-32 w-32 place-items-center rounded-full bg-blue-100 text-blue-400"><FiCalendar className="h-14 w-14" /></div><h2 className="mt-6 text-lg font-semibold text-slate-800">No Transactions to show</h2><p className="mt-2 text-sm text-slate-400">You haven't added any transactions yet.</p><Button onClick={() => setEditor({ mode: "new" })} className="mt-6 rounded-lg bg-blue-600 hover:bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition inline-flex items-center gap-1.5 cursor-pointer"><FiPlus className="h-4 w-4" /> Add Proforma</Button></div>}
    </Card>
    {preview && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setPreview(null); }}><section className="max-h-[92vh] w-full max-w-5xl overflow-auto rounded-xl bg-white shadow-2xl"><header className="sticky top-0 flex items-center justify-between border-b bg-white px-6 py-4"><h2 className="text-xl font-bold">Proforma Preview</h2><button type="button" onClick={() => setPreview(null)} className="rounded p-2 text-slate-500 hover:bg-slate-100">×</button></header><div className="p-8"><div className="text-center"><h1 className="text-2xl font-bold">{companyInfo.businessName || "Company"}</h1><p className="mt-1 text-sm text-slate-500">Proforma Invoice</p></div><div className="my-8 flex justify-between gap-5 border-y py-5"><div><p className="text-sm text-slate-500">Proforma #</p><p className="font-semibold">{preview.number}</p><p className="mt-3 text-sm text-slate-500">Customer</p><p className="font-semibold">{preview.customer || "Cash Sale"}</p>{preview.phone && <p>{preview.phone}</p>}</div><div className="text-right"><p className="text-sm text-slate-500">Date</p><p className="font-semibold">{preview.date ? new Date(`${preview.date}T00:00:00`).toLocaleDateString("en-GB") : "—"}</p></div></div><div className="overflow-x-auto"><table className="w-full min-w-[600px] text-left text-sm"><thead className="bg-slate-100"><tr>{["#", "Item", "Description", "Qty", "Unit Price", "Amount"].map((heading) => <th key={heading} className="border-b px-3 py-3">{heading}</th>)}</tr></thead><tbody>{(preview.rows || []).map((row, index) => <tr key={row.id || index}><td className="border-b px-3 py-3">{index + 1}</td><td className="border-b px-3 py-3 font-medium">{row.item || "—"}</td><td className="border-b px-3 py-3">{row.description || "—"}</td><td className="border-b px-3 py-3">{row.qty || "—"} {row.unit}</td><td className="border-b px-3 py-3">{money(row.price)}</td><td className="border-b px-3 py-3 text-right">{money(Number(row.qty || 0) * Number(row.price || 0))}</td></tr>)}</tbody></table></div>{preview.terms && <p className="mt-4 whitespace-pre-wrap"><b>Terms &amp; Conditions:</b> {preview.terms}</p>}<p className="mt-6 text-right text-xl font-bold">Total: {money(preview.amount)}</p></div><footer className="sticky bottom-0 flex justify-end gap-3 border-t bg-white px-6 py-4"><Button onClick={() => openDocument(preview)} className="border border-blue-300 text-blue-600">Open PDF</Button><Button onClick={() => openDocument(preview, true)} className="bg-blue-600 text-white">Print</Button><Button onClick={() => setPreview(null)} className="bg-slate-100 text-slate-700">Close</Button></footer></section></div>}
    <ConfirmModal
      isOpen={confirmModal.isOpen}
      title={confirmModal.title}
      message={confirmModal.message}
      confirmText={confirmModal.confirmText}
      confirmColor={confirmModal.confirmColor}
      onConfirm={confirmModal.onConfirm}
      onCancel={() => setConfirmModal((prev) => ({ ...prev, isOpen: false }))}
    />
  </main>;
}
