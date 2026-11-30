import { useState, useEffect } from "react";
import * as XLSX from "xlsx";
import { FiPrinter, FiChevronDown, FiChevronUp } from "react-icons/fi";
import { RiFileExcel2Line } from "react-icons/ri";
import { isDatabaseMode } from "../../services/dataStorageConfig";
import { transactionsDb } from "../../services/databaseRepository";
import { readTransactionCollection } from "../../services/transactionRepository.js";
import { apiRequest } from "../../services/apiClient.js";
import { calculateProfitAndLoss, fetchAllPeriodTransactions, buildProfitAndLossPrintRows } from "../../services/profitAndLossCalculations.js";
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

const fmt = (n) => n === null || n === undefined
  ? "Not available"
  : `₹ ${Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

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

  const [reportState, setReportState] = useState({ status: "loading", data: null, error: "" });

  // Fetch the selected period from the authenticated database API or explicit local mode.
  useEffect(() => {
    let mounted = true;
    const loadReport = async () => {
      setReportState({ status: "loading", data: null, error: "" });
      try {
        let transactions;
        let expenseCategories;
        if (isDatabaseMode()) {
          [transactions, expenseCategories] = await Promise.all([
            fetchAllPeriodTransactions((params) => transactionsDb.listPage(params), { from, to }),
            apiRequest("/expense-categories").then((categories) => {
              if (!Array.isArray(categories)) throw new Error("Expense categories API returned an invalid response.");
              return categories;
            }),
          ]);
        } else {
          transactions = [
            ...readLocal("ledgerly:saleInvoices.v1"),
            ...readLocal("ledgerly:purchaseBills.v1"),
            ...readLocal("ledgerly:saleReturns.v1"),
            ...readLocal("ledgerly:purchaseReturns.v1", "ledgerly:purchaseReturnsDebitNotes.v1"),
            ...readLocal("ledgerly:expenses.v1"),
            ...readLocal("ledgerly:paymentIns.v1"),
            ...readLocal("ledgerly:paymentOuts.v1"),
          ];
          expenseCategories = readLocal("ledgerly:expenseCategories.v1");
        }
        const data = calculateProfitAndLoss({ transactions, expenseCategories, from, to });
        if (mounted) setReportState({ status: "ready", data, error: "" });
      } catch (error) {
        if (mounted) setReportState({ status: "error", data: null, error: error.message || "Could not load Profit & Loss data." });
      }
    };
    loadReport();
    const onDataChange = () => {
      setRefreshTrigger((prev) => prev + 1);
    };
    window.addEventListener("ledgerly:business-data-changed", onDataChange);
    window.addEventListener("storage", onDataChange);
    return () => {
      mounted = false;
      window.removeEventListener("ledgerly:business-data-changed", onDataChange);
      window.removeEventListener("storage", onDataChange);
    };
  }, [from, to, refreshTrigger]);

  const data = reportState.data;

  /* ── export ── */
  const handleExcel = () => {
    if (!data) return;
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
        ["    Net Purchases (reference only; not added to snapshot COGS)", data.netPurchase],
        ["    Sale Line Cost Snapshots", data.salesCost],
        ["    Sale Return Cost Reversals", -data.saleReturnCost],
        ["    Historical Opening Stock", "Not available"],
        ["    Historical Closing Stock", "Not available"],
        ["  Direct Expenses", data.directExpensesTotal],
        ["  Indirect Expenses", data.indirectExpensesTotal],
        ["  Unclassified Expenses", data.unclassifiedExpenseAmount],
        ["    Cost of Financing", data.costOfFinancing],
        ["    Other Expenses", data.otherExpense],
        ["Net Profit (Incomes - Expenses)", data.netProfit],
      ];
    } else {
      rows = [
        ["Particulars", "Amount"],
        ["Gross Sales (including POS)", data.grossSales],
        ["Less: Sales Returns", -data.saleReturns],
        ["Less: Sales Tax", -data.gstPayable],
        ["Net Sales", data.netSales],
        ["Cost of Goods Sold (historical line snapshots)", -data.costOfGoodsSold],
        ["Direct Expenses", -data.directExpense],
        ["Payment-in Discounts", -data.paymentInDiscount],
        ["Supplier Discounts Received", data.paymentOutDiscount],
        ["Indirect Expenses", -data.indirectExpensesTotal],
        ["Unclassified Expenses", -data.unclassifiedExpenseAmount],
        ["Net Profit", data.netProfit],
        ["Net Purchases (reference only)", data.netPurchase],
        ["Historical Opening Stock", "Not available"],
        ["Historical Closing Stock", "Not available"],
      ];
    }
    const ws = XLSX.utils.aoa_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Profit & Loss");
    XLSX.writeFile(wb, `ProfitAndLoss_${view}_${from}_to_${to}.xlsx`);
  };

  const handlePrint = () => {
    if (!data) return;
    const rows = buildProfitAndLossPrintRows(data);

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
        { label: "Net Sales", value: fmt(data.netSales) },
        { label: "Other Income", value: fmt(data.otherIncome) },
        { label: "Cost of Goods Sold", value: fmt(data.costOfGoodsSold) },
        { label: "Direct Expenses", value: fmt(data.directExpense) },
        { label: "Payment-in Discounts", value: fmt(data.paymentInDiscount) },
        { label: "Indirect Expenses", value: fmt(data.indirectExpensesTotal) },
        { label: "Unclassified Expenses", value: fmt(data.unclassifiedExpenseAmount) },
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
            disabled={reportState.status !== "ready"}
            title="Export to Excel"
            type="button"
            className="flex h-9 w-9 items-center justify-center rounded-full border border-gray-200 bg-white text-emerald-600 shadow-xs hover:bg-emerald-50 transition-colors"
          >
            <RiFileExcel2Line className="h-4 w-4" />
          </button>
          {/* Print */}
          <button
            onClick={handlePrint}
            disabled={reportState.status !== "ready"}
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
        {reportState.status === "loading" ? (
          <div role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-5 text-sm text-blue-900">Loading Profit &amp; Loss data for {from} through {to}…</div>
        ) : reportState.status === "error" ? (
          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-5 text-sm text-rose-900">Profit &amp; Loss data could not be verified. No financial totals are shown. {reportState.error}</div>
        ) : (
          <>
          {data?.warnings?.length > 0 && (
            <div role="alert" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
              <strong>Report limitations and data-quality warnings</strong>
              <ul className="mt-2 list-inside list-disc space-y-1">{data.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
              <p className="mt-2 font-semibold">Profit uses available historical transaction cost snapshots. Missing cost rows make the result incomplete. Unclassified expenses are still subtracted from net profit.</p>
            </div>
          )}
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
                          Historical Cost Details
                        </td>
                        <td className="py-2 px-4 text-right font-medium text-rose-500">
                          {"—"}
                        </td>
                      </tr>

                      {openSections.purchaseAccounts && (
                        <>
                          <tr className="hover:bg-slate-50/50">
                            <td className="py-2 pl-24 pr-4 text-gray-600 flex items-center gap-2">
                              <span className="text-gray-400 text-xs">•</span>
                              Cost on Sales Lines
                            </td>
                            <td className="py-2 px-4 text-right text-rose-500 font-medium">
                              {fmt(data.salesCost)}
                            </td>
                          </tr>
                          <tr className="hover:bg-slate-50/50">
                            <td className="py-2 pl-24 pr-4 text-gray-600 flex items-center gap-2">
                              <span className="text-gray-400 text-xs">•</span>
                              Cost Reversed by Sale Returns
                            </td>
                            <td className="py-2 px-4 text-right text-teal-600 font-medium">
                              {fmt(-data.saleReturnCost)}
                            </td>
                          </tr>
                          <tr className="hover:bg-slate-50/50">
                            <td className="py-2 pl-24 pr-4 text-gray-600 flex items-center gap-2"><span className="text-gray-400 text-xs">•</span>Net Purchases (reference only)</td>
                            <td className="py-2 px-4 text-right text-slate-500 font-medium">{fmt(data.netPurchase)}</td>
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
                      {fmt(data.indirectExpensesTotal + data.unclassifiedExpenseAmount)}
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
                      <tr className="hover:bg-slate-50/50">
                        <td className="py-2 pl-16 pr-4 text-gray-600 flex items-center gap-2"><span className="text-gray-400 text-xs">•</span>Unclassified Expenses</td>
                        <td className="py-2 px-4 text-right text-rose-500 font-medium">{fmt(data.unclassifiedExpenseAmount)}</td>
                      </tr>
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
                <td className="py-2 px-4 text-gray-700">Gross Sales (including POS) (+)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.grossSales)}</td>
              </tr>

              {/* Credit Note (-) */}
              <tr className="bg-[#f8fafc]">
                <td className="py-2 px-4 text-gray-700">Sales Returns / Credit Notes (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.saleReturns)}</td>
              </tr>

              {/* Sale FA (+) */}
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 px-4 text-gray-700">Additional Sale Charges (+)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.saleFA)}</td>
              </tr>

              {/* Purchase (-) */}
              <tr className="bg-[#f8fafc]">
                <td className="py-2 px-4 text-gray-700">Cost of Goods Sold — historical line costs (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.costOfGoodsSold)}</td>
              </tr>

              {/* Debit Note (+) */}
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 px-4 text-gray-700">Net Purchases (reference only)</td>
                <td className="py-2 px-4 text-right font-medium text-slate-600">{fmt(data.netPurchase)}</td>
              </tr>

              {/* Purchase FA (-) */}
              <tr className="bg-[#f8fafc]">
                <td className="py-2 px-4 text-gray-700">Opening / Closing Stock Valuation</td>
                <td className="py-2 px-4 text-right font-medium text-slate-500">Not available</td>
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
                <td className="py-2 pl-9 pr-4 text-gray-600">GST Payable (already netted from sales)</td>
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
                <td className="py-2 px-4 text-gray-700">Opening Stock (memo only)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.openingStock)}</td>
              </tr>
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 px-4 text-gray-700">Closing Stock (memo only)</td>
                <td className="py-2 px-4 text-right font-medium text-teal-600">{fmt(data.closingStock)}</td>
              </tr>
              <tr className="bg-[#f8fafc]">
                <td className="py-2 px-4 text-gray-700">Opening Stock FA (memo only)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.openingStockFA)}</td>
              </tr>
              <tr className="hover:bg-slate-50/50">
                <td className="py-2 px-4 text-gray-700">Closing Stock FA (memo only)</td>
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
                <td className="py-2 pl-9 pr-4 text-gray-600">Unclassified Expenses (-)</td>
                <td className="py-2 px-4 text-right font-medium text-rose-500">{fmt(data.unclassifiedExpenseAmount)}</td>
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
          </>
        )}
      </div>
    </div>
  );
}
