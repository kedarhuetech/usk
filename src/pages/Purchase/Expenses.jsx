import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { FiCalendar, FiChevronDown, FiFilter, FiMoreVertical, FiPlus, FiPrinter, FiSearch, FiSettings, FiX } from "react-icons/fi";
import Button from "../../components/Common/Button";
import Card from "../../components/Common/Card";
import {
  buildUnifiedDocumentHtml,
  openPrintWindow,
} from "../../services/unifiedPrintService.js";
import { toast, ConfirmModal } from "../../components/Common/Toast.jsx";
import { notifyBusinessDataChanged } from "../../services/businessDataChanged.js";
import { listBankAccounts } from "../../services/bankAccounts.js";
import { expenseCategoriesDb, expenseItemsDb, transactionsDb } from "../../services/databaseRepository.js";
import { isDatabaseMode } from "../../services/dataStorageConfig.js";
import { resolveExpenseAmount } from "../../utils/expenseCalculations.js";

const RECORDS_KEY = "ledgerly:expenses.v1";
const CATEGORIES_KEY = "ledgerly:expenseCategories.v1";
const EXPENSE_ITEMS_KEY = "ledgerly:expenseItems.v1";
const DEFAULT_CATEGORIES = ["Petrol", "Rent", "Salary", "Tea", "Transport"];
const money = (value) => `₹ ${Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = (value) => value ? new Date(`${value}T00:00:00`).toLocaleDateString("en-GB") : "—";
const makeRow = () => ({ id: crypto.randomUUID(), item: "", hsn: "", description: "", qty: "", price: "", discount: "", tax: "" });
const makePayment = () => ({ id: crypto.randomUUID(), type: "Cash", amount: "" });

function normalizeExpense(item) {
  const rows = (item.rows || item.items || []).map((r) => ({
    id: r.id || crypto.randomUUID(),
    item: r.item || r.itemName || r.item_name || r.name || "Expense Item",
    hsn: r.hsn || r.hsnCode || r.hsn_code || r.sac || r.sacCode || r.sac_code || "",
    description: r.description || "",
    qty: Number(r.qty ?? r.quantity ?? 1),
    price: Number(r.price ?? r.unitPrice ?? r.unit_price ?? r.rate ?? 0),
    discount: Number(r.discount ?? r.discountPercent ?? r.discount_percent ?? 0),
    tax: r.tax !== undefined && r.tax !== null ? String(r.tax) : (r.tax_rate !== undefined ? String(r.tax_rate) : ""),
  }));
  const amount = resolveExpenseAmount({ ...item, rows });
  const payments = Array.isArray(item.payments) ? item.payments : [];
  const paymentTotal = payments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
  const explicitPaid = item.paid ?? item.paidAmount ?? item.paid_amount;
  const explicitPaidValue = Number(explicitPaid || 0);
  const paidValue = explicitPaidValue > 0 ? explicitPaidValue : paymentTotal;
  const paid = paidValue > 0 ? paidValue : (String(item.status || "").toLowerCase() === "paid" ? amount : 0);

  return {
    ...item,
    id: item.id,
    number: item.documentNumber || item.number || "",
    category: item.category || item.notes || "General",
    party: item.party || item.partyName || "",
    date: item.date || item.transactionDate || (item.createdAt ? item.createdAt.slice(0, 10) : today()),
    amount,
    paid,
    status: item.status || "Paid",
    gst: Boolean(item.gst),
    rows,
    payments: payments.length ? payments : [{ id: crypto.randomUUID(), type: item.paymentMode || item.paymentType || "Cash", amount: paid }],
    history: item.history || [],
  };
}

function extractName(val) {
  if (typeof val === "string") return val.trim();
  if (val && typeof val === "object") {
    return String(val.categoryName || val.name || val.item || val.title || "").trim();
  }
  return "";
}

function dedupeNames(arr) {
  const seen = new Set();
  const result = [];
  for (const item of (arr || [])) {
    const name = extractName(item);
    const lower = name.toLowerCase();
    if (name && !seen.has(lower)) {
      seen.add(lower);
      result.push(name);
    }
  }
  return result;
}

function read(key, fallback) {
  try {
    const data = JSON.parse(localStorage.getItem(key) || "null");
    if (key === RECORDS_KEY && Array.isArray(data)) return data.map(normalizeExpense);
    if (key === CATEGORIES_KEY && Array.isArray(data)) {
      const normalized = dedupeNames(data);
      return normalized.length > 0 ? normalized : fallback;
    }
    return data ?? fallback;
  } catch {
    return fallback;
  }
}
const rowAmount = (row, gst) => { const base = (Number(row.qty) || 0) * (Number(row.price) || 0); const discounted = base - base * (Number(row.discount) || 0) / 100; return discounted + (gst ? discounted * (Number(row.tax) || 0) / 100 : 0); };
const blankEntry = (number) => ({ id: crypto.randomUUID(), number: String(number), date: today(), category: "", party: "", gst: false, rows: [makeRow(), makeRow()], payments: [makePayment()], roundOff: true, description: "", status: "Paid", history: [] });

function ExpenseDocument({ entry, onClose }) {
  const amount = entry.rows.reduce((sum, row) => sum + rowAmount(row, entry.gst), 0);
  const rows = entry.rows.map((row) => ({
    item: row.item || "Expense Item",
    qty: row.qty || 1,
    price: row.price || 0,
    tax: entry.gst && row.tax ? `${row.tax}%` : "—",
    amount: rowAmount(row, entry.gst),
  }));

  const html = buildUnifiedDocumentHtml({
    title: "Expense Voucher",
    documentNumber: entry.number,
    date: fmtDate(entry.date),
    status: entry.status || "Paid",
    partyName: entry.party || entry.category || "General Expense",
    columns: [
      { key: "index", label: "#", align: "center", width: "40px" },
      { key: "item", label: "Expense Item / Category", align: "left" },
      { key: "qty", label: "Qty", align: "center", width: "60px" },
      { key: "price", label: "Rate", align: "right", width: "100px", formatMoney: true },
      { key: "tax", label: "Tax", align: "center", width: "70px" },
      { key: "amount", label: "Amount", align: "right", width: "120px", formatMoney: true },
    ],
    rows,
    totals: {
      subtotal: amount,
      total: amount,
      received: entry.status === "Paid" ? amount : 0,
      balance: entry.status === "Paid" ? 0 : amount,
    },
    notes: entry.description ? `Category: ${entry.category || "—"} | ${entry.description}` : `Category: ${entry.category || "—"}`,
  });

  return (
    <div className="fixed inset-0 z-[140] flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={onClose}>
      <div className="flex h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b px-6 py-4">
          <h2 className="text-xl font-semibold">Expense Preview</h2>
          <button onClick={onClose} aria-label="Close preview"><FiX className="h-6 w-6" /></button>
        </div>
        <iframe title="Expense preview" className="min-h-0 flex-1 border-0" srcDoc={html} />
        <div className="flex justify-end gap-3 border-t p-4 bg-slate-50">
          <Button onClick={() => openPrintWindow(html, false)} className="border border-slate-300 bg-white text-slate-700 hover:bg-slate-100">
            Open in New Window
          </Button>
          <Button onClick={() => openPrintWindow(html, true)} className="bg-blue-600 text-white hover:bg-blue-700">
            Print / Save PDF
          </Button>
          <Button onClick={onClose} className="rounded-lg bg-slate-200 px-5 text-slate-700 hover:bg-slate-300">
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}

export default function Expenses() {
  const navigate = useNavigate();
  const location = useLocation();
  const [records, setRecords] = useState(() => read(RECORDS_KEY, []));
  const [categories, setCategories] = useState(() => dedupeNames(read(CATEGORIES_KEY, DEFAULT_CATEGORIES)));
  const [tab, setTab] = useState("Category");
  const [selected, setSelected] = useState("");
  const [leftSearch, setLeftSearch] = useState("");
  const [search, setSearch] = useState("");
  const [editor, setEditor] = useState(null);
  const [categoryModal, setCategoryModal] = useState(false);
  const [itemModal, setItemModal] = useState(null);
  const [itemSearch, setItemSearch] = useState("");
  const [bankAccounts, setBankAccounts] = useState([]);

  useEffect(() => {
    try {
      const bList = listBankAccounts();
      if (Array.isArray(bList)) setBankAccounts(bList);
    } catch {}
  }, []);

  const [expenseItems, setExpenseItems] = useState(() => read(EXPENSE_ITEMS_KEY, []));
  const [categoryName, setCategoryName] = useState("");
  const [menuId, setMenuId] = useState("");
  const [menuPosition, setMenuPosition] = useState({ top: 0, right: 8 });
  const [historyEntry, setHistoryEntry] = useState(null);
  const [previewEntry, setPreviewEntry] = useState(null);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [confirmModal, setConfirmModal] = useState({
    isOpen: false,
    title: "",
    message: "",
    confirmText: "Confirm",
    confirmColor: "red",
    onConfirm: null,
  });
  const saveRecords = (next) => { setRecords(next); localStorage.setItem(RECORDS_KEY, JSON.stringify(next)); notifyBusinessDataChanged(); };
  const saveCategories = (next) => { const deduped = dedupeNames(next); setCategories(deduped); localStorage.setItem(CATEGORIES_KEY, JSON.stringify(deduped)); notifyBusinessDataChanged(); };
  const startNew = () => setEditor({ mode: "new", entry: blankEntry(records.length + 1) });
  const entriesFor = (name) => {
    const target = String(name || "").trim().toLowerCase();
    return records.filter(record => {
      if (tab === "Category") {
        return String(record.category || "").trim().toLowerCase() === target;
      }
      return (record.rows || []).some(row => String(row.item || "").trim().toLowerCase() === target);
    });
  };
  const items = useMemo(() => {
    const set = new Set();
    records.forEach(rec => (rec.rows || []).forEach(r => {
      const itemStr = extractName(r.item);
      if (itemStr) set.add(itemStr);
    }));
    expenseItems.forEach(exp => {
      const itemStr = extractName(exp.item);
      if (itemStr) set.add(itemStr);
    });
    return [...set];
  }, [records, expenseItems]);
  const names = useMemo(() => {
    const raw = tab === "Category" ? categories : items;
    return dedupeNames(raw);
  }, [tab, categories, items]);
  const shownNames = useMemo(() => {
    const q = String(leftSearch || "").trim().toLowerCase();
    if (!q) return names;
    return names.filter(name => String(name || "").toLowerCase().includes(q));
  }, [names, leftSearch]);
  const activeName = selected || shownNames[0] || "";
  const selectedRecords = entriesFor(activeName);
  const visible = selectedRecords.filter(record => {
    if (dateFrom && record.date < dateFrom) return false;
    if (dateTo && record.date > dateTo) return false;
    const q = String(search || "").trim().toLowerCase();
    if (!q) return true;
    const rowsText = (record.rows || []).map(row => row.item || "").join(" ");
    return `${record.number || ""} ${record.category || ""} ${record.party || ""} ${rowsText}`.toLowerCase().includes(q);
  });

  const availableExpenseItems = useMemo(() => {
    const map = new Map();

    // 1. All items from historical expense transactions in this business
    for (const rec of (records || [])) {
      for (const row of (rec.rows || [])) {
        const name = String(row.item || row.name || row.itemName || "").trim();
        if (!name) continue;
        const lower = name.toLowerCase();
        map.set(lower, {
          item: name,
          description: row.description || "",
          price: row.price !== undefined && row.price !== "" ? row.price : "",
          tax: row.tax !== undefined && row.tax !== "" ? row.tax : "",
          hsn: row.hsn || row.hsn_code || row.hsnCode || row.sac || row.sac_code || "",
          category: rec.category || "Expenses",
        });
      }
    }

    // 2. Dedicated Expense Items from MySQL expense_items and localStorage
    for (const exp of (expenseItems || [])) {
      const name = String(exp.item || exp.name || exp.itemName || "").trim();
      if (!name) continue;
      const lower = name.toLowerCase();
      const existing = map.get(lower);
      map.set(lower, {
        item: name,
        description: exp.description || existing?.description || "",
        price: exp.price !== undefined && exp.price !== "" ? exp.price : (existing?.price || ""),
        tax: exp.tax !== undefined && exp.tax !== "" ? exp.tax : (existing?.tax || ""),
        hsn: exp.hsn || exp.hsn_code || exp.hsnCode || exp.sac || exp.sac_code || existing?.hsn || "",
        category: exp.category || existing?.category || "Expenses",
      });
    }

    return Array.from(map.values()).sort((a, b) => a.item.localeCompare(b.item));
  }, [records, expenseItems]);

  const activeItemObj = useMemo(() => {
    if (tab !== "Items" || !activeName) return null;
    const target = String(activeName || "").trim().toLowerCase();
    return availableExpenseItems.find(i => i.item.trim().toLowerCase() === target) || null;
  }, [tab, activeName, availableExpenseItems]);

  const openAddItemModal = () => {
    setItemSearch("");
    setItemModal({
      mode: "form",
      rowId: null,
      draft: { item: "", hsn: "", description: "", price: "", tax: "", category: "Expenses" }
    });
  };

  const filteredExpenseItems = useMemo(() => {
    const query = itemSearch.trim().toLowerCase();
    if (!query) return availableExpenseItems;
    return availableExpenseItems.filter(item =>
      String(item.item || "").toLowerCase().includes(query) ||
      (item.category && String(item.category).toLowerCase().includes(query)) ||
      (item.hsn && String(item.hsn).toLowerCase().includes(query)) ||
      (item.description && String(item.description).toLowerCase().includes(query))
    );
  }, [availableExpenseItems, itemSearch]);
  const summary = useMemo(() => {
    const target = String(activeName || "").trim().toLowerCase();
    const sel = records.filter(record =>
      tab === "Category"
        ? String(record.category || "").trim().toLowerCase() === target
        : (record.rows || []).some(row => String(row.item || "").trim().toLowerCase() === target)
    );
    return sel.reduce((acc, record) => {
      const total = Number(record.amount ?? (record.rows || []).reduce((sum, row) => sum + rowAmount(row, record.gst), 0));
      const enteredPayments = (record.payments || []).reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);
      const paid = Number(record.paid ?? (enteredPayments || (record.status === "Paid" ? total : 0)));
      acc.total += total;
      acc.balance += Math.max(0, total - paid);
      return acc;
    }, { total: 0, balance: 0 });
  }, [records, tab, activeName]);
  const editEntry = (entry) => {
    const norm = normalizeExpense(entry);
    setEditor({
      mode: "edit",
      entry: {
        ...norm,
        rows: (norm.rows || []).map(row => ({ ...row })),
        payments: (norm.payments || []).map(payment => ({ ...payment }))
      }
    });
    setMenuId("");
  };

  useEffect(() => {
    let isMounted = true;
    async function fetchExpenses() {
      try {
        const list = await transactionsDb.listByType("expense", { throwOnError: true });
        if (isMounted && Array.isArray(list)) {
          const normalized = list.map(normalizeExpense);
          setRecords(normalized);
          localStorage.setItem(RECORDS_KEY, JSON.stringify(normalized));
        }
      } catch (error) {
        if (isMounted) toast.error(error.message || "Could not load expenses from the database.");
      }
    }
    async function fetchCategories() {
      try {
        if (isDatabaseMode()) {
          const catRes = await expenseCategoriesDb.getAll();
          const list = Array.isArray(catRes) ? catRes : (catRes?.data || []);
          if (isMounted && list.length > 0) {
            const catNames = dedupeNames(list);
            if (catNames.length > 0) {
              setCategories(catNames);
              localStorage.setItem(CATEGORIES_KEY, JSON.stringify(catNames));
            }
          }
        }
      } catch (err) {
        console.warn("[Expenses] Failed to fetch categories from DB:", err);
      }
    }
    async function fetchExpenseItems() {
      try {
        const list = await expenseItemsDb.getAll();
        if (isMounted && Array.isArray(list)) {
          const normalized = list.map((item) => {
            const name = String(item?.item || item?.name || item?.itemName || "").trim();
            const hsn = item.hsn || item.hsn_code || item.hsnCode || item.sac || item.sac_code || "";
            return { ...item, item: name, hsn, tax: item.tax != null ? String(item.tax) : (item.taxRate != null ? String(item.taxRate) : "") };
          }).filter((item) => item.item);
          setExpenseItems(normalized);
          localStorage.setItem(EXPENSE_ITEMS_KEY, JSON.stringify(normalized));
        }
      } catch (err) {
        console.warn("[Expenses] Failed to fetch expense items from DB:", err);
      }
    }
    fetchExpenses();
    fetchCategories();
    fetchExpenseItems();
    const onDataChanged = () => {
      fetchExpenses();
      fetchCategories();
      fetchExpenseItems();
    };
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("ledgerly:business-data-changed", onDataChanged);
      return () => {
        isMounted = false;
        window.removeEventListener("ledgerly:business-data-changed", onDataChanged);
      };
    }
  }, []);

  useEffect(() => {
    if (location.state?.editExpense || location.state?.editInvoice) {
      editEntry(location.state.editExpense || location.state.editInvoice);
    }
  }, [location.state]);

  const updateEntry = (key, value) => setEditor(current => ({ ...current, entry: { ...current.entry, [key]: value } }));
  const updateRow = (id, key, value) => updateEntry("rows", editor.entry.rows.map(row => row.id === id ? { ...row, [key]: value } : row));
  const updatePayment = (id, key, value) => updateEntry("payments", editor.entry.payments.map(payment => payment.id === id ? { ...payment, [key]: value } : payment));
  const total = editor?.entry.rows.reduce((sum, row) => sum + rowAmount(row, editor.entry.gst), 0) || 0;
  const enteredPayments = editor?.entry.payments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0) || 0;
  const paid = editor ? (enteredPayments || total) : 0;
  const persistEditor = async () => {
    const entry = editor.entry;
    if (!entry.category) { toast.error("Choose an expense category first."); return; }
    for (const p of (entry.payments || [])) {
      if (["Bank Transfer", "Cheque", "UPI", "Card"].includes(p.type)) {
        if (!p.bankAccountId && bankAccounts.length > 0) {
          toast.error(`Please select a bank account for ${p.type} payment.`);
          return;
        }
      }
    }
    let validRows = entry.rows.filter(row => row.item.trim());
    if (!validRows.length && entry.category) {
      // Auto-create item row with clean.category so direct category cash expenses save without requiring modal item setup
      const defaultPrice = total > 0 ? total : Number(entry.amount || entry.payments?.[0]?.amount || 0);
      validRows = [{
        id: crypto.randomUUID(),
        item: entry.category,
        description: entry.note || entry.category,
        qty: "1",
        price: String(defaultPrice || "0"),
        tax: entry.tax || "",
        discount: "0"
      }];
    }
    const calculatedTotal = validRows.reduce((sum, row) => sum + rowAmount(row, entry.gst), 0) || total;
    const finalPaid = enteredPayments || calculatedTotal;

    // Calculate total taxAmount for ITC reporting
    const calculatedTaxAmount = validRows.reduce((sum, r) => {
      const base = (Number(r.qty) || 0) * (Number(r.price) || 0);
      const net = Math.max(0, base - (base * (Number(r.discount) || 0)) / 100);
      return sum + (entry.gst && r.tax ? (net * Number(r.tax)) / 100 : 0);
    }, 0);

    const clean = {
      ...entry,
      rows: validRows,
      amount: calculatedTotal,
      paid: finalPaid,
      taxAmount: calculatedTaxAmount,
      status: finalPaid >= calculatedTotal ? "Paid" : "Unpaid",
      history: [...(entry.history || []), { action: editor.mode === "new" ? "Created expense" : "Updated expense", at: new Date().toISOString() }]
    };
    if (!clean.rows.length) { toast.error("Add at least one expense item or amount."); return; }

    try {
      // Save directly to MySQL transactions table
      await transactionsDb.save({
        ...clean,
        transactionType: "expense",
        type: "expense",
        documentNumber: clean.number,
        transactionDate: clean.date,
        partyName: clean.party || clean.category,
        totalAmount: Number(clean.amount || 0),
        paidAmount: Number(clean.paid || 0),
        balanceAmount: Math.max(0, Number(clean.amount || 0) - Number(clean.paid || 0)),
        notes: clean.category
          ? `Category: ${clean.category}${clean.description ? ` | ${clean.description}` : ""}`
          : clean.description || "",
        description: clean.description || clean.notes || clean.category || "",
        paymentMode: clean.paymentType || "Cash",
        paymentType: clean.paymentType || "Cash",
        items: (clean.rows || []).map((r) => ({
          itemName: r.item,
          description: r.description,
          quantity: Number(r.qty || 1),
          unitPrice: Number(r.price || 0),
          discountPercent: Number(r.discount || 0),
          taxPercent: Number(r.tax || 0),
          hsnCode: r.hsn || "",
          hsn_code: r.hsn || "",
          sac: r.hsn || "",
          totalAmount: rowAmount(r, clean.gst),
        })),
      });

      if (isDatabaseMode() && clean.category) {
        try {
          await expenseCategoriesDb.save({ categoryName: clean.category, expenseType: "indirect" });
        } catch (error) {
          console.error("[Expenses] Expense saved, but category sync failed:", error);
          toast.error("Expense saved, but its category could not be synced to the database.");
        }
      }

      // Also remember new row items in expenseItems cache
      const newItemsToStore = clean.rows.map(r => ({
        item: r.item.trim(),
        description: r.description || "",
        price: r.price || "",
        tax: r.tax || "",
        hsn: r.hsn || "",
        category: clean.category || "Expenses",
      }));
      setExpenseItems(prev => {
        const map = new Map((prev || []).map(i => [String(i?.item || "").toLowerCase(), i]));
        for (const ni of newItemsToStore) {
          const key = String(ni.item || "").toLowerCase();
          if (key && !map.has(key)) {
            map.set(key, ni);
          }
        }
        const combined = Array.from(map.values());
        localStorage.setItem(EXPENSE_ITEMS_KEY, JSON.stringify(combined));
        return combined;
      });

      if (isDatabaseMode()) {
        for (const ni of newItemsToStore) {
          try {
            await expenseItemsDb.save(ni);
          } catch (error) {
            console.error("[Expenses] Expense saved, but item sync failed:", error);
            toast.error(`Expense saved, but item “${ni.item}” could not be synced to the database.`);
          }
        }
      }

      saveRecords(editor.mode === "new" ? [clean, ...records] : records.map(record => record.id === clean.id ? clean : record));
      toast.success(editor.mode === "new" ? "Expense created." : "Expense updated.");
      setSelected(clean.category);
      setTab("Category");
      setEditor(null);
    } catch (err) {
      toast.error(err.message || "Failed to persist expense.");
    }
  };
  const remove = (entry) => {
    setConfirmModal({
      isOpen: true,
      title: "Delete Expense",
      message: `Delete expense ${entry.number}?`,
      confirmText: "Delete",
      confirmColor: "red",
      onConfirm: async () => {
        try {
          await transactionsDb.remove(entry.id);
          saveRecords(records.filter(record => record.id !== entry.id));
          setConfirmModal((prev) => ({ ...prev, isOpen: false }));
          toast.success(`Expense ${entry.number} deleted.`);
        } catch (error) {
          toast.error(error.message || `Could not delete expense ${entry.number}.`);
        }
      },
    });
    setMenuId("");
  };
  const saveExpenseItem = async () => {
    const draft = itemModal?.draft;
    if (!draft?.item?.trim()) { toast.error("Enter an item name first."); return; }
    const trimmedItem = draft.item.trim();
    const hsnValue = String(draft.hsn || "").trim();

    const newItemObj = {
      item: trimmedItem,
      hsn: hsnValue,
      description: draft.description || "",
      price: draft.price !== undefined && draft.price !== "" ? draft.price : "",
      tax: draft.tax !== undefined && draft.tax !== "" ? draft.tax : "",
      category: draft.category || "Expenses",
    };

    try {
      if (isDatabaseMode()) {
        await expenseItemsDb.save({
          item: trimmedItem,
          price: Number(draft.price) || 0,
          tax: String(draft.tax || ""),
          hsn: hsnValue,
          description: draft.description || "",
          category: draft.category || "Expenses",
        });
      }
    } catch (err) {
      toast.error(err.message || "Could not save expense item to the database.");
      return;
    }

    const nextItems = [newItemObj, ...expenseItems.filter(item => String(item?.item || "").toLowerCase() !== trimmedItem.toLowerCase())];
    setExpenseItems(nextItems);
    localStorage.setItem(EXPENSE_ITEMS_KEY, JSON.stringify(nextItems));
    if (itemModal?.rowId && editor) {
      setEditor(current => (current ? {
        ...current,
        entry: {
          ...current.entry,
          rows: current.entry.rows.map(row => row.id === itemModal.rowId ? {
            ...row, ...draft, item: trimmedItem, hsn: hsnValue,
            price: draft.price !== undefined && draft.price !== "" ? draft.price : row.price,
            tax: draft.tax !== undefined && draft.tax !== "" ? draft.tax : row.tax,
          } : row),
        },
      } : null));
    }

    if (tab === "Items") {
      setSelected(trimmedItem);
    }

    toast.success("Expense item saved.");
    setItemModal(null);
  };
  const addCategory = async () => {
    const name = categoryName.trim();
    if (!name) return;
    if (categories.some(value => extractName(value).toLowerCase() === name.toLowerCase())) {
      toast.error("This category already exists.");
      return;
    }
    if (isDatabaseMode()) {
      try {
        await expenseCategoriesDb.save({ categoryName: name, expenseType: "indirect" });
      } catch (dbErr) {
        toast.error(dbErr.message || "Could not save the expense category to the database.");
        return;
      }
    }
    const updated = dedupeNames([...categories, name]);
    saveCategories(updated);
    updateEntry("category", name);
    setSelected(name);
    setCategoryName("");
    setCategoryModal(false);
    toast.success(`Category "${name}" added.`);
  };
  const currentRows = editor?.entry.rows || [];

  return <main className="flex h-full min-h-0 flex-col gap-1.5 bg-slate-100 p-1.5 text-slate-700">
    <header className="flex min-h-[68px] items-center justify-between bg-white px-5"><h1 className="text-2xl font-bold">Expenses</h1><div className="flex items-center gap-3"><button type="button" title="Settings" aria-label="Settings" onClick={() => navigate("/settings?tab=transaction")} className="rounded-full p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800 transition cursor-pointer"><FiSettings className="h-5 w-5" /></button><Button onClick={tab === "Items" ? openAddItemModal : startNew} className="rounded-lg bg-blue-600 hover:bg-blue-700 px-5 py-2 text-sm font-semibold text-white shadow-xs transition inline-flex items-center gap-1.5 cursor-pointer"><FiPlus className="h-4 w-4" /> {tab === "Items" ? "Add Item" : "Add Expense"}</Button></div></header>
    <div className="flex min-h-[52px] bg-white">{["Category", "Items"].map(value => <button key={value} onClick={() => { setTab(value); setSelected(""); setLeftSearch(""); }} className={`flex-1 border-b-[3px] text-sm font-bold uppercase ${tab === value ? "border-sky-500 text-slate-700" : "border-transparent text-slate-400"}`}>{value}</button>)}</div>
    {records.length === 0 ? <Card className="flex min-h-0 flex-1 flex-col items-center justify-center text-center"><div className="grid h-44 w-44 place-items-center rounded-full bg-slate-50 text-slate-400"><span className="text-7xl">₹</span></div><h2 className="mt-8 text-xl font-medium">Add your 1st Expense</h2><p className="mt-5 text-slate-400">Record your business expenses &amp; know your real profits.</p><Button onClick={tab === "Items" ? openAddItemModal : startNew} className="mt-16 min-w-[320px] rounded-lg bg-blue-600 hover:bg-blue-700 px-8 py-3 text-base font-semibold text-white shadow-xs inline-flex items-center justify-center gap-2 cursor-pointer"><FiPlus className="h-5 w-5" /> {tab === "Items" ? "Add Item" : "Add Expense"}</Button></Card> : <section className="flex min-h-0 flex-1 gap-1.5">
      <Card className="flex w-[min(27vw,380px)] min-w-[290px] flex-col overflow-hidden"><div className="flex min-h-[100px] items-center justify-between gap-3 px-4"><button aria-label="Search categories" onClick={() => document.getElementById("expense-left-search")?.focus()} className="rounded-full bg-slate-100 p-3"><FiSearch className="h-5 w-5" /></button><input id="expense-left-search" value={leftSearch} onChange={event => setLeftSearch(event.target.value)} placeholder={`Search ${tab.toLowerCase()}s`} className="min-w-0 flex-1 rounded-md border border-slate-200 px-3 py-2 outline-none focus:border-blue-500"/><Button onClick={tab === "Items" ? openAddItemModal : startNew} className="shrink-0 rounded-lg bg-blue-600 hover:bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white inline-flex items-center gap-1 cursor-pointer"><FiPlus className="h-3.5 w-3.5" /> {tab === "Items" ? "Add Item" : "Add Expense"}</Button></div><div className="grid grid-cols-[1fr_auto] bg-slate-50 px-4 py-4 text-sm font-bold uppercase text-slate-500"><span>{tab}</span><span>Amount</span></div><div className="min-h-0 flex-1 overflow-y-auto">{shownNames.map(name => { const amount = entriesFor(name).reduce((sum, record) => sum + record.rows.reduce((rowSum, row) => rowSum + rowAmount(row, record.gst), 0), 0); const itmInfo = tab === "Items" ? availableExpenseItems.find(i => i.item.toLowerCase() === name.toLowerCase()) : null; return <button key={name} onClick={() => setSelected(name)} className={`flex w-full items-center justify-between px-4 py-3.5 text-left ${activeName === name ? "bg-sky-100 font-semibold" : "hover:bg-slate-50"}`}><div><span className="block text-slate-800">{name}</span>{tab === "Items" && itmInfo?.hsn && <span className="block text-xs text-slate-400 font-normal">HSN/SAC: {itmInfo.hsn}</span>}</div><span className="text-emerald-600">{money(amount)}</span></button>; })}{!shownNames.length && <p className="p-6 text-center text-slate-400">No {tab.toLowerCase()}s found</p>}</div></Card>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5"><Card className="flex min-h-[118px] items-center justify-between px-5 py-4 shadow-md"><div><h2 className="text-lg font-bold uppercase">{activeName || tab}</h2><div className="mt-2 flex items-center gap-2 text-sm text-slate-500"><span>{tab === "Category" ? "Expense Category" : "Expense Item"}</span>{tab === "Items" && activeItemObj?.hsn && <span className="rounded bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-700 border border-sky-200">HSN/SAC: {activeItemObj.hsn}</span>}{tab === "Items" && activeItemObj?.tax && <span className="rounded bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">GST: {activeItemObj.tax}%</span>}</div></div><div className="space-y-2 text-right"><p>Total: <span className="text-rose-500">{money(summary.total)}</span></p><p>Balance: <span className="text-rose-500">{money(summary.balance)}</span></p></div></Card><Card className="flex min-h-0 flex-1 flex-col overflow-hidden"><div className="flex min-h-[86px] items-center justify-between gap-4 px-4"><div className="relative"><FiSearch className="absolute left-3 top-3 text-slate-400"/><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search expenses" className="h-11 w-64 rounded border border-slate-300 pl-10 pr-3 outline-none focus:border-blue-500"/></div><h2 className="mr-auto text-lg font-semibold">Transactions</h2><div className="flex gap-2"><label className="flex items-center gap-2 text-sm text-slate-500">From <input type="date" value={dateFrom} onChange={event => setDateFrom(event.target.value)} className="rounded border px-2 py-2"/></label><label className="flex items-center gap-2 text-sm text-slate-500">To <input type="date" value={dateTo} onChange={event => setDateTo(event.target.value)} className="rounded border px-2 py-2"/></label></div></div>{visible.length ? <div className="min-h-0 flex-1 overflow-auto"><table className="w-full min-w-[850px] border-collapse text-left text-sm"><thead className="sticky top-0 z-10 bg-slate-50 text-xs font-bold uppercase text-slate-500"><tr>{["Date", "Exp No.", "Party", "Payment Type", "Amount", "Balance", "Status", "Actions"].map(name => <th key={name} className="border-y border-slate-200 px-3 py-4">{name}{name !== "Actions" && <FiFilter className="ml-2 inline"/>}</th>)}</tr></thead><tbody>{visible.map(entry => <tr key={entry.id} className="border-b border-slate-100 bg-white hover:bg-slate-50/80 transition-colors"><td className="px-3 py-4">{fmtDate(entry.date)}</td><td className="px-3 py-4">{entry.number}</td><td className="px-3 py-4">{entry.party || "—"}</td><td className="px-3 py-4">{entry.payments.map(payment => payment.type).join(", ")}</td><td className="px-3 py-4">{money(entry.amount)}</td><td className="px-3 py-4">{money(Math.max(0, entry.amount - entry.paid))}</td><td className={`px-3 py-4 ${entry.status === "Paid" ? "text-emerald-600" : "text-rose-500"}`}>{entry.status}</td><td className="relative px-3 py-3"><button aria-label="Expense actions" aria-expanded={menuId === entry.id} onClick={event => { const rect = event.currentTarget.getBoundingClientRect(); const menuHeight = 340; const spaceBelow = window.innerHeight - rect.bottom; const spaceAbove = rect.top; const shouldFlipUp = spaceBelow < menuHeight + 16 && spaceAbove > spaceBelow; setMenuPosition({ ...(shouldFlipUp ? { bottom: Math.max(8, window.innerHeight - rect.top + 4), maxHeight: Math.min(560, Math.max(100, spaceAbove - 16)) } : { top: Math.max(8, rect.bottom + 4), maxHeight: Math.min(560, Math.max(100, spaceBelow - 16)) }), right: Math.max(8, window.innerWidth - rect.right) }); setMenuId(menuId === entry.id ? "" : entry.id); }}><FiMoreVertical className="h-5 w-5"/></button>{menuId === entry.id && <><div className="fixed inset-0 z-[90] cursor-default bg-transparent" onClick={() => setMenuId("")} /><div style={{ ...(menuPosition.bottom != null ? { bottom: menuPosition.bottom } : { top: menuPosition.top }), right: menuPosition.right, maxHeight: menuPosition.maxHeight }} className="fixed z-[100] w-48 overflow-y-auto rounded-lg bg-white p-1 shadow-xl ring-1 ring-slate-200">{["View/Edit", "Payment History", "Delete", "Open PDF", "Preview", "Print", "View History"].map(action => <button key={action} onClick={() => { setMenuId(""); if (action === "View/Edit") editEntry(entry); else if (action === "Delete") remove(entry); else if (action === "Payment History" || action === "View History") setHistoryEntry(entry); else { setPreviewEntry(entry); if (action === "Print") setTimeout(() => window.print(), 250); } }} className={`block w-full rounded px-3 py-2.5 text-left hover:bg-blue-50 ${action === "Delete" ? "text-rose-600" : ""}`}>{action}</button>)}</div></>}</td></tr>)}</tbody></table></div> : <div className="flex min-h-0 flex-1 items-center justify-center text-slate-400">No transactions to show</div>}</Card></div>
    </section>}

    {editor && <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/50 p-3"><div className="flex h-[94vh] w-full max-w-[1500px] flex-col overflow-hidden rounded-lg bg-white shadow-2xl"><div className="flex h-12 items-center gap-2 bg-slate-100 px-5"><span className="rounded-t bg-white px-5 py-3">Expense #{editor.entry.number}</span><div className="ml-auto flex items-center gap-2"><button type="button" title="Settings" aria-label="Settings" onClick={() => navigate("/settings?tab=transaction")} className="rounded-md p-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-800 transition cursor-pointer"><FiSettings className="h-5 w-5"/></button><button type="button" onClick={() => setEditor(null)} title="Close" aria-label="Close" className="rounded-md p-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-800 transition cursor-pointer"><FiX className="h-5 w-5"/></button></div></div><div className="flex min-h-[70px] items-center justify-between border-b px-8"><div className="flex items-center gap-4"><h2 className="text-2xl font-bold">Expense</h2><label className="flex items-center gap-2 font-medium">GST<input type="checkbox" checked={editor.entry.gst} onChange={event => updateEntry("gst", event.target.checked)} className="h-5 w-5 accent-blue-500"/></label></div><span className="text-slate-400">Expense</span></div><div className="min-h-0 flex-1 overflow-auto bg-[#f4f4f4]"><div className="grid min-h-[345px] grid-cols-[1fr_420px] gap-8 px-8 py-7"><div className="space-y-4"><label className="relative block max-w-[345px]"><span className="absolute -top-2 left-4 bg-[#f4f4f4] px-1 text-sm text-blue-500">Expense Category*</span><select value={editor.entry.category} onChange={event => updateEntry("category", event.target.value)} className="h-14 w-full rounded-md border border-slate-300 bg-transparent px-4 outline-none focus:border-blue-500"><option value="">Select category</option>{categories.map((category, idx) => { const cName = extractName(category); return <option key={cName || idx} value={cName}>{cName}</option>; })}</select></label><button onClick={() => setCategoryModal(true)} className="ml-4 text-blue-500"><FiPlus className="mr-1 inline"/>Add Expense Category</button>{editor.entry.gst && <div className="grid max-w-[720px] grid-cols-2 gap-4"><input value={editor.entry.party} onChange={event => updateEntry("party", event.target.value)} placeholder="Search by Name/Phone" className="h-14 rounded-md border bg-transparent px-4"/><select className="h-14 rounded-md border bg-transparent px-4"><option>State of supply</option>{["Maharashtra", "Karnataka", "Gujarat", "Delhi", "Other"].map(state => <option key={state}>{state}</option>)}</select></div>}</div><div className="space-y-5 pt-4"><label className="flex items-center justify-between gap-4"><span>Expense No</span><input value={editor.entry.number} onChange={event => updateEntry("number", event.target.value)} className="w-44 border-b bg-transparent px-2 py-2"/></label><label className="flex items-center justify-between gap-4"><span>Date</span><input type="date" value={editor.entry.date} onChange={event => updateEntry("date", event.target.value)} className="w-44 bg-transparent px-2 py-2"/></label></div></div>
      <div className="overflow-x-auto"><table className="w-full min-w-[1100px] border-collapse bg-white text-sm"><thead className="text-slate-700"><tr>{["#", "Item", "Description", "Qty", "Price/Unit", ...(editor.entry.gst ? ["Discount %", "Tax %"] : ["Tax %"]), "Amount"].map(label => <th key={label} className="border border-slate-300 px-3 py-3 text-left uppercase">{label}</th>)}</tr></thead><tbody>{currentRows.map((row, index) => <tr key={row.id} className={index % 2 ? "bg-slate-50" : "bg-slate-100"}><td className="border px-3 py-4 text-center">{index + 1}</td><td className="border p-1"><button type="button" onClick={() => { setItemSearch(""); setItemModal({ mode: "picker", rowId: row.id, draft: { item: row.item, hsn: row.hsn || "", description: row.description, price: row.price, tax: row.tax || "" } }); }} className="min-h-11 w-full px-3 py-2 text-left outline-none hover:bg-blue-50">{row.item ? <div><span className="font-medium text-slate-800">{row.item}</span>{row.hsn && <span className="block text-xs text-slate-400">HSN/SAC: {row.hsn}</span>}</div> : <span className="text-slate-400">Select or add item</span>}</button></td><td className="border p-1"><input value={row.description} onChange={event => updateRow(row.id, "description", event.target.value)} className="w-full bg-transparent p-3 outline-none"/></td><td className="border p-1"><input type="number" min="0" value={row.qty} onChange={event => updateRow(row.id, "qty", event.target.value)} className="w-full bg-transparent p-3 text-center outline-none"/></td><td className="border p-1"><input type="number" min="0" value={row.price} onChange={event => updateRow(row.id, "price", event.target.value)} className="w-full bg-transparent p-3 text-center outline-none"/></td>{editor.entry.gst && <td className="border p-1"><input type="number" min="0" value={row.discount} onChange={event => updateRow(row.id, "discount", event.target.value)} className="w-full bg-transparent p-3 text-center outline-none"/></td>}<td className="border p-1"><input type="number" min="0" value={row.tax} onChange={event => updateRow(row.id, "tax", event.target.value)} className="w-full bg-transparent p-3 text-center outline-none"/></td><td className="border px-4 py-3 text-right">{money(rowAmount(row, editor.entry.gst))}</td></tr>)}</tbody><tfoot><tr><td colSpan={3} className="border p-2"><Button onClick={() => updateEntry("rows", [...currentRows, makeRow()])} className="border border-blue-400 px-4 text-blue-500">ADD ROW</Button></td><td className="border px-3 py-3 text-right font-semibold">TOTAL</td><td className="border px-3 py-3 text-center font-semibold">{currentRows.reduce((sum, row) => sum + (Number(row.qty) || 0), 0)}</td><td colSpan={editor.entry.gst ? 2 : 1} className="border"/><td className="border px-4 py-3 text-right font-semibold">{money(total)}</td></tr></tfoot></table></div>
      <div className="grid grid-cols-[1fr_1fr] gap-8 px-8 py-8"><div><div className="max-w-[620px] rounded border border-slate-200 bg-white/50 p-5"><div className="grid grid-cols-1 gap-4">{editor.entry.payments.map(payment => <div key={payment.id}><label className="relative block"><span className="absolute -top-2 left-3 bg-[#f4f4f4] px-1 text-slate-500">Payment Type</span><select value={payment.type} onChange={event => updatePayment(payment.id, "type", event.target.value)} className="h-14 w-full rounded border border-slate-300 bg-transparent px-3"><option>Cash</option><option>Cheque</option><option>Bank Transfer</option><option>UPI</option><option>Card</option></select></label>{["Bank Transfer", "Cheque", "UPI", "Card"].includes(payment.type) && bankAccounts.length > 0 && (<label className="relative block mt-2"><span className="absolute -top-2 left-3 bg-[#f4f4f4] px-1 text-xs text-blue-600 font-semibold">Bank Account *</span><select value={payment.bankAccountId || ""} onChange={event => updatePayment(payment.id, "bankAccountId", event.target.value)} className="h-12 w-full rounded border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-500"><option value="">Select bank account</option>{bankAccounts.map(b => <option key={b.id} value={b.id}>{b.accountName || b.bankName} ({b.accountNumber ? `...${String(b.accountNumber).slice(-4)}` : ""})</option>)}</select></label>)}</div>)}</div><div className="mt-4 flex items-center justify-between"><button onClick={() => updateEntry("payments", [...editor.entry.payments, makePayment()])} className="text-blue-500"><FiPlus className="inline"/> Add Payment type</button><strong>Total payment: {money(paid)}</strong></div></div><textarea value={editor.entry.description} onChange={event => updateEntry("description", event.target.value)} placeholder="Description" className="mt-5 h-28 w-full max-w-[345px] resize-y rounded border border-slate-300 bg-transparent p-4"/></div><div className="flex items-start justify-end gap-5 pt-10"><label className="flex items-center gap-2"><input type="checkbox" checked={editor.entry.roundOff} onChange={event => updateEntry("roundOff", event.target.checked)} className="h-5 w-5 accent-blue-500"/>Round Off</label><label className="flex items-center gap-3 text-lg font-semibold">Total<input readOnly value={money(editor.entry.roundOff ? Math.round(total) : total)} className="w-56 rounded-md border border-slate-300 bg-white p-3 text-right"/></label></div></div></div><footer className="flex min-h-[76px] items-center justify-end gap-3 border-t bg-white px-8"><Button onClick={persistEditor} className="rounded-md bg-blue-600 px-10 py-3 font-semibold text-white hover:bg-blue-700">Save</Button></footer></div></div>}
    {itemModal && <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/50 p-4" onMouseDown={() => setItemModal(null)}><div className="w-full max-w-3xl overflow-hidden rounded-lg bg-white shadow-2xl" onMouseDown={event => event.stopPropagation()}><div className="flex items-center justify-between border-b px-6 py-5"><h2 className="text-xl font-bold text-slate-700">{itemModal.mode === "picker" ? "Select Expense Item" : "Add Expense Item"}</h2><button onClick={() => setItemModal(null)} aria-label="Close item picker"><FiX className="h-6 w-6 text-slate-400"/></button></div>{itemModal.mode === "picker" ? <><div className="flex gap-3 border-b p-5"><label className="relative min-w-0 flex-1"><FiSearch className="absolute left-3 top-3 text-slate-400"/><input autoFocus value={itemSearch} onChange={event => setItemSearch(event.target.value)} placeholder="Search items" className="h-11 w-full rounded-md border border-slate-300 pl-10 pr-3 outline-none focus:border-blue-500"/></label><Button onClick={() => { const existing = availableExpenseItems.find(i => i.item.toLowerCase() === itemSearch.trim().toLowerCase()); setItemModal(current => ({ ...current, mode: "form", draft: existing ? { item: existing.item, hsn: existing.hsn || "", description: existing.description || "", price: existing.price !== undefined ? existing.price : "", tax: existing.tax || "", category: existing.category || "Expenses" } : { item: itemSearch.trim(), hsn: "", description: "", price: "", tax: "", category: "Expenses" } })); }} className="shrink-0 bg-blue-600 px-5 text-white"><FiPlus/> Add Item</Button></div><div className="max-h-[55vh] min-h-36 overflow-y-auto p-3">{filteredExpenseItems.length ? filteredExpenseItems.map(item => <button key={item.item} type="button" onClick={() => { setEditor(current => ({ ...current, entry: { ...current.entry, rows: current.entry.rows.map(row => row.id === itemModal.rowId ? { ...row, item: item.item, description: item.description || row.description || "", price: item.price !== "" && item.price !== undefined ? item.price : row.price, tax: item.tax !== "" && item.tax !== undefined ? item.tax : row.tax, hsn: item.hsn || row.hsn || "" } : row) } })); setItemModal(null); }} className="flex w-full items-center justify-between rounded-md px-4 py-3 text-left hover:bg-sky-50"><div><span className="block font-medium text-slate-700">{item.item}</span><div className="mt-1 flex items-center gap-2 text-xs text-slate-400">{item.category && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600">{item.category}</span>}{item.hsn && <span className="rounded bg-sky-50 px-1.5 py-0.5 text-sky-700 font-medium">HSN/SAC: {item.hsn}</span>}{item.description && <span className="truncate max-w-[220px] text-slate-400">{item.description}</span>}</div></div><span className="font-semibold text-slate-600">{item.price !== "" ? money(item.price) : "—"}</span></button>) : <div className="grid min-h-36 place-items-center text-slate-400">{itemSearch ? "No matching items" : "No saved expense items yet"}</div>}</div></> : <div className="p-6"><div className="grid grid-cols-2 gap-5"><label className="relative"><span className="absolute -top-2 left-4 bg-white px-1 text-sm text-blue-500">Item Name *</span><input autoFocus value={itemModal.draft.item} onChange={event => { const val = event.target.value; const match = availableExpenseItems.find(i => i.item.toLowerCase() === val.trim().toLowerCase()); setItemModal(current => ({ ...current, draft: { ...current.draft, item: val, hsn: current.draft.hsn || match?.hsn || "", description: current.draft.description || match?.description || "", price: current.draft.price !== "" ? current.draft.price : (match?.price !== undefined ? match.price : ""), tax: current.draft.tax !== "" ? current.draft.tax : (match?.tax || "") } })); }} className="h-14 w-full rounded-md border-2 border-blue-500 px-3 outline-none"/></label><label className="relative"><span className="absolute -top-2 left-4 bg-white px-1 text-xs text-slate-500">HSN / SAC Code</span><input value={itemModal.draft.hsn} onChange={event => setItemModal(current => ({ ...current, draft: { ...current.draft, hsn: event.target.value } }))} placeholder="e.g. 998311 or 2710" className="h-14 w-full rounded-md border border-slate-300 px-3 outline-none focus:border-blue-500"/></label><input value={itemModal.draft.description} onChange={event => setItemModal(current => ({ ...current, draft: { ...current.draft, description: event.target.value } }))} placeholder="Description" className="h-14 rounded-md border border-slate-300 px-3 outline-none focus:border-blue-500"/><div className="flex items-center px-3 text-blue-500">Pricing</div><div className="flex h-14 overflow-hidden rounded-md border border-slate-300"><input type="number" min="0" value={itemModal.draft.price} onChange={event => setItemModal(current => ({ ...current, draft: { ...current.draft, price: event.target.value } }))} placeholder="Price" className="min-w-0 flex-1 px-3 outline-none"/><select className="border-l px-3"><option>Tax Excluded</option><option>Tax Included</option></select></div><select value={itemModal.draft.tax} onChange={event => setItemModal(current => ({ ...current, draft: { ...current.draft, tax: event.target.value } }))} className="h-14 rounded-md border border-slate-300 px-3 text-slate-500 outline-none focus:border-blue-500"><option value="">Tax Rate</option><option value="0">None (0%)</option><option value="5">GST 5%</option><option value="12">GST 12%</option><option value="18">GST 18%</option><option value="28">GST 28%</option></select></div><div className="mt-8 flex justify-end gap-3"><Button onClick={() => itemModal.rowId ? setItemModal(current => ({ ...current, mode: "picker" })) : setItemModal(null)} className="border px-5">{itemModal.rowId ? "Back" : "Cancel"}</Button><Button onClick={saveExpenseItem} className="bg-blue-600 px-7 py-3 font-semibold text-white">Save</Button></div></div>}</div></div>}    {categoryModal && <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/40 p-4"><div className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl"><div className="mb-5 flex justify-between"><h2 className="text-lg font-semibold">Add Expense Category</h2><button onClick={() => setCategoryModal(false)}><FiX/></button></div><input autoFocus value={categoryName} onChange={event => setCategoryName(event.target.value)} onKeyDown={event => event.key === "Enter" && addCategory()} placeholder="Category name" className="h-12 w-full rounded border px-3"/><div className="mt-5 flex justify-end gap-3"><Button onClick={() => setCategoryModal(false)} className="border px-4">Cancel</Button><Button onClick={addCategory} className="bg-blue-600 px-5 text-white">Save</Button></div></div></div>}
    {historyEntry && <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/40 p-4"><div className="w-full max-w-lg rounded-xl bg-white p-6 shadow-xl"><div className="flex justify-between"><h2 className="text-lg font-semibold">Expense History · #{historyEntry.number}</h2><button onClick={() => setHistoryEntry(null)}><FiX/></button></div><div className="mt-5 space-y-3">{(historyEntry.history || []).length ? historyEntry.history.map((event, index) => <p key={index} className="border-b pb-3">{event.action}<span className="block text-sm text-slate-400">{new Date(event.at).toLocaleString()}</span></p>) : <p className="text-slate-500">No history recorded yet.</p>}</div></div></div>}
    {previewEntry && <ExpenseDocument entry={previewEntry} onClose={() => setPreviewEntry(null)}/>}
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
