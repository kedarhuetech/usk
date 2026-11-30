import React, { useCallback, useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { FiChevronDown, FiChevronRight, FiInfo, FiPlus, FiPrinter, FiTrash2 } from "react-icons/fi";
import { balanceSheetRepository } from "../../services/balanceSheetRepository";
import { balanceSheetAccountGroups, calculateBalanceSheet, validateBalanceSheetAccount } from "../../utils/balanceSheetCalculations";
import { toast } from "../../components/Common/Toast.jsx";
import ConfirmModal from "../../components/Common/ConfirmModal.jsx";
import { buildUnifiedDocumentHtml, openPrintWindow } from "../../services/unifiedPrintService.js";

const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const fmt = (value) => `₹ ${Number(value || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const initialForm = () => ({ name: "", group: "currentAsset", openingBalance: "", openingBalanceDate: todayIso(), balanceDirection: "credit" });

function Section({ title, rows, total, expanded, onToggle, editable = false, onEdit, onDelete }) {
  return <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
    <button type="button" onClick={onToggle} className="flex w-full items-center justify-between bg-slate-50 px-4 py-3 text-left font-bold text-slate-800 hover:bg-slate-100">
      <span className="flex items-center gap-2">{expanded ? <FiChevronDown /> : <FiChevronRight />}{title}</span><span>{fmt(total)}</span>
    </button>
    {expanded && <div className="divide-y divide-slate-100">{rows.length ? rows.map((row) => <div key={row.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm text-slate-700"><span>{row.name}</span><span className="flex items-center gap-3"><b className="font-medium tabular-nums">{fmt(row.amount)}</b>{editable && row.account && <><button type="button" onClick={() => onEdit(row)} className="text-xs text-blue-700 hover:underline">Edit</button><button type="button" aria-label={`Delete ${row.name}`} onClick={() => onDelete(row)} className="text-rose-600"><FiTrash2 /></button></>}</span></div>) : <p className="px-5 py-3 text-sm text-slate-500">No recorded balances.</p>}</div>}
    <div className="flex justify-between border-t border-slate-200 px-5 py-3 text-sm font-bold text-slate-900"><span>Total {title}</span><span>{fmt(total)}</span></div>
  </section>;
}

export default function BalanceSheetReport() {
  const [asOfDate, setAsOfDate] = useState(todayIso);
  const [firm, setFirm] = useState("ALL FIRMS");
  const [snapshot, setSnapshot] = useState({ transactions: {}, accounts: [] });
  const [expanded, setExpanded] = useState({ assets: true, nonCurrentAssets: true, liabilities: true, nonCurrentLiabilities: true, equity: true });
  const [form, setForm] = useState(null);
  const [editingId, setEditingId] = useState("");
  const [deleteAccountConfirm, setDeleteAccountConfirm] = useState(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const load = useCallback(async () => { setError(""); try { setSnapshot(await balanceSheetRepository.load()); } catch (e) { setSnapshot({ transactions: {}, accounts: [] }); setError(e.message); } }, []);
  useEffect(() => { load(); }, [load, refresh]);
  useEffect(() => { const update = () => setRefresh((value) => value + 1); window.addEventListener("storage", update); window.addEventListener("ledgerly:business-data-changed", update); return () => { window.removeEventListener("storage", update); window.removeEventListener("ledgerly:business-data-changed", update); }; }, []);
  const firms = useMemo(() => [...new Set(Object.values(snapshot.transactions || {}).flatMap((rows) => Array.isArray(rows) ? rows : []).map((row) => row.firm || row.store || row.firmName || row.storeName || row.form?.firm || row.form?.store || "").filter(Boolean))].sort(), [snapshot]);
  const reportData = useMemo(() => firm === "ALL FIRMS" ? snapshot : ({ ...snapshot, transactions: Object.fromEntries(Object.entries(snapshot.transactions || {}).map(([key, rows]) => [key, Array.isArray(rows) && key !== "items" ? rows.filter((row) => { const rowFirm = row.firm || row.store || row.firmName || row.storeName || row.form?.firm || row.form?.store || ""; return !rowFirm || rowFirm === firm; }) : rows])) }), [snapshot, firm]);
  const report = useMemo(() => calculateBalanceSheet({ ...reportData, asOfDate }), [reportData, asOfDate]);
  const openCreate = () => { setEditingId(""); setForm(initialForm()); setError(""); };
  const openEdit = (account) => { const stored = snapshot.accounts.find((row) => row.id === account.id); setEditingId(account.id); setForm({ name: account.name, group: account.group, openingBalance: String(stored?.openingBalance ?? account.amount), openingBalanceDate: stored?.openingBalanceDate || todayIso(), balanceDirection: stored?.balanceDirection || "credit" }); setError(""); };
  const save = async (event) => { event.preventDefault(); const data = { ...form, id: editingId || crypto.randomUUID(), name: form.name.trim(), openingBalance: Number(form.openingBalance) }; const validation = validateBalanceSheetAccount(data); if (validation) { setError(validation); return; } try { const accounts = await balanceSheetRepository.saveAccount(data); setSnapshot((old) => ({ ...old, accounts })); setForm(null); setError(""); } catch (e) { setError(e.message); } };
  const remove = (account) => { setDeleteAccountConfirm(account); };
  const executeDeleteAccount = async (account) => {
    try {
      const accounts = await balanceSheetRepository.deleteAccount(account.id);
      setSnapshot((old) => ({ ...old, accounts }));
      toast.success(`Account “${account.name}” deleted.`);
    } catch (e) {
      toast.error(e.message || "Could not delete account.");
    } finally {
      setDeleteAccountConfirm(null);
    }
  };
  const exportExcel = () => { const rows = [["Balance Sheet", `As of ${report.asOfDate || asOfDate}`], [], ["ASSETS", "Amount"], ["Current Assets", report.totalCurrentAssets], ...report.assets.map((row) => [row.name, row.amount]), ["Non-Current Assets", report.totalNonCurrentAssets], ...report.nonCurrentAssets.map((row) => [row.name, row.amount]), ["Total Assets", report.totalAssets], [], ["LIABILITIES", "Amount"], ...report.liabilities.map((row) => [row.name, row.amount]), ...report.nonCurrentLiabilities.map((row) => [row.name, row.amount]), ["Total Liabilities", report.totalLiabilities], [], ["OWNER'S EQUITY", "Amount"], ...report.equity.map((row) => [row.name, row.amount]), ["Total Owner's Equity", report.totalEquity], ["Total Liabilities + Equity", report.totalLiabilitiesAndEquity], ["Difference", report.difference], ...report.warnings.map((warning) => ["Data note", warning])]; const book = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Balance Sheet"); XLSX.writeFile(book, `balance-sheet-${report.asOfDate || asOfDate}.xlsx`); };
  const quickDate = (period) => { const d = new Date(); if (period === "Last Month") { const end = new Date(d.getFullYear(), d.getMonth(), 0); setAsOfDate(`${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-${String(end.getDate()).padStart(2, "0")}`); return; } if (period === "This Year") { setAsOfDate(`${d.getFullYear()}-12-31`); return; } setAsOfDate(todayIso()); };
  const handlePrint = () => {
    const assetRows = [
      ...report.assets.map((r) => ({ section: "Current Assets", name: r.name, amount: r.amount })),
      ...report.nonCurrentAssets.map((r) => ({ section: "Non-Current Assets", name: r.name, amount: r.amount })),
    ];
    const liabilityRows = [
      ...report.liabilities.map((r) => ({ section: "Current Liabilities", name: r.name, amount: r.amount })),
      ...report.nonCurrentLiabilities.map((r) => ({ section: "Non-Current Liabilities", name: r.name, amount: r.amount })),
      ...report.equity.map((r) => ({ section: "Owner's Equity", name: r.name, amount: r.amount })),
    ];

    const rows = [
      ...assetRows.map((r, i) => ({ index: i + 1, section: r.section, name: r.name, amount: r.amount })),
      ...liabilityRows.map((r, i) => ({ index: assetRows.length + i + 1, section: r.section, name: r.name, amount: r.amount })),
    ];

    const html = buildUnifiedDocumentHtml({
      title: "Balance Sheet",
      documentNumber: `BS-${(report.asOfDate || asOfDate).replace(/-/g, "")}`,
      date: report.asOfDate || asOfDate,
      status: firm,
      partyName: firm === "ALL FIRMS" ? "All Business Operations" : firm,
      columns: [
        { key: "index", label: "#", align: "center", width: "40px" },
        { key: "section", label: "Classification", align: "left", width: "160px" },
        { key: "name", label: "Account / Particulars", align: "left" },
        { key: "amount", label: "Amount", align: "right", width: "140px", formatMoney: true },
      ],
      rows,
      totals: [
        { label: "Total Current Assets", value: fmt(report.totalCurrentAssets) },
        { label: "Total Non-Current Assets", value: fmt(report.totalNonCurrentAssets) },
        { label: "TOTAL ASSETS", value: fmt(report.totalAssets), isGrand: true },
        { label: "Total Liabilities", value: fmt(report.totalLiabilities) },
        { label: "Total Owner's Equity", value: fmt(report.totalEquity) },
        { label: "TOTAL LIABILITIES + EQUITY", value: fmt(report.totalLiabilitiesAndEquity), isGrand: true },
        ...(report.difference !== 0 ? [{ label: "Difference", value: fmt(report.difference) }] : []),
      ],
      notes: `As of Date: ${report.asOfDate || asOfDate} | Firm: ${firm} | Total Assets: ${fmt(report.totalAssets)}`,
      autoPrint: true,
    });

    openPrintWindow(html, true);
  };

  const toggle = (key) => setExpanded((old) => ({ ...old, [key]: !old[key] }));
  if (error) return <main className="p-6"><div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-5 text-rose-900">Balance Sheet data could not be verified. No totals are shown. {error}<button type="button" onClick={() => void load()} className="ml-3 font-semibold underline">Retry</button></div></main>;
  return <div className="flex h-full w-full flex-col overflow-hidden bg-slate-50 text-[#263b57]">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3"><div><h1 className="text-lg font-bold">Balance Sheet</h1><p className="text-xs text-slate-500">Balances as at the selected date</p></div><div className="flex flex-wrap items-center gap-2"><label className="text-sm text-slate-600">As of <input aria-label="As of date" type="date" value={asOfDate} onChange={(e) => setAsOfDate(e.target.value)} className="rounded-md border border-slate-300 px-2 py-1.5" /></label><select aria-label="Balance Sheet date shortcut" defaultValue="" onChange={(e) => { if (e.target.value) quickDate(e.target.value); e.target.value = ""; }} className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm"><option value="">Quick date</option><option>This Month</option><option>Last Month</option><option>This Year</option><option>All Time</option></select><button type="button" onClick={exportExcel} className="rounded-md border border-slate-300 px-3 py-2 text-sm hover:bg-slate-50">Export Excel</button><button type="button" onClick={handlePrint} className="flex items-center gap-2 rounded-md border border-slate-300 px-3 py-2 text-sm hover:bg-slate-50"><FiPrinter />Print</button></div></header>
    <main className="flex-1 space-y-4 overflow-auto p-4 md:p-6">
      <div className="grid gap-3 sm:grid-cols-3"><div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs uppercase text-slate-500">Total Assets</p><b className="text-lg">{fmt(report.totalAssets)}</b></div><div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs uppercase text-slate-500">Total Liabilities</p><b className="text-lg">{fmt(report.totalLiabilities)}</b></div><div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs uppercase text-slate-500">Owner’s Equity</p><b className="text-lg">{fmt(report.totalEquity)}</b></div></div>
      <Section title="Current Assets" rows={report.assets} total={report.totalCurrentAssets} expanded={expanded.assets} onToggle={() => toggle("assets")} />
      <Section title="Non-Current Assets" rows={report.nonCurrentAssets} total={report.totalNonCurrentAssets} expanded={expanded.nonCurrentAssets} onToggle={() => toggle("nonCurrentAssets")} editable onEdit={openEdit} onDelete={remove} />
      <Section title="Current Liabilities" rows={report.liabilities} total={report.totalCurrentLiabilities} expanded={expanded.liabilities} onToggle={() => toggle("liabilities")} editable onEdit={openEdit} onDelete={remove} />
      <Section title="Non-Current Liabilities" rows={report.nonCurrentLiabilities} total={report.totalNonCurrentLiabilities} expanded={expanded.nonCurrentLiabilities} onToggle={() => toggle("nonCurrentLiabilities")} editable onEdit={openEdit} onDelete={remove} />
      <Section title="Owner’s Equity" rows={report.equity} total={report.totalEquity} expanded={expanded.equity} onToggle={() => toggle("equity")} editable onEdit={openEdit} onDelete={remove} />
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4"><div><b>Total Liabilities + Owner’s Equity</b><div className="text-lg font-bold">{fmt(report.totalLiabilitiesAndEquity)}</div></div><div className={`rounded-lg px-4 py-2 text-sm font-semibold ${report.reconciles ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-800"}`}>{report.reconciles ? "Reconciled" : `Difference: ${fmt(report.difference)}`}</div><button type="button" onClick={openCreate} className="flex items-center gap-2 rounded-md bg-blue-700 px-3 py-2 text-sm font-semibold text-white hover:bg-blue-800"><FiPlus />Add account / opening balance</button></div>
      <p className="text-xs text-slate-500">Stock is valued at each item’s recorded purchase price multiplied by current recorded stock quantity. This report uses invoice outstanding amounts and recorded cash movements; account openings are included on or before the selected date. Missing cost and capital data are called out above.</p>
      <details className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50">
          <span className="flex items-center gap-2"><FiInfo className="text-slate-400" />Data notes &amp; report coverage <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500">{report.warnings.length}</span></span>
          <FiChevronDown className="text-slate-400" />
        </summary>
        <ul className="divide-y divide-slate-100 border-t border-slate-100 bg-slate-50/60 px-4">
          {report.warnings.map((warning) => <li key={warning} className="flex gap-3 py-3 text-sm leading-6 text-slate-600"><span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />{warning}</li>)}
        </ul>
      </details>
    </main>
    {form && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"><form onSubmit={save} className="w-full max-w-md space-y-4 rounded-xl bg-white p-5 shadow-xl"><div><h2 className="text-lg font-bold">{editingId ? "Edit account" : "Add account / opening balance"}</h2><p className="text-sm text-slate-500">Opening balances are effective from the date entered.</p></div><label className="block text-sm">Account name<input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2" /></label><label className="block text-sm">Account type<select value={form.group} onChange={(e) => setForm({ ...form, group: e.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2">{balanceSheetAccountGroups.map((group) => <option key={group.value} value={group.value}>{group.label}</option>)}</select></label>{form.group === "equity" && <label className="block text-sm">Balance side<select value={form.balanceDirection} onChange={(e) => setForm({ ...form, balanceDirection: e.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2"><option value="credit">Credit balance (capital / earnings)</option><option value="debit">Debit balance (drawings)</option></select></label>}<label className="block text-sm">Opening balance<input type="number" min="0" step="0.01" value={form.openingBalance} onChange={(e) => setForm({ ...form, openingBalance: e.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2" /></label><label className="block text-sm">Balance date<input type="date" value={form.openingBalanceDate} onChange={(e) => setForm({ ...form, openingBalanceDate: e.target.value })} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2" /></label>{error && <p role="alert" className="text-sm text-rose-700">{error}</p>}<div className="flex justify-end gap-2"><button type="button" onClick={() => { setForm(null); setError(""); }} className="rounded-md border border-slate-300 px-4 py-2 text-sm">Cancel</button><button type="submit" className="rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white">Save account</button></div></form></div>}
    {deleteAccountConfirm && (
      <ConfirmModal
        isOpen={Boolean(deleteAccountConfirm)}
        title="Delete Account"
        message={`Delete account “${deleteAccountConfirm.name}”? This action cannot be undone.`}
        confirmText="Delete"
        cancelText="Cancel"
        danger={true}
        onConfirm={() => void executeDeleteAccount(deleteAccountConfirm)}
        onCancel={() => setDeleteAccountConfirm(null)}
      />
    )}
  </div>;
}
