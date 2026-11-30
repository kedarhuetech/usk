import React, { useState, useMemo, useEffect } from "react";
import * as XLSX from "xlsx";
import { FiCalendar, FiPrinter, FiChevronDown, FiChevronUp } from "react-icons/fi";
import { RiFileExcel2Line } from "react-icons/ri";
import { calculateSaleReturnRow } from "../../services/saleReturnsStorage";
import { isDatabaseMode } from "../../services/dataStorageConfig";
import { transactionsDb } from "../../services/databaseRepository";
import { loadBusinessItems } from "../../services/businessRecords";
import { readTransactionCollection } from "../../services/transactionRepository.js";
import { buildUnifiedDocumentHtml, openPrintWindow } from "../../services/unifiedPrintService.js";

/* ─── helpers ─────────────────────────────────────────────────────────────── */
const readLocal = (...keys) => {
  for (const key of keys) {
    try {
      const parsed = readTransactionCollection(key);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {}
  }
  return [];
};

const fmt = (n) =>
  `₹ ${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Converts any date representation (DD/MM/YYYY, DD-MM-YYYY, YYYY-MM-DD, ISO string) into YYYY-MM-DD
function parseYMD(val) {
  if (!val) return "";
  if (typeof val === "string") {
    const s = val.trim();
    // DD/MM/YYYY
    const dmySlash = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (dmySlash) {
      return `${dmySlash[3]}-${dmySlash[2].padStart(2, "0")}-${dmySlash[1].padStart(2, "0")}`;
    }
    // DD-MM-YYYY
    const dmyDash = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/);
    if (dmyDash) {
      return `${dmyDash[3]}-${dmyDash[2].padStart(2, "0")}-${dmyDash[1].padStart(2, "0")}`;
    }
    // YYYY-MM-DD
    const ymd = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (ymd) {
      return `${ymd[1]}-${ymd[2].padStart(2, "0")}-${ymd[3].padStart(2, "0")}`;
    }
  }
  const d = new Date(val);
  if (!isNaN(d.getTime())) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }
  return "";
}

function recordDate(row) {
  if (!row) return "";
  return (
    row.transactionDate ||
    row.transaction_date ||
    row.form?.invoiceDate ||
    row.form?.billDate ||
    row.form?.date ||
    row.invoiceDate ||
    row.billDate ||
    row.date ||
    row.createdAt ||
    row.updatedAt ||
    ""
  );
}

function inDateRange(row, fromYmd, toYmd) {
  const ymd = parseYMD(recordDate(row));
  // An undated/invalid record cannot be assigned to a bounded accounting period.
  if (!ymd) return !fromYmd && !toYmd;
  if (fromYmd && ymd < fromYmd) return false;
  if (toYmd && ymd > toYmd) return false;
  return true;
}

function recordAmount(row) {
  if (!row) return 0;
  const val =
    row.totals?.finalTotal ??
    row.totals?.grandTotal ??
    row.totals?.amount ??
    row.totalAmount ??
    row.total_amount ??
    row.total ??
    row.amount ??
    row.form?.grandTotal ??
    row.form?.amount ??
    row.grandTotal;

  if (val !== undefined && val !== null && val !== "" && !isNaN(Number(val))) {
    return Number(val);
  }

  if (Array.isArray(row.rows) && row.rows.length > 0) {
    return row.rows.reduce((sum, line) => {
      const qty = Number(line.qty) || 0;
      const price = Number(line.price) || 0;
      const base = qty * price;
      const disc = Number(line.discount) || 0;
      const discounted = base - (base * disc) / 100;
      const tax = row.gst ? (discounted * (Number(line.tax) || 0)) / 100 : 0;
      return sum + (discounted + tax || Number(line.amount || 0));
    }, 0);
  }

  return 0;
}

function recordTax(row) {
  if (!row) return 0;
  const directTax = row.totals?.totalTax ?? row.totals?.tax ?? row.totals?.gst;
  if (directTax !== undefined && directTax !== null && Number.isFinite(Number(directTax))) {
    return Number(directTax);
  }
  const splitTax = Number(row.totals?.cgst || 0) + Number(row.totals?.sgst || 0) + Number(row.totals?.igst || 0);
  if (splitTax > 0) {
    return splitTax;
  }
  const fallback = row.form?.taxAmount ?? row.taxAmount;
  return Number(fallback || 0);
}

const localDate = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const defaultFrom = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
};
const defaultTo = () => localDate();

export default function ProfitAndLossReport() {
  const [from, setFrom] = useState(defaultFrom());
  const [to, setTo] = useState(defaultTo());
  const [view, setView] = useState("Accounting"); // Default to Accounting as user is focused here
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  // Accounting view expand/collapse state: standard accounting defaults
  const [openSections, setOpenSections] = useState(() => ({
    incomes: true,
    saleAccounts: true,
    otherIncomesDirect: true,
    otherIncomesIndirect: true,
    expenses: true,
    costOfGoodsSold: true,
    purchaseAccounts: false,
    directExpenses: true,
    indirectExpenses: true,
    costOfFinancing: false,
    otherExpenses: false,
  }));

  const toggleSection = (id) => {
    setOpenSections((prev) => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const isAllExpanded = Object.values(openSections).every(Boolean);

  const toggleAllSections = () => {
    const nextVal = !isAllExpanded;
    setOpenSections({
      incomes: nextVal,
      saleAccounts: nextVal,
      otherIncomesDirect: nextVal,
      otherIncomesIndirect: nextVal,
      expenses: nextVal,
      costOfGoodsSold: nextVal,
      purchaseAccounts: nextVal,
      directExpenses: nextVal,
      indirectExpenses: nextVal,
      costOfFinancing: nextVal,
      otherExpenses: nextVal,
    });
  };

  const [dbTransactions, setDbTransactions] = useState([]);
  const [dbItems, setDbItems] = useState([]);
  const [databaseLoadError, setDatabaseLoadError] = useState("");

  // Auto-refresh when localStorage or business records change
  useEffect(() => {
    let mounted = true;
    const fetchDb = async () => {
      try {
        const [txs, items] = await Promise.allSettled([
          transactionsDb.listAll({ throwOnError: isDatabaseMode() }),
          loadBusinessItems(),
        ]);
        if (mounted) {
          setDbTransactions(txs.status === "fulfilled" && Array.isArray(txs.value) ? txs.value : []);
          setDbItems(items.status === "fulfilled" && Array.isArray(items.value) ? items.value : []);
          const failures = [txs, items].filter((result) => result.status === "rejected");
          setDatabaseLoadError(isDatabaseMode() && failures.length
            ? "Could not load current report data from the database. Values are hidden to avoid showing stale totals."
            : "");
          setRefreshTrigger((prev) => prev + 1);
        }
      } catch (e) {
        console.warn("[P&L] Failed to fetch database records:", e);
      }
    };
    fetchDb();
    const onDataChange = () => {
      setRefreshTrigger((prev) => prev + 1);
      fetchDb();
    };
    window.addEventListener("ledgerly:business-data-changed", onDataChange);
    window.addEventListener("storage", onDataChange);
    return () => {
      mounted = false;
      window.removeEventListener("ledgerly:business-data-changed", onDataChange);
      window.removeEventListener("storage", onDataChange);
    };
  }, []);

  /* ── Compute Financials from Database / Real Local Storage ── */
  const data = useMemo(() => {
    const databaseMode = isDatabaseMode();
    const rawSales = databaseMode || dbTransactions.length
      ? dbTransactions.filter((t) => (t.transactionType || t.transaction_type || t.type) === "sale")
      : readLocal("ledgerly:saleInvoices.v1");
    const rawPurchases = databaseMode || dbTransactions.length
      ? dbTransactions.filter((t) => (t.transactionType || t.transaction_type || t.type) === "purchase")
      : readLocal("ledgerly:purchaseBills.v1");
    const rawSaleReturns = databaseMode || dbTransactions.length
      ? dbTransactions.filter((t) => {
          const tp = (t.transactionType || t.transaction_type || t.type || "").toLowerCase();
          return tp === "credit_note" || tp === "credit note" || tp === "sale_return";
        })
      : readLocal("ledgerly:saleReturns.v1");
    const rawPurchaseReturns = databaseMode || dbTransactions.length
      ? dbTransactions.filter((t) => {
          const tp = (t.transactionType || t.transaction_type || t.type || "").toLowerCase();
          return tp === "debit_note" || tp === "debit note" || tp === "purchase_return";
        })
      : readLocal(
          "ledgerly:purchaseReturns.v1",
          "ledgerly:purchaseReturnsDebitNotes.v1"
        );
    const rawExpenses = databaseMode || dbTransactions.length
      ? dbTransactions.filter((t) => (t.transactionType || t.transaction_type || t.type) === "expense")
      : readLocal("ledgerly:expenses.v1");
    const rawPaymentIns = databaseMode || dbTransactions.length
      ? dbTransactions.filter((t) => (t.transactionType || t.transaction_type || t.type) === "payment_in")
      : readLocal("ledgerly:paymentIns.v1");
    const rawPaymentOuts = databaseMode || dbTransactions.length
      ? dbTransactions.filter((t) => (t.transactionType || t.transaction_type || t.type) === "payment_out")
      : readLocal("ledgerly:paymentOuts.v1");
    const rawItems = databaseMode || dbItems.length
      ? dbItems
      : readLocal("ledgerly:inventoryItems.v1", "ledgerly:items.v1");

    const filter = (rows) => rows.filter((r) => inDateRange(r, from, to));

    const sales = filter(rawSales);
    const purchases = filter(rawPurchases);
    const saleReturns = filter(rawSaleReturns);
    const purchaseReturns = filter(rawPurchaseReturns);
    const expenses = filter(rawExpenses);
    const paymentIns = filter(rawPaymentIns);
    const paymentOuts = filter(rawPaymentOuts);

    // Active sales (not cancelled)
    const activeSales = sales.filter(
      (r) => (r.status || "").toLowerCase() !== "cancelled" && !r.cancelled && !r.isCancelled
    );
    const saleTotal = activeSales.reduce((acc, r) => acc + recordAmount(r), 0);

    // Credit notes (sale returns)
    const creditNote = saleReturns.filter((r) => (r.status || "").toLowerCase() !== "cancelled" && !r.cancelled && !r.isCancelled).reduce((acc, r) => acc + recordAmount(r), 0);

    // Net Sale Revenue
    const netSaleRevenue = Math.max(0, saleTotal - creditNote);
    const additionalChargesOnSale = 0;
    const saleAccountsTotal = netSaleRevenue + additionalChargesOnSale;

    // Sale Fixed Assets
    const saleFA = 0;

    // Active purchases (not cancelled)
    const activePurchases = purchases.filter(
      (r) => (r.status || "").toLowerCase() !== "cancelled" && !r.cancelled && !r.isCancelled
    );
    const purchaseTotal = activePurchases.reduce((acc, r) => acc + recordAmount(r), 0);

    // Debit notes (purchase returns)
    const debitNote = purchaseReturns
      .filter((r) => (r.status || "").toLowerCase() !== "cancelled" && !r.cancelled && !r.isCancelled)
      .reduce((acc, r) => acc + recordAmount(r), 0);

    // Net Purchase
    const netPurchase = Math.max(0, purchaseTotal - debitNote);
    const purchaseFA = 0;

    // Direct Expenses
    const directExpensesList = expenses.filter((e) => {
      const cat = String(e.category || e.form?.category || "").toLowerCase();
      return !cat.includes("indirect") && !cat.includes("loan") && !cat.includes("finance");
    });
    const directExpensesAmount = directExpensesList.reduce((acc, r) => acc + recordAmount(r), 0);

    // Group direct expenses by category for expansion
    const directCategoryMap = new Map();
    directExpensesList.forEach((e) => {
      const cat = e.category || e.form?.category || "Other Direct Expenses";
      directCategoryMap.set(cat, (directCategoryMap.get(cat) || 0) + recordAmount(e));
    });
    const directCategories = [];
    directCategoryMap.forEach((amt, name) => directCategories.push({ name, amount: amt }));
    if (directCategories.length === 0) {
      directCategories.push({ name: "Other Direct Expenses", amount: directExpensesAmount });
    }

    // Payment Discounts
    const paymentInDiscount = paymentIns.reduce((acc, r) => {
      const disc = Number(r.discount ?? r.form?.discount ?? 0);
      return acc + (isNaN(disc) ? 0 : disc);
    }, 0);

    const paymentOutDiscount = paymentOuts.reduce((acc, r) => {
      const disc = Number(r.discount ?? r.form?.discount ?? 0);
      return acc + (isNaN(disc) ? 0 : disc);
    }, 0);

    const otherDirectIncomes = 0;
    const otherIncomesDirectTotal = paymentOutDiscount + otherDirectIncomes;

    const profitOnSaleOfAssets = 0;
    const appreciationOnAssets = 0;
    const otherIncomesIndirectTotal = profitOnSaleOfAssets + appreciationOnAssets;

    const totalIncomes = saleAccountsTotal + otherIncomesDirectTotal + otherIncomesIndirectTotal;

    // Taxes
    const creditNoteTax = saleReturns.filter((r) => (r.status || "").toLowerCase() !== "cancelled" && !r.cancelled && !r.isCancelled).reduce((acc, record) => acc + (record.rows || []).reduce((sum, row) => sum + calculateSaleReturnRow(row).tax, 0), 0);
    const gstPayable = activeSales.reduce((acc, r) => acc + recordTax(r), 0) - creditNoteTax;
    const tcsPayable = 0;
    const tdsPayable = 0;

    const gstReceivable = activePurchases.reduce((acc, r) => acc + recordTax(r), 0);
    const tcsReceivable = 0;
    const tdsReceivable = 0;

    // ── Cost of Goods Sold (COGS) & Stocks ──
    // Calculate cost of items sold from active sales
    let totalCogsFromSales = 0;
    let missingCostCount = 0;
    activeSales.forEach((sale) => {
      (sale.rows || []).forEach((row) => {
        const qty = Number(row.qty ?? row.quantity ?? 1) || 1;
        const rowItemId = row.sourceItemId || row.itemId || row.id || "";
        const rowName = String(row.item || row.itemName || "").trim().toLowerCase();

        const matchedItem = rawItems.find(
          (it) =>
            (rowItemId && it.id === rowItemId) ||
            (rowName && String(it.itemName || it.name || "").trim().toLowerCase() === rowName)
        );

        // Prefer the transaction's recorded cost so later item-price edits do not
        // rewrite historical profit; use today's item cost only for legacy rows.
        const recordedCost = Number(row.purchasePrice ?? row.costPrice ?? row.atPrice);
        const unitCost = Number.isFinite(recordedCost) && recordedCost > 0
          ? recordedCost
          : matchedItem
            ? Number(matchedItem.purchasePrice || matchedItem.atPrice || 0) || 0
            : 0;
        if (unitCost <= 0 && qty > 0) {
          missingCostCount += 1;
        }
        totalCogsFromSales += qty * unitCost;
      });
    });

    // Opening stock from items list (use actual purchasePrice/atPrice; never fabricate fallback values)
    let openingStock = 0;
    rawItems.forEach((item) => {
      const qty = Number(item.openingQuantity || item.stock || item.quantity || 0) || 0;
      const unitCost = Number(item.purchasePrice || item.atPrice || 0) || 0;
      openingStock += qty * unitCost;
    });

    // Cost of Goods Sold = Cost of items sold during period + net purchases
    const costOfGoodsSold = totalCogsFromSales > 0 ? totalCogsFromSales : Math.max(0, netPurchase);

    // Closing Stock = Opening Stock + Net Purchase - Cost of Goods Sold
    const closingStock = Math.max(0, openingStock + netPurchase - costOfGoodsSold);

    const openingStockFA = 0;
    const closingStockFA = 0;

    // Indirect Expenses
    const indirectExpensesList = expenses.filter((e) => {
      const cat = String(e.category || e.form?.category || "").toLowerCase();
      return cat.includes("indirect") || cat.includes("loan") || cat.includes("finance");
    });
    const otherExpense = indirectExpensesList.reduce((acc, r) => acc + recordAmount(r), 0);
    const loanInterest = 0;
    const loanProcessingFee = 0;
    const loanCharges = 0;
    const costOfFinancing = loanInterest + loanProcessingFee + loanCharges;
    const indirectExpensesTotal = costOfFinancing + otherExpense;

    const directExpensesTotal = directExpensesAmount + paymentInDiscount;
    const totalExpenses = costOfGoodsSold + directExpensesTotal + indirectExpensesTotal;

    // usk Gross Profit
    const grossProfit =
      saleTotal -
      creditNote +
      saleFA -
      purchaseTotal +
      debitNote -
      purchaseFA -
      directExpensesAmount -
      paymentInDiscount -
      gstPayable -
      tcsPayable -
      tdsPayable +
      gstReceivable +
      tcsReceivable +
      tdsReceivable -
      openingStock +
      closingStock -
      openingStockFA +
      closingStockFA;

    const otherIncome = 0;

    // In standard accounting, Net Profit = Gross Profit + Other Income - Indirect Expenses
    const netProfit = grossProfit + otherIncome - indirectExpensesTotal;

    return {
      saleTotal,
      creditNote,
      saleFA,
      purchaseTotal,
      debitNote,
      purchaseFA,
      otherDirectExpenses: directExpensesAmount,
      directExpensesTotal,
      directCategories,
      paymentInDiscount,
      paymentOutDiscount,
      otherDirectIncomes,
      profitOnSaleOfAssets,
      appreciationOnAssets,
      netSaleRevenue,
      additionalChargesOnSale,
      saleAccountsTotal,
      otherIncomesDirectTotal,
      otherIncomesIndirectTotal,
      totalIncomes,
      netPurchase,
      costOfGoodsSold,
      costOfFinancing,
      otherExpense,
      indirectExpensesTotal,
      totalExpenses,
      gstPayable,
      tcsPayable,
      tdsPayable,
      gstReceivable,
      tcsReceivable,
      tdsReceivable,
      openingStock,
      closingStock,
      openingStockFA,
      closingStockFA,
      grossProfit,
      otherIncome,
      loanInterest,
      loanProcessingFee,
      loanCharges,
      netProfit,
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, refreshTrigger, dbTransactions, dbItems]);

  /* ── export ── */
  const handleExcel = () => {
    let rows;
    if (view === "Accounting") {
      rows = [
        ["Particulars", "Amount"],
        ["Incomes", ""],
        ["  Sale Accounts", data.saleAccountsTotal],
        ["    Sale (Revenue) Account", data.netSaleRevenue],
        ["    Additional Charges on Sale", data.additionalChargesOnSale],
        ["  Other Incomes (Direct)", data.otherIncomesDirectTotal],
        ["    Payment-out Discount", data.paymentOutDiscount],
        ["    Other Direct Incomes", data.otherDirectIncomes],
        ["  Other Incomes (Indirect)", data.otherIncomesIndirectTotal],
        ["    Profit on Sale of Assets", data.profitOnSaleOfAssets],
        ["    Appreciation on Assets", data.appreciationOnAssets],
        ["Expenses", ""],
        ["  Cost of Goods Sold", data.costOfGoodsSold],
        ["    Purchase Accounts", data.netPurchase],
        ["    Opening Stock", data.openingStock],
        ["    Closing Stock", data.closingStock],
        ["  Direct Expenses", data.directExpensesTotal],
        ["  Indirect Expenses", data.indirectExpensesTotal],
        ["    Cost of Financing", data.costOfFinancing],
        ["    Other Expenses", data.otherExpense],
        ["Net Profit (Incomes - Expenses)", data.netProfit],
      ];
    } else {
      rows = [
        ["Particulars", "Amount"],
        ["Sale (+)", data.saleTotal],
        ["Credit Note (-)", data.creditNote],
        ["Sale FA (+)", data.saleFA],
        ["Purchase (-)", data.purchaseTotal],
        ["Debit Note (+)", data.debitNote],
        ["Purchase FA (-)", data.purchaseFA],
        ["Direct Expenses(-)", ""],
        ["  Other Direct Expenses (-)", data.otherDirectExpenses],
        ["  Payment-in Discount (-)", data.paymentInDiscount],
        ["Tax Payable (-)", ""],
        ["  GST Payable (-)", data.gstPayable],
        ["  TCS Payable (-)", data.tcsPayable],
        ["  TDS Payable (-)", data.tdsPayable],
        ["Tax Receivable (+)", ""],
        ["  GST Receivable (+)", data.gstReceivable],
        ["  TCS Receivable (+)", data.tcsReceivable],
        ["  TDS Receivable (+)", data.tdsReceivable],
        ["Opening Stock (-)", data.openingStock],
        ["Closing Stock (+)", data.closingStock],
        ["Opening Stock FA (-)", data.openingStockFA],
        ["Closing Stock FA (+)", data.closingStockFA],
        ["Gross Profit", data.grossProfit],
        ["Other Income (+)", data.otherIncome],
        ["Indirect Expenses(-)", ""],
        ["  Other Expense", data.otherExpense],
        ["  Loan Interest Expense", data.loanInterest],
        ["  Loan Processing Fee Expense", data.loanProcessingFee],
        ["  Loan Charges Expense", data.loanCharges],
        ["Net Profit", data.netProfit],
      ];
    }
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Profit & Loss");
    XLSX.writeFile(wb, `ProfitAndLoss_${view}_${from}_to_${to}.xlsx`);
  };

  const handlePrint = () => {
    const rows = [
      { section: "Trading Account (Income)", particulars: "Gross Sales", amount: data.grossSales },
      { section: "Trading Account (Income)", particulars: "Less: Sale Returns", amount: -Math.abs(data.saleReturns) },
      { section: "Trading Account (Income)", particulars: "Closing Stock", amount: data.closingStock },
      { section: "Trading Account (Income)", particulars: "Other Operating Income", amount: data.otherIncome },
      { section: "Trading Account (Costs)", particulars: "Opening Stock", amount: -Math.abs(data.openingStock) },
      { section: "Trading Account (Costs)", particulars: "Gross Purchases", amount: -Math.abs(data.grossPurchases) },
      { section: "Trading Account (Costs)", particulars: "Less: Purchase Returns", amount: data.purchaseReturns },
      { section: "Trading Account (Costs)", particulars: "Direct Expenses", amount: -Math.abs(data.directExpense) },
      { section: "Indirect Expenses", particulars: "Other Indirect Expenses", amount: -Math.abs(data.otherExpense) },
      { section: "Indirect Expenses", particulars: "Loan Interest Expense", amount: -Math.abs(data.loanInterest) },
      { section: "Indirect Expenses", particulars: "Loan Processing / Charges", amount: -Math.abs(data.loanProcessingFee + data.loanCharges) },
    ].map((r, i) => ({ index: i + 1, ...r }));

    const dateSub = from && to ? `Period: ${from} to ${to}` : "Period: All Time";

    const html = buildUnifiedDocumentHtml({
      title: "Profit & Loss Statement",
      documentNumber: `PL-${from ? from.replace(/-/g, "") : "ALL"}`,
      date: new Date().toISOString().slice(0, 10),
      status: data.netProfit >= 0 ? "Net Profit" : "Net Loss",
      partyName: "All Business Operations",
      columns: [
        { key: "index", label: "#", align: "center", width: "40px" },
        { key: "section", label: "Classification", align: "left", width: "180px" },
        { key: "particulars", label: "Particulars", align: "left" },
        { key: "amount", label: "Amount (₹)", align: "right", width: "150px", formatMoney: true },
      ],
      rows,
      totals: [
        { label: "Total Revenue / Income", value: fmt(data.totalSales + data.otherIncome + data.closingStock) },
        { label: "Cost of Goods Sold (COGS)", value: fmt(data.totalPurchase + data.openingStock + data.directExpense - data.closingStock) },
        { label: "Gross Profit", value: fmt(data.grossProfit) },
        { label: "Total Indirect Expenses", value: fmt(data.otherExpense + data.loanInterest + data.loanProcessingFee + data.loanCharges) },
        { label: data.netProfit >= 0 ? "NET PROFIT" : "NET LOSS", value: fmt(data.netProfit), isGrand: true },
      ],
      notes: `${dateSub} | Gross Profit: ${fmt(data.grossProfit)} | Net Profit: ${fmt(data.netProfit)}`,
      autoPrint: true,
    });

    openPrintWindow(html, true);
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-white text-[#263b57]">
      {/* ── Top Bar ── */}
      <div className="flex flex-wrap items-center justify-between border-b border-gray-100 px-6 py-3">
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 rounded border border-gray-200 bg-[#fbfcfd] px-3 py-1.5 text-xs text-gray-600 cursor-pointer hover:border-sky-500 transition-colors">
            <span className="font-medium text-gray-500 select-none">From</span>
            <input
              type="date"
              value={from}
              onClick={(e) => { try { e.currentTarget.showPicker(); } catch {} }}
              onChange={(e) => setFrom(e.target.value)}
              className="bg-transparent font-medium text-gray-700 outline-none cursor-pointer"
            />
          </label>
          <label className="flex items-center gap-2 rounded border border-gray-200 bg-[#fbfcfd] px-3 py-1.5 text-xs text-gray-600 cursor-pointer hover:border-sky-500 transition-colors">
            <span className="font-medium text-gray-500 select-none">To</span>
            <input
              type="date"
              value={to}
              onClick={(e) => { try { e.currentTarget.showPicker(); } catch {} }}
              onChange={(e) => setTo(e.target.value)}
              className="bg-transparent font-medium text-gray-700 outline-none cursor-pointer"
            />
          </label>
        </div>

        <div className="flex items-center gap-2">
          {/* Excel Export */}
          <button
            onClick={handleExcel}
            title="Export to Excel"
            type="button"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 bg-white text-emerald-600 shadow-xs hover:bg-emerald-50 transition-colors"
          >
            <RiFileExcel2Line className="h-4 w-4" />
          </button>
          {/* Print */}
          <button
            onClick={handlePrint}
            title="Print Report"
            type="button"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 bg-white text-gray-600 shadow-xs hover:bg-gray-50 transition-colors"
          >
            <FiPrinter className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* ── Heading & View Switcher ── */}
      <div className="px-6 pt-5 pb-3">
        {databaseLoadError && <div role="alert" className="mb-3 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">{databaseLoadError}</div>}
        <h2 className="text-sm font-bold tracking-wider text-[#263b57] uppercase">
          PROFIT AND LOSS REPORT
        </h2>

        <div className="mt-4 flex items-center justify-between">
          <div className="flex items-center gap-6">
            <span className="text-xs font-semibold text-gray-600">View :</span>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-gray-700">
              <input
                type="radio"
                name="pl-view"
                value="USK"
                checked={view === "USK"}
                onChange={() => setView("USK")}
                className="accent-sky-600 h-3.5 w-3.5"
              />
              USK
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-gray-700">
              <input
                type="radio"
                name="pl-view"
                value="Accounting"
                checked={view === "Accounting"}
                onChange={() => setView("Accounting")}
                className="accent-sky-600 h-3.5 w-3.5"
              />
              Accounting
            </label>
          </div>

          {view === "Accounting" && (
            <button
              type="button"
              onClick={toggleAllSections}
              className="flex items-center gap-1 text-xs font-medium text-sky-600 hover:text-sky-700"
            >
              {isAllExpanded ? (
                <>
                  <FiChevronUp className="h-3.5 w-3.5" />
                  <span>Collapse all accounts</span>
                </>
              ) : (
                <>
                  <FiChevronDown className="h-3.5 w-3.5" />
                  <span>Expand all accounts</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {/* ── Table Container ── */}
      <div className="flex-1 overflow-y-auto px-6 pb-6">
        {view === "Accounting" ? (
          /* ═══════════════════════════════════════════════════════════════════ */
          /*                       ACCOUNTING TREE VIEW                         */
          /* ═══════════════════════════════════════════════════════════════════ */
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-t border-b border-gray-100 bg-[#f8fafc] text-gray-500 font-medium">
                <th className="py-2.5 px-4 font-semibold text-gray-600">Particulars</th>
                <th className="py-2.5 px-4 text-right font-semibold text-gray-600">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50 font-normal">
              {/* ──────────────── Incomes ──────────────── */}
              <tr
                onClick={() => toggleSection("incomes")}
                className="cursor-pointer hover:bg-slate-50/70 select-none"
              >
                <td className="py-2.5 px-4 font-bold text-[#263b57] flex items-center gap-2">
                  <span className="text-sky-600">
                    {openSections.incomes ? (
                      <FiChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <FiChevronDown className="h-3.5 w-3.5" />
                    )}
                  </span>
                  Incomes
                </td>
                <td className="py-2.5 px-4 text-right font-semibold text-teal-600"></td>
              </tr>

              {openSections.incomes && (
                <>
                  {/* Sale Accounts */}
                  <tr
                    onClick={() => toggleSection("saleAccounts")}
                    className="cursor-pointer hover:bg-slate-50/70 select-none"
                  >
                    <td className="py-2 pl-9 pr-4 text-gray-700 font-medium flex items-center gap-2">
                      <span className="text-sky-600">
                        {openSections.saleAccounts ? (
                          <FiChevronUp className="h-3 w-3" />
                        ) : (
                          <FiChevronDown className="h-3 w-3" />
                        )}
                      </span>
                      Sale Accounts
                    </td>
                    <td className="py-2 px-4 text-right font-medium text-teal-600">
                      {fmt(data.saleAccountsTotal)}
                    </td>
                  </tr>

                  {openSections.saleAccounts && (
                    <>
                      <tr className="hover:bg-slate-50/50">
                        <td className="py-2 pl-16 pr-4 text-gray-600 flex items-center gap-2">
                          <span className="text-gray-400 text-xs">•</span>
                          Sale (Revenue) Account
                        </td>
                        <td className="py-2 px-4 text-right text-teal-600 font-medium">
                          {fmt(data.netSaleRevenue)}
                        </td>
                      </tr>
                      <tr className="hover:bg-slate-50/50">
                        <td className="py-2 pl-16 pr-4 text-gray-600 flex items-center gap-2">
                          <span className="text-gray-400 text-xs">•</span>
                          Additional Charges on Sale
                        </td>
                        <td className="py-2 px-4 text-right text-teal-600 font-medium">
                          {fmt(data.additionalChargesOnSale)}
                        </td>
                      </tr>
                    </>
                  )}

                  {/* Other Incomes (Direct) */}
                  <tr
                    onClick={() => toggleSection("otherIncomesDirect")}
                    className="cursor-pointer hover:bg-slate-50/70 select-none"
                  >
                    <td className="py-2 pl-9 pr-4 text-gray-700 font-medium flex items-center gap-2">
                      <span className="text-sky-600">
                        {openSections.otherIncomesDirect ? (
                          <FiChevronUp className="h-3 w-3" />
                        ) : (
                          <FiChevronDown className="h-3 w-3" />
                        )}
                      </span>
                      Other Incomes (Direct)
                    </td>
                    <td className="py-2 px-4 text-right font-medium text-teal-600">
                      {fmt(data.otherIncomesDirectTotal)}
                    </td>
                  </tr>

                  {openSections.otherIncomesDirect && (
                    <>
                      <tr className="hover:bg-slate-50/50">
                        <td className="py-2 pl-16 pr-4 text-gray-600 flex items-center gap-2">
                          <span className="text-gray-400 text-xs">•</span>
                          Payment-out Discount
                        </td>
                        <td className="py-2 px-4 text-right text-teal-600 font-medium">
                          {fmt(data.paymentOutDiscount)}
                        </td>
                      </tr>
                      <tr className="hover:bg-slate-50/50">
                        <td className="py-2 pl-16 pr-4 text-gray-600 flex items-center gap-2">
                          <span className="text-gray-400 text-xs">•</span>
                          Other Direct Incomes
                        </td>
                        <td className="py-2 px-4 text-right text-teal-600 font-medium">
                          {fmt(data.otherDirectIncomes)}
                        </td>
                      </tr>
                    </>
                  )}

                  {/* Other Incomes (Indirect) */}
                  <tr
                    onClick={() => toggleSection("otherIncomesIndirect")}
                    className="cursor-pointer hover:bg-slate-50/70 select-none"
                  >
                    <td className="py-2 pl-9 pr-4 text-gray-700 font-medium flex items-center gap-2">
                      <span className="text-sky-600">
                        {openSections.otherIncomesIndirect ? (
                          <FiChevronUp className="h-3 w-3" />
                        ) : (
                          <FiChevronDown className="h-3 w-3" />
                        )}
                      </span>
                      Other Incomes (Indirect)
                    </td>
                    <td className="py-2 px-4 text-right font-medium text-teal-600">
                      {fmt(data.otherIncomesIndirectTotal)}
                    </td>
                  </tr>

                  {openSections.otherIncomesIndirect && (
                    <>
                      <tr className="hover:bg-slate-50/50">
                        <td className="py-2 pl-16 pr-4 text-gray-600 flex items-center gap-2">
                          <span className="text-gray-400 text-xs">•</span>
                          Profit on Sale of Assets
                        </td>
                        <td className="py-2 px-4 text-right text-teal-600 font-medium">
                          {fmt(data.profitOnSaleOfAssets)}
                        </td>
                      </tr>
                      <tr className="hover:bg-slate-50/50">
                        <td className="py-2 pl-16 pr-4 text-gray-600 flex items-center gap-2">
                          <span className="text-gray-400 text-xs">•</span>
                          Appreciation on Assets
                        </td>
                        <td className="py-2 px-4 text-right text-teal-600 font-medium">
                          {fmt(data.appreciationOnAssets)}
                        </td>
                      </tr>
                    </>
                  )}
                </>
              )}

              {/* ──────────────── Expenses ──────────────── */}
              <tr
                onClick={() => toggleSection("expenses")}
                className="cursor-pointer hover:bg-slate-50/70 select-none"
              >
                <td className="py-2.5 px-4 font-bold text-[#263b57] flex items-center gap-2">
                  <span className="text-sky-600">
                    {openSections.expenses ? (
                      <FiChevronUp className="h-3.5 w-3.5" />
                    ) : (
                      <FiChevronDown className="h-3.5 w-3.5" />
                    )}
                  </span>
                  Expenses
                </td>
                <td className="py-2.5 px-4 text-right font-semibold text-rose-500"></td>
              </tr>

              {openSections.expenses && (
                <>
                  {/* Cost of Goods Sold */}
                  <tr
                    onClick={() => toggleSection("costOfGoodsSold")}
                    className="cursor-pointer hover:bg-slate-50/70 select-none"
                  >
                    <td className="py-2 pl-9 pr-4 text-gray-700 font-medium flex items-center gap-2">
                      <span className="text-sky-600">
                        {openSections.costOfGoodsSold ? (
                          <FiChevronUp className="h-3 w-3" />
                        ) : (
                          <FiChevronDown className="h-3 w-3" />
                        )}
                      </span>
                      Cost of Goods Sold
                    </td>
                    <td className="py-2 px-4 text-right font-medium text-rose-500">
                      {fmt(data.costOfGoodsSold)}
                    </td>
                  </tr>

                  {openSections.costOfGoodsSold && (
                    <>
                      {/* Purchase Accounts */}
                      <tr
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSection("purchaseAccounts");
                        }}
                        className="cursor-pointer hover:bg-slate-50/70 select-none"
                      >
                        <td className="py-2 pl-16 pr-4 text-gray-700 font-medium flex items-center gap-2">
                          <span className="text-sky-600">
                            {openSections.purchaseAccounts ? (
                              <FiChevronUp className="h-3 w-3" />
                            ) : (
                              <FiChevronDown className="h-3 w-3" />
                            )}
                          </span>
                          Purchase Accounts
                        </td>
                        <td className="py-2 px-4 text-right font-medium text-rose-500">
                          {fmt(data.netPurchase)}
                        </td>
                      </tr>

                      {openSections.purchaseAccounts && (
                        <>
                          <tr className="hover:bg-slate-50/50">
                            <td className="py-2 pl-24 pr-4 text-gray-600 flex items-center gap-2">
                              <span className="text-gray-400 text-xs">•</span>
                              Purchase Bills
                            </td>
                            <td className="py-2 px-4 text-right text-rose-500 font-medium">
                              {fmt(data.purchaseTotal)}
                            </td>
                          </tr>
                          <tr className="hover:bg-slate-50/50">
                            <td className="py-2 pl-24 pr-4 text-gray-600 flex items-center gap-2">
                              <span className="text-gray-400 text-xs">•</span>
                              Debit Note (-)
                            </td>
                            <td className="py-2 px-4 text-right text-teal-600 font-medium">
                              {fmt(data.debitNote)}
                            </td>
                          </tr>
                        </>
                      )}

                      {/* Opening Stock (shaded row as in screenshot) */}
                      <tr className="bg-[#f8fafc] hover:bg-slate-100/70">
                        <td className="py-2 pl-16 pr-4 text-gray-600 flex items-center gap-2">
                          <span className="text-gray-400 text-xs">•</span>
                          Opening Stock
                        </td>
                        <td className="py-2 px-4 text-right text-rose-500 font-medium">
                          {fmt(data.openingStock)}
                        </td>
                      </tr>

                      {/* Closing Stock (shown in teal/green) */}
                      <tr className="hover:bg-slate-50/50">
                        <td className="py-2 pl-16 pr-4 text-gray-600 flex items-center gap-2">
                          <span className="text-gray-400 text-xs">•</span>
                          Closing Stock
                        </td>
                        <td className="py-2 px-4 text-right text-teal-600 font-medium">
                          {fmt(data.closingStock)}
                        </td>
                      </tr>
                    </>
                  )}

                  {/* Direct Expenses */}
                  <tr
                    onClick={() => toggleSection("directExpenses")}
                    className="cursor-pointer hover:bg-slate-50/70 select-none"
                  >
                    <td className="py-2 pl-9 pr-4 text-gray-700 font-medium flex items-center gap-2">
                      <span className="text-sky-600">
                        {openSections.directExpenses ? (
                          <FiChevronUp className="h-3 w-3" />
                        ) : (
                          <FiChevronDown className="h-3 w-3" />
                        )}
                      </span>
                      Direct Expenses
                    </td>
                    <td className="py-2 px-4 text-right font-medium text-rose-500">
                      {fmt(data.directExpensesTotal)}
                    </td>
                  </tr>

                  {openSections.directExpenses && (
                    <>
                      {data.directCategories.map((cat, idx) => (
                        <tr key={idx} className="hover:bg-slate-50/50">
                          <td className="py-2 pl-16 pr-4 text-gray-600 flex items-center gap-2">
                            <span className="text-gray-400 text-xs">•</span>
                            {cat.name}
                          </td>
                          <td className="py-2 px-4 text-right text-rose-500 font-medium">
                            {fmt(cat.amount)}
                          </td>
                        </tr>
                      ))}
                      <tr className="hover:bg-slate-50/50">
                        <td className="py-2 pl-16 pr-4 text-gray-600 flex items-center gap-2">
                          <span className="text-gray-400 text-xs">•</span>
                          Payment-in Discount
                        </td>
                        <td className="py-2 px-4 text-right text-rose-500 font-medium">
                          {fmt(data.paymentInDiscount)}
                        </td>
                      </tr>
                    </>
                  )}

                  {/* Indirect Expenses */}
                  <tr
                    onClick={() => toggleSection("indirectExpenses")}
                    className="cursor-pointer hover:bg-slate-50/70 select-none"
                  >
                    <td className="py-2 pl-9 pr-4 text-gray-700 font-medium flex items-center gap-2">
                      <span className="text-sky-600">
                        {openSections.indirectExpenses ? (
                          <FiChevronUp className="h-3 w-3" />
                        ) : (
                          <FiChevronDown className="h-3 w-3" />
                        )}
                      </span>
                      Indirect Expenses
                    </td>
                    <td className="py-2 px-4 text-right font-medium text-rose-500">
                      {fmt(data.indirectExpensesTotal)}
                    </td>
                  </tr>

                  {openSections.indirectExpenses && (
                    <>
                      {/* Cost of Financing */}
                      <tr
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSection("costOfFinancing");
                        }}
                        className="cursor-pointer hover:bg-slate-50/70 select-none"
                      >
                        <td className="py-2 pl-16 pr-4 text-gray-700 font-medium flex items-center gap-2">
                          <span className="text-sky-600">
                            {openSections.costOfFinancing ? (
                              <FiChevronUp className="h-3 w-3" />
                            ) : (
                              <FiChevronDown className="h-3 w-3" />
                            )}
                          </span>
                          Cost of Financing
                        </td>
                        <td className="py-2 px-4 text-right font-medium text-rose-500">
                          {fmt(data.costOfFinancing)}
                        </td>
                      </tr>

                      {openSections.costOfFinancing && (
                        <>
                          <tr className="hover:bg-slate-50/50">
                            <td className="py-2 pl-24 pr-4 text-gray-600 flex items-center gap-2">
                              <span className="text-gray-400 text-xs">•</span>
                              Loan Interest Expense
                            </td>
                            <td className="py-2 px-4 text-right text-rose-500 font-medium">
                              {fmt(data.loanInterest)}
                            </td>
                          </tr>
                          <tr className="hover:bg-slate-50/50">
                            <td className="py-2 pl-24 pr-4 text-gray-600 flex items-center gap-2">
                              <span className="text-gray-400 text-xs">•</span>
                              Loan Processing Fee Expense
                            </td>
                            <td className="py-2 px-4 text-right text-rose-500 font-medium">
                              {fmt(data.loanProcessingFee)}
                            </td>
                          </tr>
                          <tr className="hover:bg-slate-50/50">
                            <td className="py-2 pl-24 pr-4 text-gray-600 flex items-center gap-2">
                              <span className="text-gray-400 text-xs">•</span>
                              Loan Charges Expense
                            </td>
                            <td className="py-2 px-4 text-right text-rose-500 font-medium">
                              {fmt(data.loanCharges)}
                            </td>
                          </tr>
                        </>
                      )}

                      {/* Other Expenses */}
                      <tr
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSection("otherExpenses");
                        }}
                        className="cursor-pointer hover:bg-slate-50/70 select-none"
                      >
                        <td className="py-2 pl-16 pr-4 text-gray-700 font-medium flex items-center gap-2">
                          <span className="text-sky-600">
                            {openSections.otherExpenses ? (
                              <FiChevronUp className="h-3 w-3" />
                            ) : (
                              <FiChevronDown className="h-3 w-3" />
                            )}
                          </span>
                          Other Expenses
                        </td>
                        <td className="py-2 px-4 text-right font-medium text-rose-500">
                          {fmt(data.otherExpense)}
                        </td>
                      </tr>

                      {openSections.otherExpenses && (
                        <tr className="hover:bg-slate-50/50">
                          <td className="py-2 pl-24 pr-4 text-gray-600 flex items-center gap-2">
                            <span className="text-gray-400 text-xs">•</span>
                            General &amp; Administrative Expenses
                          </td>
                          <td className="py-2 px-4 text-right text-rose-500 font-medium">
                            {fmt(data.otherExpense)}
                          </td>
                        </tr>
                      )}
                    </>
                  )}
                </>
              )}

              {/* ──────────────── Net Profit (Incomes - Expenses) ──────────────── */}
              <tr className="border-t-2 border-b-2 border-gray-200 bg-white font-bold text-sm">
                <td className="py-3 px-4 text-[#263b57]">
                  Net Profit (Incomes - Expenses)
                </td>
                <td
                  className={`py-3 px-4 text-right ${
                    data.netProfit >= 0 ? "text-teal-600" : "text-rose-500"
                  }`}
                >
                  {fmt(data.netProfit)}
                </td>
              </tr>
            </tbody>
          </table>
        ) : (
          /* ═══════════════════════════════════════════════════════════════════ */
          /*                         USK VIEW                                */
          /* ═══════════════════════════════════════════════════════════════════ */
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-t border-b border-gray-100 bg-[#f8fafc] text-gray-500 font-medium">
                <th className="py-2.5 px-4 font-semibold text-gray-600">Particulars</th>
                <th className="py-2.5 px-4 text-right font-semibold text-gray-600">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50 font-normal">
              {/* Sale (+) */}
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 px-4 text-gray-700">Sale (+)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.saleTotal)}</td>
              </tr>

              {/* Credit Note (-) */}
              <tr className="bg-[#f8fafc]">
                <td className="py-2 px-4 text-gray-700">Credit Note (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.creditNote)}</td>
              </tr>

              {/* Sale FA (+) */}
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 px-4 text-gray-700">Sale FA (+)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.saleFA)}</td>
              </tr>

              {/* Purchase (-) */}
              <tr className="bg-[#f8fafc]">
                <td className="py-2 px-4 text-gray-700">Purchase (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.purchaseTotal)}</td>
              </tr>

              {/* Debit Note (+) */}
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 px-4 text-gray-700">Debit Note (+)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.debitNote)}</td>
              </tr>

              {/* Purchase FA (-) */}
              <tr className="bg-[#f8fafc]">
                <td className="py-2 px-4 text-gray-700">Purchase FA (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.purchaseFA)}</td>
              </tr>

              {/* Direct Expenses(-) Section Header */}
              <tr className="bg-[#f8fafc] font-medium text-gray-800">
                <td className="py-2.5 px-4" colSpan={2}>
                  Direct Expenses(-)
                </td>
              </tr>
              {/* Other Direct Expenses (-) */}
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 pl-9 pr-4 text-gray-600">Other Direct Expenses (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.otherDirectExpenses)}</td>
              </tr>
              {/* Payment-in Discount (-) */}
              <tr className="bg-[#f8fafc]">
                <td className="py-2 pl-9 pr-4 text-gray-600">Payment-in Discount (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.paymentInDiscount)}</td>
              </tr>

              {/* Tax Payable (-) Section Header */}
              <tr className="font-medium text-gray-800">
                <td className="py-2.5 px-4" colSpan={2}>
                  Tax Payable (-)
                </td>
              </tr>
              <tr className="bg-[#f8fafc]">
                <td className="py-2 pl-9 pr-4 text-gray-600">GST Payable (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.gstPayable)}</td>
              </tr>
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 pl-9 pr-4 text-gray-600">TCS Payable (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.tcsPayable)}</td>
              </tr>
              <tr className="bg-[#f8fafc]">
                <td className="py-2 pl-9 pr-4 text-gray-600">TDS Payable (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.tdsPayable)}</td>
              </tr>

              {/* Tax Receivable (+) Section Header */}
              <tr className="bg-[#f8fafc] font-medium text-gray-800">
                <td className="py-2.5 px-4" colSpan={2}>
                  Tax Receivable (+)
                </td>
              </tr>
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 pl-9 pr-4 text-gray-600">GST Receivable (+)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.gstReceivable)}</td>
              </tr>
              <tr className="bg-[#f8fafc]">
                <td className="py-2 pl-9 pr-4 text-gray-600">TCS Receivable (+)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.tcsReceivable)}</td>
              </tr>
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 pl-9 pr-4 text-gray-600">TDS Receivable (+)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.tdsReceivable)}</td>
              </tr>

              {/* Stocks */}
              <tr className="bg-[#f8fafc]">
                <td className="py-2 px-4 text-gray-700">Opening Stock (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.openingStock)}</td>
              </tr>
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 px-4 text-gray-700">Closing Stock (+)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.closingStock)}</td>
              </tr>
              <tr className="bg-[#f8fafc]">
                <td className="py-2 px-4 text-gray-700">Opening Stock FA (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.openingStockFA)}</td>
              </tr>
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 px-4 text-gray-700">Closing Stock FA (+)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.closingStockFA)}</td>
              </tr>

              {/* Gross Profit */}
              <tr className="border-t border-b border-gray-200 bg-white font-bold text-sm">
                <td className="py-3 px-4 text-[#263b57]">Gross Profit</td>
                <td className={`py-3 px-4 text-right ${data.grossProfit >= 0 ? "text-teal-600" : "text-rose-500"}`}>
                  {fmt(data.grossProfit)}
                </td>
              </tr>

              {/* Other Income (+) */}
              <tr className="bg-[#f8fafc]">
                <td className="py-2 px-4 text-gray-700">Other Income (+)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.otherIncome)}</td>
              </tr>

              {/* Indirect Expenses(-) Section Header */}
              <tr className="font-medium text-gray-800">
                <td className="py-2.5 px-4" colSpan={2}>
                  Indirect Expenses(-)
                </td>
              </tr>
              <tr className="bg-[#f8fafc]">
                <td className="py-2 pl-9 pr-4 text-gray-600">Other Expense</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.otherExpense)}</td>
              </tr>
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 pl-9 pr-4 text-gray-600">Loan Interest Expense</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.loanInterest)}</td>
              </tr>
              <tr className="bg-[#f8fafc]">
                <td className="py-2 pl-9 pr-4 text-gray-600">Loan Processing Fee Expense</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.loanProcessingFee)}</td>
              </tr>
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 pl-9 pr-4 text-gray-600">Loan Charges Expense</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.loanCharges)}</td>
              </tr>

              {/* Net Profit */}
              <tr className="border-t-2 border-b-2 border-gray-200 bg-white font-bold text-sm">
                <td className="py-3 px-4 text-[#263b57]">Net Profit</td>
                <td className={`py-3 px-4 text-right ${data.netProfit >= 0 ? "text-teal-600" : "text-rose-500"}`}>
                  {fmt(data.netProfit)}
                </td>
              </tr>
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
