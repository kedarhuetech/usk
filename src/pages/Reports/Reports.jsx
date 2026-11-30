import { useMemo, useState, useEffect } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import AllTransactionsReport from "./AllTransactionsReport";
import ProfitAndLossReport from "./ProfitAndLossReport";
import CashFlowReport from "./CashFlowReport";
import AllPartiesReport from "./AllPartiesReport";
import PartyReportByItem from "./PartyReportByItem";
import SalePurchaseByPartyReport from "./SalePurchaseByPartyReport";
import SalePurchaseByPartyGroupReport from "./SalePurchaseByPartyGroupReport";
import StockSummaryReport from "./StockSummaryReport";
import ItemReportByParty from "./ItemReportByParty";
import ItemWiseProfitAndLoss from "./ItemWiseProfitAndLoss";
import ItemCategoryWiseProfitAndLoss from "./ItemCategoryWiseProfitAndLoss";
import LowStockSummaryReport from "./LowStockSummaryReport";
import StockDetailReport from "./StockDetailReport";
import ItemDetailReport from "./ItemDetailReport";
import BillWiseProfitReport from "./BillWiseProfitReport";
import GSTR3BReport from "./GSTR3BReport";
import BalanceSheetReport from "./BalanceSheetReport";
import BatchExpiryReport from "./BatchExpiryReport";
import LoanStatementReport from "./LoanStatementReport";
import PartyWiseProfitAndLoss from "./PartyWiseProfitAndLoss";
import PartyStatementReport from "./PartyStatementReport";
import SalePurchaseOrdersReport from "./SalePurchaseOrdersReport";
import ExpenseReport from "./ExpenseReport";
import GSTRateReport from "./GSTRateReport";
import GSTReport from "./GSTReport";
import ReportPrintPreviewModal, { generateReportPdfBlob } from "../../components/Common/ReportPrintPreviewModal";
import { getEffectiveCompanyInfo } from "../../services/unifiedPrintService.js";
import { getCompanyProfile } from "../../services/companyProfileStorage.js";
import { calculateInvoiceSettlement } from "../../services/partyBalances.js";
import { getFinancialYearRange } from "../../utils/dateUtils.js";
import { readTransactionCollection, readTransactionValue, transactionStorageKeys } from "../../services/transactionRepository.js";
import { loadSalesInvoices, loadPurchaseBills } from "../../services/businessRecords.js";
import { transactionsDb } from "../../services/databaseRepository.js";
import { businessDataChangedEvent } from "../../services/businessDataChanged.js";
import { toast } from "../../components/Common/Toast.jsx";
import { isReportGroupVisible, isReportVisible } from "../../config/reportVisibility.js";
import {
  FiBarChart2,
  FiDownload,
  FiPrinter,
  FiSearch,
  FiShare2,
  FiMoreVertical,
  FiFilter,
} from "react-icons/fi";

const reportGroups = [
  {
    heading: "Transaction report",
    reports: [
      "Sale",
      "Purchase",
      "All Transactions",
      "Profit And Loss",
      "Bill Wise Profit",
      "Cash flow",
      "Balance Sheet",
    ],
  },
  {
    heading: "Party report",
    reports: [
      "Party Statement",
      "Party wise Profit & Loss",
      "All parties",
      "Party Report By Item",
      "Sale Purchase By Party",
      "Sale Purchase By Party Group",
    ],
  },
  {
    heading: "GST reports",
    reports: ["GSTR 3 B", "GSTR 4", "GSTR 9A", "Sale Summary By HSN"],
  },
  {
    heading: "Item/ Stock report",
    reports: [
      "Stock summary",
      "Item Batch Report",
      "Item Report By Party",
      "Item Wise Profit And Loss",
      "Item Category Wise Profit And Loss",
      "Low Stock Summary",
      "Stock Detail",
      "Item Detail",
    ],
  },
  {
    heading: "Taxes",
    reports: [
      "GST Report",
      "GST Rate Report",
      "Form No. 27EQ",
      "TCS Receivable",
      "TDS Payable",
      "TDS Receivable",
    ],
  },
  {
    heading: "Expense report",
    reports: ["Expense", "Expense Category Report"],
  },
  {
    heading: "Sale/ Purchase Order report",
    reports: ["Sale/Purchase Orders"],
  },
  { heading: "Loan Accounts", reports: ["Loan Statement"] },
];

const reportTitle = (name) =>
({
  Sale: "Sale Invoices",
  Purchase: "Purchase Bills",
  "All Transactions": "All Transactions",
}[name] || name);

const money = (value) =>
  `₹ ${Number(value || 0).toLocaleString("en-IN", {
    maximumFractionDigits: 2,
  })}`;

const localDate = (date = new Date()) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate()
  ).padStart(2, "0")}`;

const parseYmdDate = (val) => {
  if (!val) return "";
  if (typeof val === "string") {
    const s = val.trim();
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) {
      const [y, m, d] = s.split("-");
      return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
    }
    const dmySlash = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    if (dmySlash) return `${dmySlash[3]}-${dmySlash[2].padStart(2, "0")}-${dmySlash[1].padStart(2, "0")}`;
    const dmyDash = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/);
    if (dmyDash) return `${dmyDash[3]}-${dmyDash[2].padStart(2, "0")}-${dmyDash[1].padStart(2, "0")}`;
    if (s.includes("T") || s.includes("Z") || s.includes(" ")) {
      const d = new Date(s);
      if (!isNaN(d.getTime())) {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      }
    }
    const ymd = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (ymd) return `${ymd[1]}-${ymd[2].padStart(2, "0")}-${ymd[3].padStart(2, "0")}`;
    return s.slice(0, 10);
  }
  if (val instanceof Date && !isNaN(val.getTime())) {
    return `${val.getFullYear()}-${String(val.getMonth() + 1).padStart(2, "0")}-${String(val.getDate()).padStart(2, "0")}`;
  }
  return String(val);
};

const dateOf = (row) =>
  parseYmdDate(
    row.form?.invoiceDate ||
    row.invoiceDate ||
    row.transaction_date ||
    row.transactionDate ||
    row.form?.billDate ||
    row.billDate ||
    row.date ||
    row.createdAt
  );

const storeOf = (row) =>
  row.form?.firm ||
  row.form?.store ||
  row.form?.businessName ||
  row.firmName ||
  row.storeName ||
  "";

const userOf = (row) =>
  row.form?.user || row.form?.createdBy || row.createdBy || row.userName || "";

const amountOf = (row) =>
  Number(
    row.totals?.finalTotal ??
    row.totals?.grandTotal ??
    row.totalAmount ??
    row.total_amount ??
    row.amount ??
    row.subtotal ??
    (row.rows || row.items || []).reduce(
      (sum, line) =>
        sum +
        Number(
          line.amount ||
          line.totalAmount ||
          line.total_amount ||
          Number(line.qty || line.quantity || 0) *
          Number(line.price || line.unitPrice || line.unit_price || line.rate || 0)
        ),
      0
    )
  );

const receivedOf = (row) =>
  Number(
    row.totals?.received ??
    row.received ??
    row.paid ??
    row.paidAmount ??
    row.receivedAmount ??
    (row.payments || []).reduce(
      (sum, payment) => sum + Number(payment.amount || 0),
      0
    )
  );

const partyOf = (row) =>
  row.partyName ||
  row.party_name ||
  row.customerName ||
  row.customer_name ||
  row.supplierName ||
  row.form?.customer ||
  row.form?.partyName ||
  row.customer ||
  row.supplier ||
  row.party ||
  row.name ||
  "Cash Sale";

const referenceOf = (row) =>
  row.documentNumber ||
  row.document_number ||
  row.form?.invoiceNumber ||
  row.form?.billNumber ||
  row.invoiceNumber ||
  row.billNumber ||
  row.referenceNumber ||
  row.number ||
  row.id ||
  "";

const paymentTypeOf = (row) =>
  row.form?.paymentType ||
  row.paymentType ||
  row.payments?.map((payment) => payment.type).filter(Boolean).join(", ") ||
  "Cash";

const localList = (key) => readLocal(key);

const readLocal = (...keys) => {
  for (const key of keys) {
    try {
      return readTransactionCollection(key);
    } catch {
      // Ignore malformed local data.
    }
  }

  return [];
};

function navigateToEditTransaction(row, navigate) {
  const rawObj = row.raw || row || {};
  const t = String(rawObj.type || rawObj.transactionType || rawObj.reportType || row.reportType || row.type || "").toLowerCase();
  const cleanId = rawObj.id || row.id || rawObj.invoiceId;
  const targetDoc = { ...rawObj, id: cleanId };

  if (t === "sale order" || t === "sale_order") {
    navigate("/sales/sale-order", { state: { editOrder: targetDoc, editInvoice: targetDoc } });
  } else if (t === "purchase order" || t === "purchase_order") {
    navigate("/purchase-expense/purchase-order", { state: { editOrder: targetDoc, editPurchase: targetDoc } });
  } else if (t === "purchase" || t === "purchase bill" || t === "purchase_bill") {
    navigate("/purchase-expense/purchase-bills/new", { state: { editPurchase: targetDoc, editBill: targetDoc, editInvoice: targetDoc } });
  } else if (t === "payment-in" || t === "payment_in") {
    navigate("/sales/payment-in", { state: { editPayment: targetDoc, editInvoice: targetDoc } });
  } else if (t === "payment-out" || t === "payment_out") {
    navigate("/purchase-expense/payment-out", { state: { editPayment: targetDoc, editPurchase: targetDoc } });
  } else if (t === "expense") {
    navigate("/purchase-expense/expenses", { state: { editExpense: targetDoc, editInvoice: targetDoc } });
  } else if (t === "estimate" || t === "quotation") {
    navigate("/sales/estimate-quotation", { state: { editEstimate: targetDoc, editInvoice: targetDoc } });
  } else if (t === "proforma" || t === "proforma_invoice") {
    navigate("/sales/proforma-invoice", { state: { editProforma: targetDoc, editInvoice: targetDoc } });
  } else if (t === "delivery_challan" || t.includes("challan")) {
    navigate("/sales/delivery-challan", { state: { editChallan: targetDoc, editInvoice: targetDoc } });
  } else if (t === "credit_note" || t === "sale_return" || t.includes("credit note") || t.includes("sale return")) {
    navigate("/sales/sale-return-credit-note", { state: { editReturn: targetDoc, editInvoice: targetDoc } });
  } else if (t === "debit_note" || t === "purchase_return" || t.includes("debit note") || t.includes("purchase return")) {
    navigate("/purchase-expense/purchase-return", { state: { editReturn: targetDoc, editPurchase: targetDoc } });
  } else {
    navigate("/sales/sale-invoices/new", { state: { editInvoice: targetDoc } });
  }
}

function Reports({ defaultReport }) {
  const navigate = useNavigate();
  const location = useLocation();

  const getInitialReport = () => {
    if (defaultReport) return defaultReport;
    if (location.pathname.includes("profit-and-loss")) return "Profit And Loss";
    if (location.pathname.includes("bill-wise-profit")) return "Bill Wise Profit";
    if (location.pathname.includes("all-transactions")) return "All Transactions";
    if (location.pathname.includes("cash-flow")) return "Cash flow";
    if (location.pathname.includes("all-parties")) return "All parties";
    if (location.pathname.includes("party-report-by-item")) return "Party Report By Item";
    if (location.pathname.includes("sale-purchase-by-party-group")) return "Sale Purchase By Party Group";
    if (location.pathname.includes("sale-purchase-by-party")) return "Sale Purchase By Party";
    if (location.pathname.includes("stock-summary")) return "Stock summary";
    if (location.pathname.includes("item-report-by-party")) return "Item Report By Party";
    if (location.pathname.includes("item-category-wise-profit-and-loss")) return "Item Category Wise Profit And Loss";
    if (location.pathname.includes("item-wise-profit-and-loss")) return "Item Wise Profit And Loss";
    if (location.pathname.includes("low-stock-summary")) return "Low Stock Summary";
    if (location.pathname.includes("stock-detail")) return "Stock Detail";
    if (location.pathname.includes("item-detail")) return "Item Detail";
    if (location.pathname.includes("loan-statement")) return "Loan Statement";
    if (location.pathname.includes("balance-sheet")) return "Balance Sheet";
    if (location.pathname.includes("gst-rate-report")) return "GST Rate Report";
    if (location.pathname.includes("gst-report")) return "GST Report";
    if (location.pathname.includes("expense-category-report")) return "Expense Category Report";
    if (location.pathname.includes("expense")) return "Expense";
    return "Sale";
  };

  const [activeReport, setActiveReport] = useState(getInitialReport);

  useEffect(() => {
    if (defaultReport) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setActiveReport(defaultReport);
    } else if (location.pathname.includes("gstr-3b")) {
      setActiveReport("GSTR 3 B");
    } else if (location.pathname.includes("profit-and-loss")) {
      setActiveReport("Profit And Loss");
    } else if (location.pathname.includes("bill-wise-profit")) {
      setActiveReport("Bill Wise Profit");
    } else if (location.pathname.includes("all-transactions")) {
      setActiveReport("All Transactions");
    } else if (location.pathname.includes("cash-flow")) {
      setActiveReport("Cash flow");
    } else if (location.pathname.includes("balance-sheet")) {
      setActiveReport("Balance Sheet");
    } else if (location.pathname.includes("all-parties")) {
      setActiveReport("All parties");
    } else if (location.pathname.includes("party-report-by-item")) {
      setActiveReport("Party Report By Item");
    } else if (location.pathname.includes("sale-purchase-by-party-group")) {
      setActiveReport("Sale Purchase By Party Group");
    } else if (location.pathname.includes("sale-purchase-by-party")) {
      setActiveReport("Sale Purchase By Party");
    } else if (location.pathname.includes("stock-summary")) {
      setActiveReport("Stock summary");
    } else if (location.pathname.includes("item-report-by-party")) {
      setActiveReport("Item Report By Party");
    } else if (location.pathname.includes("item-category-wise-profit-and-loss")) {
      setActiveReport("Item Category Wise Profit And Loss");
    } else if (location.pathname.includes("item-wise-profit-and-loss")) {
      setActiveReport("Item Wise Profit And Loss");
    } else if (location.pathname.includes("low-stock-summary")) {
      setActiveReport("Low Stock Summary");
    } else if (location.pathname.includes("stock-detail")) {
      setActiveReport("Stock Detail");
    } else if (location.pathname.includes("item-detail")) {
      setActiveReport("Item Detail");
    } else if (location.pathname.includes("loan-statement")) {
      setActiveReport("Loan Statement");
    } else if (location.pathname.includes("party-statement")) {
      setActiveReport("Party Statement");
    } else if (location.pathname.includes("sale-purchase-orders") || location.pathname.includes("sale-purchase-order")) {
      setActiveReport("Sale/Purchase Orders");
    } else if (location.pathname.includes("gst-rate-report")) {
      setActiveReport("GST Rate Report");
    } else if (location.pathname.includes("gst-report")) {
      setActiveReport("GST Report");
    } else if (location.pathname.includes("expense-category-report")) {
      setActiveReport("Expense Category Report");
    } else if (location.pathname.includes("expense")) {
      setActiveReport("Expense");
    }
  }, [defaultReport, location.pathname]);
  const [search, setSearch] = useState("");
  const [period, setPeriod] = useState("This Month");

  const [from, setFrom] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(
      2,
      "0"
    )}-01`;
  });

  const [to, setTo] = useState(() => localDate());
  const [store, setStore] = useState("All Stores");
  const [user, setUser] = useState("All Users");
  const [chartOpen, setChartOpen] = useState(false);
  const [transactionType, setTransactionType] = useState("All Transaction");
  const [paymentFilter, setPaymentFilter] = useState("All Payment");
  const [printModalOpen, setPrintModalOpen] = useState(false);
  const [singlePrintRecord, setSinglePrintRecord] = useState(null);

  const isAllTransactions = activeReport === "All Transactions";
  const isPurchase = ["Purchase", "Purchase Bills"].includes(activeReport);

  const [sales, setSales] = useState(() => readLocal(transactionStorageKeys.sales));
  const [purchases, setPurchases] = useState(() => readLocal(transactionStorageKeys.purchases));
  const [paymentIns, setPaymentIns] = useState(() => readLocal(transactionStorageKeys.paymentIns));
  const [paymentOuts, setPaymentOuts] = useState(() => readLocal(transactionStorageKeys.paymentOuts));
  const [saleUi, setSaleUi] = useState(() => readTransactionValue(transactionStorageKeys.saleInvoiceUi, {}));
  const [allDbTransactions, setAllDbTransactions] = useState([]);

  useEffect(() => {
    let active = true;
    const reload = () => {
      if (active) {
        setSaleUi(readTransactionValue(transactionStorageKeys.saleInvoiceUi, {}));
      }
      transactionsDb.listAll()
        .then((records) => {
          if (active && Array.isArray(records)) {
            setAllDbTransactions(records);
            setPaymentIns(records.filter((t) => t.transactionType === "payment_in" || t.type === "payment_in"));
            setPaymentOuts(records.filter((t) => t.transactionType === "payment_out" || t.type === "payment_out"));
          }
        })
        .catch(() => {});
      loadSalesInvoices()
        .then((records) => {
          if (active && Array.isArray(records)) setSales(records);
        })
        .catch(() => {});
      loadPurchaseBills()
        .then((records) => {
          if (active && Array.isArray(records)) setPurchases(records);
        })
        .catch(() => {});
    };

    reload();

    window.addEventListener("focus", reload);
    window.addEventListener(businessDataChangedEvent, reload);
    window.addEventListener("storage", reload);
    return () => {
      active = false;
      window.removeEventListener("focus", reload);
      window.removeEventListener(businessDataChangedEvent, reload);
      window.removeEventListener("storage", reload);
    };
  }, []);

  const allLocalTransactions = useMemo(() => {
    if (allDbTransactions.length > 0) {
      return allDbTransactions.map((row) => {
        const rawType = (row.transactionType || row.type || "").toLowerCase();
        let reportType = "Sale";
        if (rawType === "purchase") reportType = "Purchase";
        else if (rawType.includes("sale_order") || rawType.includes("sale order")) reportType = "Sale Order";
        else if (rawType.includes("purchase_order") || rawType.includes("purchase order")) reportType = "Purchase Order";
        else if (rawType.includes("challan")) reportType = "Delivery Challan";
        else if (rawType.includes("credit") || rawType.includes("sale_return")) reportType = "Credit Note";
        else if (rawType.includes("debit") || rawType.includes("purchase_return")) reportType = "Debit Note";
        else if (rawType.includes("estimate") || rawType.includes("quotation")) reportType = "Estimate";
        else if (rawType.includes("proforma")) reportType = "Proforma Invoice";
        else if (rawType === "payment_in") reportType = "Payment-In";
        else if (rawType === "payment_out") reportType = "Payment-Out";
        else if (rawType === "expense") reportType = "Expense";
        return { ...row, reportType };
      });
    }

    return [
      ...sales.map((row) => ({ ...row, reportType: "Sale" })),
      ...purchases.map((row) => ({ ...row, reportType: "Purchase" })),
      ...paymentIns.map((row) => ({ ...row, reportType: "Payment-In" })),
      ...paymentOuts.map((row) => ({ ...row, reportType: "Payment-Out" })),
    ];
  }, [allDbTransactions, sales, purchases, paymentIns, paymentOuts]);

  const records = useMemo(() => {
    if (["Purchase", "Purchase Bills"].includes(activeReport)) {
      return purchases.map((row) => ({
        ...row,
        reportType: "Purchase",
      }));
    }

    if (["Sale", "Sale Invoices"].includes(activeReport)) {
      const deleted = new Set(Array.isArray(saleUi?.deleted) ? saleUi.deleted.map(String) : []);
      const cancelled = saleUi?.cancelled && typeof saleUi.cancelled === "object" ? saleUi.cancelled : {};
      const edits = saleUi?.edits && typeof saleUi.edits === "object" ? saleUi.edits : {};
      return sales
        .filter((row) => !row.isReturn && !deleted.has(String(row.id)) && !row.deleted && !row.isDeleted)
        .map((row) => {
          const localEdits = edits[row.id];
          const hasValidEdits = localEdits && (
            (Array.isArray(localEdits.rows) && localEdits.rows.length > 0) ||
            (Array.isArray(localEdits.items) && localEdits.items.length > 0) ||
            Boolean(localEdits.partyName || localEdits.customer)
          );
          return {
            ...row,
            ...(hasValidEdits ? localEdits : {}),
            cancelled: Boolean(cancelled[row.id] || row.cancelled),
            reportType: "Sale",
          };
        });
    }

    if (
      [
        "All Transactions",
        "Profit And Loss",
        "Cash flow",
      ].includes(activeReport)
    ) {
      return allLocalTransactions;
    }

    if (
      [
        "Sale/Purchase Orders",
        "Sale/ Purchase Orders",
        "Sale/ Purchase Order report",
      ].includes(activeReport)
    ) {
      return allLocalTransactions.filter((row) =>
        ["Sale Order", "Purchase Order"].includes(row.reportType)
      );
    }

    if (
      [
        "Expense",
        "Expense Category Report",
        "Expense report",
      ].includes(activeReport)
    ) {
      return localList("ledgerly:expenses.v1").map((row) => ({
        ...row,
        reportType: "Expense",
      }));
    }

    if (
      [
        // "All parties" handled by AllPartiesReport
        // "Party Statement" handled by PartyStatementReport
      ].includes(activeReport)
    ) {
      return readLocal("ledgerly:parties.v1").map((party) => ({
        ...party,
        reportType: "Party",
        createdAt: party.createdAt || party.updatedAt,
      }));
    }

    return [];
  }, [activeReport, purchases, sales, allLocalTransactions, saleUi]);

  const storeOptions = useMemo(
    () => [...new Set(records.map(storeOf).filter(Boolean))],
    [records]
  );

  const userOptions = useMemo(
    () => [...new Set(records.map(userOf).filter(Boolean))],
    [records]
  );

  const visible = useMemo(
    () =>
      records
        .filter((row) => {
          const date = dateOf(row);
          const amount = amountOf(row);
          const party = partyOf(row);
          const no = referenceOf(row);

          const typeMatches =
            transactionType === "All Transaction" ||
            row.reportType === transactionType;

          const paymentMatches =
            paymentFilter === "All Payment" ||
            paymentTypeOf(row) === paymentFilter;

          const dateMatches =
            (!from && !to) || (Boolean(date) && (!from || date >= from) && (!to || date <= to));

          return (
            dateMatches &&
            (store === "All Stores" || storeOf(row) === store) &&
            (user === "All Users" || userOf(row) === user) &&
            (activeReport !== "All Transactions" ||
              (typeMatches && paymentMatches)) &&
            `${party} ${no} ${row.reportType} ${amount}`
              .toLowerCase()
              .includes(search.trim().toLowerCase())
          );
        })
        .sort((a, b) => dateOf(b).localeCompare(dateOf(a))),
    [
      records,
      from,
      to,
      search,
      store,
      user,
      activeReport,
      transactionType,
      paymentFilter,
    ]
  );

  const getStatus = (row, amount, received) => {
    if (["Sale", "Purchase"].includes(row.reportType)) {
      const settlement = calculateInvoiceSettlement(row, {
        kind: row.reportType === "Purchase" ? "purchase" : "sale",
        payments: row.reportType === "Purchase" ? paymentOuts : paymentIns,
      });
      return settlement.paymentStatus;
    }
    if (row.reportType === "Sale Order" || row.reportType === "Purchase Order") {
      if (row.status === "Converted to Sale" || row.status === "Converted to Purchase") return row.status;
      const d = row.dueDate || row.date;
      if (row.status === "Open" && d && new Date(`${d}T23:59:59`) < new Date()) return "Order Overdue";
      return row.status || "Open";
    }
    if (
      ["Cancelled", "Unused", "Unpaid", "Partial", "Paid"].includes(
        row.status
      )
    ) {
      return row.status;
    }

    if (amount > 0) {
      if (received >= amount) return "Paid";
      if (received > 0) return "Partial";
      return "Unpaid";
    }

    return row.status || "—";
  };

  const getRowAmounts = (row) => {
    if (["Sale", "Purchase"].includes(row.reportType)) {
      const settlement = calculateInvoiceSettlement(row, {
        kind: row.reportType === "Purchase" ? "purchase" : "sale",
        payments: row.reportType === "Purchase" ? paymentOuts : paymentIns,
      });
      return {
        amount: settlement.total,
        received: settlement.paid,
        balance: settlement.outstanding,
        status: settlement.paymentStatus,
      };
    }
    const amount = amountOf(row);
    const received = receivedOf(row);
    return {
      amount,
      received,
      balance: Math.max(0, amount - received),
      status: getStatus(row, amount, received),
    };
  };

  const totals = visible.reduce(
    (sum, row) => {
      const { amount, received, balance } = getRowAmounts(row);

      sum.amount += amount;
      sum.received += received;
      sum.balance += balance;

      return sum;
    },
    { amount: 0, received: 0, balance: 0 }
  );

  const paidTotal = visible.reduce(
    (sum, row) => {
      const { amount, received } = getRowAmounts(row);
      return sum + Math.min(amount, received);
    },
    0
  );

  const unpaidTotal = visible.reduce(
    (sum, row) => sum + getRowAmounts(row).balance,
    0
  );

  const exportCsv = () => {
    const headings = [
      "Date",
      "Invoice no",
      "Party Name",
      "Transaction",
      "Payment Type",
      "Amount",
      "Balance",
      "Status",
    ];

    const lines = visible.map((row) => {
      const { amount, balance, status } = getRowAmounts(row);

      return [
        dateOf(row),
        referenceOf(row),
        partyOf(row),
        row.reportType || activeReport,
        paymentTypeOf(row),
        amount,
        balance,
        status,
      ];
    });

    const csv = [headings, ...lines]
      .map((line) =>
        line
          .map((value) => `"${String(value ?? "").replaceAll('"', '""')}"`)
          .join(",")
      )
      .join("\r\n");

    const url = URL.createObjectURL(
      new Blob(["\ufeff", csv], {
        type: "text/csv;charset=utf-8",
      })
    );

    const link = document.createElement("a");
    link.href = url;
    link.download = `${activeReport
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/g, "-")}-report.csv`;

    link.click();
    URL.revokeObjectURL(url);
  };

  const columns =
    activeReport === "All parties" || activeReport === "Party Statement"
      ? ["Party Name", "Phone", "Amount", "Updated"]
      : isAllTransactions
        ? [
            "#",
            "Date",
            "Ref. No.",
            "Party Name",
            "Category",
            "Type",
            "Total",
            "Received",
            "Balance",
            "Print / Share",
            "Status",
            "Actions",
          ]
          : isPurchase
            ? [
              "Date",
              "Invoice No.",
              "Party Name",
              "Payment Type",
              "Amount",
              "Balance Due",
              "Status",
              "Actions",
            ]
            : [
              "Date",
              "Invoice no",
              "Party Name",
              "Transaction",
              "Payment Type",
              "Amount",
              "Balance",
              "Status",
              "Actions",
            ];

  const statusClass = (status) => {
    if (status === "Paid" || status === "Overpaid / Advance") return "text-emerald-600";
    if (status === "Cancelled") return "text-rose-500";
    if (status === "Unused") return "text-sky-600";
    if (status === "Partial" || status === "Partially Paid") return "text-blue-600";
    return "text-orange-500";
  };

  const handleShare = async (invoiceNo, party, amount) => {
    const text = `${invoiceNo} | ${party} | ${money(amount)}`;

    if (navigator.share) {
      try {
        await navigator.share({
          title: `Transaction ${invoiceNo}`,
          text: `${party} - ${money(amount)}`,
        });
        return;
      } catch {}
    }

    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        toast.success("Transaction details copied to clipboard!");
        return;
      } catch {}
    }

    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    try {
      document.execCommand("copy");
      toast.success("Transaction details copied to clipboard!");
    } catch {}
    document.body.removeChild(textarea);
  };

  const cell = (content, className = "") => (
    <td
      className={`border-b border-slate-100 px-3 py-3 ${className}`}
    >
      {content}
    </td>
  );

  const handleReportSelect = (report) => {
    setActiveReport(report);
    setSearch("");
    setStore("All Stores");
    setUser("All Users");
    if (report === "All Transactions") {
      navigate("/reports/all-transactions", { replace: true });
    } else if (report === "Profit And Loss") {
      navigate("/reports/profit-and-loss", { replace: true });
    } else if (report === "Bill Wise Profit") {
      navigate("/reports/bill-wise-profit", { replace: true });
    } else if (report === "Cash flow") {
      navigate("/reports/cash-flow", { replace: true });
    } else if (report === "Balance Sheet") {
      navigate("/reports/balance-sheet", { replace: true });
    } else if (report === "All parties") {
      navigate("/reports/all-parties", { replace: true });
    } else if (report === "Party Report By Item") {
      navigate("/reports/party-report-by-item", { replace: true });
    } else if (report === "Sale Purchase By Party") {
      navigate("/reports/sale-purchase-by-party", { replace: true });
    } else if (report === "Sale Purchase By Party Group") {
      navigate("/reports/sale-purchase-by-party-group", { replace: true });
    } else if (report === "Stock summary") {
      navigate("/reports/stock-summary", { replace: true });
    } else if (report === "Item Report By Party") {
      navigate("/reports/item-report-by-party", { replace: true });
    } else if (report === "Item Category Wise Profit And Loss") {
      navigate("/reports/item-category-wise-profit-and-loss", { replace: true });
    } else if (report === "Item Wise Profit And Loss") {
      navigate("/reports/item-wise-profit-and-loss", { replace: true });
    } else if (report === "Low Stock Summary") {
      navigate("/reports/low-stock-summary", { replace: true });
    } else if (report === "Stock Detail") {
      navigate("/reports/stock-detail", { replace: true });
    } else if (report === "Item Detail") {
      navigate("/reports/item-detail", { replace: true });
    } else if (report === "Loan Statement") {
      navigate("/reports/loan-statement", { replace: true });
    } else if (report === "Expense") {
      navigate("/reports/expense", { replace: true });
    } else if (report === "Expense Category Report") {
      navigate("/reports/expense-category-report", { replace: true });
    } else if (report === "GST Rate Report") {
      navigate("/reports/gst-rate-report", { replace: true });
    } else if (report === "GST Report") {
      navigate("/reports/gst-report", { replace: true });
    } else {
      navigate("/reports", { replace: true });
    }
  };

  return (
    <div className="flex h-full min-h-0 overflow-hidden bg-[#eaf0f6] text-[#263b57]">
      {/* Report sidebar */}
      <aside className="hidden h-full min-h-0 w-[248px] shrink-0 overflow-y-auto border-r border-slate-200 bg-white md:block print:hidden">
        {reportGroups.filter((group) => isReportGroupVisible(group.heading)).map((group) => (
          <section key={group.heading}>
            <h2 className="sticky top-0 z-10 bg-[#eff8f7] px-3 py-3 text-sm font-medium text-slate-500">
              {group.heading}
            </h2>

            {group.reports.filter(isReportVisible).map((report) => (
              <button
                key={report}
                type="button"
                onClick={() => handleReportSelect(report)}
                className={`w-full border-l-4 px-4 py-3 text-left text-sm transition-colors ${activeReport === report
                    ? "border-sky-600 bg-slate-100 font-semibold text-[#263b57]"
                    : "border-transparent text-[#313b50] hover:bg-slate-50"
                  }`}
              >
                {report}
              </button>
            ))}
          </section>
        ))}
      </aside>

      {/* Main content wrapper */}
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Mobile Report Selector Bar (< md) */}
        <div className="flex md:hidden items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2.5 shrink-0 shadow-xs print:hidden z-10">
          <label htmlFor="mobile-report-select" className="text-xs font-bold text-slate-700 shrink-0">
            Select Report:
          </label>
          <select
            id="mobile-report-select"
            value={activeReport}
            onChange={(e) => handleReportSelect(e.target.value)}
            className="flex-1 min-w-0 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500 cursor-pointer"
          >
            {reportGroups
              .filter((group) => isReportGroupVisible(group.heading))
              .map((group) => (
                <optgroup key={group.heading} label={group.heading}>
                  {group.reports.filter(isReportVisible).map((report) => (
                    <option key={report} value={report}>
                      {report}
                    </option>
                  ))}
                </optgroup>
              ))}
          </select>
        </div>

        {/* Report Content */}
        <div className="flex-1 min-h-0 min-w-0 overflow-hidden flex flex-col">
      {activeReport === "All Transactions" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <AllTransactionsReport />
        </div>
      ) : activeReport === "Profit And Loss" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <ProfitAndLossReport />
        </div>
      ) : activeReport === "Bill Wise Profit" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <BillWiseProfitReport />
        </div>
      ) : activeReport === "Cash flow" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <CashFlowReport />
        </div>
      ) : activeReport === "Balance Sheet" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <BalanceSheetReport />
        </div>
      ) : activeReport === "GSTR 3 B" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <GSTR3BReport />
        </div>
      ) : activeReport === "Party Statement" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <PartyStatementReport />
        </div>
      ) : activeReport === "Party wise Profit & Loss" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <PartyWiseProfitAndLoss />
        </div>
      ) : activeReport === "All parties" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <AllPartiesReport />
        </div>
      ) : activeReport === "Party Report By Item" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <PartyReportByItem />
        </div>
      ) : activeReport === "Sale Purchase By Party" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <SalePurchaseByPartyReport />
        </div>
      ) : activeReport === "Sale Purchase By Party Group" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <SalePurchaseByPartyGroupReport />
        </div>
      ) : activeReport === "Item Batch Report" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white"><BatchExpiryReport /></div>
      ) : activeReport === "Stock summary" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <StockSummaryReport />
        </div>
      ) : activeReport === "Item Report By Party" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <ItemReportByParty />
        </div>
      ) : activeReport === "Item Category Wise Profit And Loss" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <ItemCategoryWiseProfitAndLoss />
        </div>
      ) : activeReport === "Item Wise Profit And Loss" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <ItemWiseProfitAndLoss />
        </div>
      ) : activeReport === "Low Stock Summary" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <LowStockSummaryReport />
        </div>
      ) : activeReport === "Stock Detail" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <StockDetailReport />
        </div>
      ) : activeReport === "Item Detail" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <ItemDetailReport />
        </div>
      ) : activeReport === "Loan Statement" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <LoanStatementReport />
        </div>
      ) : activeReport === "Sale/Purchase Orders" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <SalePurchaseOrdersReport />
        </div>
      ) : activeReport === "Expense" || activeReport === "Expense Category Report" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <ExpenseReport
            initialTab={
              activeReport === "Expense Category Report" ? "category" : "transactions"
            }
          />
        </div>
      ) : activeReport === "GST Rate Report" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <GSTRateReport />
        </div>
      ) : activeReport === "GST Report" ? (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-white">
          <GSTReport />
        </div>
      ) : (
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col gap-1.5 overflow-hidden p-1.5">
          <header className="flex min-h-[64px] items-center justify-between gap-3 rounded-md bg-white px-4">
            <h1 className="text-xl font-semibold">
              {reportTitle(activeReport)}
            </h1>

            {activeReport === "Sale" && (
              <button
                type="button"
                onClick={() => navigate("/sales/sale-invoices/new")}
                className="rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs sm:text-sm font-semibold text-white shadow-xs transition cursor-pointer"
              >
                ＋ Add Sale
              </button>
            )}

            {isPurchase && (
              <div className="flex gap-3">


                <button
                  type="button"
                  onClick={() =>
                    navigate("/purchase-expense/purchase-bills/new")
                  }
                  className="rounded-lg bg-blue-600 hover:bg-blue-700 px-4 py-2 text-xs sm:text-sm font-semibold text-white shadow-xs transition cursor-pointer"
                >
                  ＋ Add Purchase
                </button>
              </div>
            )}
          </header>

          {/* Filters */}
          <section
            className={`flex flex-wrap items-center gap-3 rounded-md bg-white px-4 py-4 ${isAllTransactions ? "min-h-[174px] content-start" : ""
              }`}
          >
            <span className="text-sm font-medium">
              {isPurchase ? "Filter by:" : ""}
            </span>

            <label className="rounded-full bg-sky-100 px-4 py-2 text-sm">
              <select
                aria-label="Report period"
                value={period}
                onChange={(event) => {
                  const selected = event.target.value;
                  setPeriod(selected);

                  const now = new Date();

                  if (selected === "This Month") {
                    const last = new Date(
                      now.getFullYear(),
                      now.getMonth() + 1,
                      0
                    );

                    setFrom(
                      `${now.getFullYear()}-${String(
                        now.getMonth() + 1
                      ).padStart(2, "0")}-01`
                    );

                    setTo(
                      `${last.getFullYear()}-${String(
                        last.getMonth() + 1
                      ).padStart(2, "0")}-${String(
                        last.getDate()
                      ).padStart(2, "0")}`
                    );
                  } else if (selected === "This Year") {
                    const fy = getFinancialYearRange(now);
                    setFrom(fy.startDate);
                    setTo(fy.endDate);
                  } else {
                    setFrom("");
                    setTo("");
                  }
                }}
                className="bg-transparent outline-none"
              >
                <option>This Month</option>
                <option>This Year</option>
                <option>All Time</option>
                <option>Custom</option>
              </select>
            </label>

            <div className="flex flex-wrap items-center gap-2 rounded-full bg-sky-100 px-4 py-2 text-sm">
              <span>▦</span>

              <input
                aria-label="Start date"
                type="date"
                value={from}
                onChange={(event) => {
                  setFrom(event.target.value);
                  setPeriod("Custom");
                }}
                className="w-[132px] bg-transparent outline-none"
              />

              <span>To</span>

              <input
                aria-label="End date"
                type="date"
                value={to}
                onChange={(event) => {
                  setTo(event.target.value);
                  setPeriod("Custom");
                }}
                className="w-[132px] bg-transparent outline-none"
              />
            </div>


            {isAllTransactions && (
              <div className="basis-full h-0" aria-hidden="true" />
            )}

            {isAllTransactions && (
              <>
                <label className="rounded border border-slate-300 px-4 py-2 text-sm">
                  <select
                    aria-label="Transaction type"
                    value={transactionType}
                    onChange={(event) =>
                      setTransactionType(event.target.value)
                    }
                    className="bg-transparent outline-none"
                  >
                    <option>All Transaction</option>

                    {[...new Set(records.map((row) => row.reportType))].map(
                      (type) => (
                        <option key={type}>{type}</option>
                      )
                    )}
                  </select>
                </label>

                <label className="rounded border border-slate-300 px-4 py-2 text-sm">
                  <select
                    aria-label="Payment filter"
                    value={paymentFilter}
                    onChange={(event) => setPaymentFilter(event.target.value)}
                    className="bg-transparent outline-none"
                  >
                    <option>All Payment</option>

                    {[...new Set(records.map(paymentTypeOf).filter(Boolean))].map(
                      (type) => (
                        <option key={type}>{type}</option>
                      )
                    )}
                  </select>
                </label>
              </>
            )}
          </section>

          {/* Summary cards: hidden for All Transactions */}
          {!isAllTransactions && (
            <section className="min-h-[145px] rounded-md bg-white p-4">
              {isPurchase ? (
                <div className="flex flex-wrap items-center gap-4">
                  {[
                    ["Paid", paidTotal, "bg-emerald-900/50 text-emerald-300"],
                    ["Unpaid", unpaidTotal, "bg-blue-900/60 text-blue-200"],
                    ["Total", totals.amount, "bg-blue-700 text-white"],
                  ].map(([label, amount, color], index) => (
                    <div
                      key={label}
                      className="flex items-center gap-4"
                    >
                      <div
                        className={`min-w-[190px] rounded-xl ${color} px-5 py-4`}
                      >
                        <p>{label}</p>
                        <strong className="text-xl">{money(amount)}</strong>
                      </div>

                      {index === 0 && <b className="text-2xl">+</b>}
                      {index === 1 && <b className="text-2xl">=</b>}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="inline-block min-w-[340px] rounded-lg border border-violet-200 bg-[#fcf9ff] px-4 py-3">
                  <p className="text-sm text-slate-500">
                    {activeReport === "Sale"
                      ? "Total Sales Amount"
                      : `Total ${reportTitle(activeReport)}`}
                  </p>

                  <p className="text-2xl font-bold">
                    {money(totals.amount)}
                  </p>

                  <p className="mt-4 text-sm text-slate-500">
                    Received:{" "}
                    <strong className="text-slate-700">
                      {money(totals.received)}
                    </strong>

                    <span className="mx-3 text-slate-300">|</span>

                    Balance:{" "}
                    <strong className="text-slate-700">
                      {money(totals.balance)}
                    </strong>
                  </p>
                </div>
              )}
            </section>
          )}

          {/* Transactions table */}
          <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-md bg-white">
            <div
              className={`flex min-h-[64px] flex-wrap items-center justify-between gap-3 px-4 ${isAllTransactions ? "min-h-[54px]" : ""
                }`}
            >
              <h2 className="text-lg font-semibold">Transactions</h2>

              <div className="flex items-center gap-4 text-slate-500">
                <label
                  className={`flex h-10 items-center gap-2 rounded-md border border-slate-300 px-3 ${isAllTransactions ? "w-[280px]" : ""
                    }`}
                >
                  <FiSearch />

                  <input
                    aria-label="Search report"
                    placeholder={
                      isAllTransactions
                        ? "Search"
                        : `Search ${activeReport.toLowerCase()}`
                    }
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    className="w-full bg-transparent text-sm outline-none placeholder:text-slate-400"
                  />
                </label>

                <button
                  type="button"
                  title="Toggle chart"
                  aria-label="Toggle chart"
                  onClick={() => setChartOpen((value) => !value)}
                  className={`text-xl ${chartOpen ? "text-sky-600" : ""
                    }`}
                >
                  <FiBarChart2 />
                </button>

                <button
                  type="button"
                  title="Download Excel-compatible CSV"
                  aria-label="Download report"
                  onClick={exportCsv}
                  className="rounded bg-emerald-600 px-2 py-1 text-xs font-bold text-white hover:bg-emerald-700 transition"
                >
                  xls
                </button>

                <button
                  type="button"
                  title="Download PDF report"
                  aria-label="Download PDF report"
                  onClick={() => {
                    try {
                      const company = getEffectiveCompanyInfo();
                      const profile = getCompanyProfile();
                      const durationStr = !from && !to
                        ? "All Dates"
                        : from && to
                        ? `From ${from} to ${to}`
                        : from
                        ? `From ${from}`
                        : `Up to ${to}`;
                      const res = generateReportPdfBlob({
                        title: `${activeReport} Report`,
                        companyName: company.name || "My Business",
                        phone: company.phone || "",
                        email: profile.emailId || profile.email || company.email || "",
                        gstin: company.gstin || "",
                        durationStr,
                        user,
                        records: visible,
                        totalLabel: `Total ${activeReport}:`,
                        calculatedTotal: totals.amount,
                        timestampStr: new Date().toLocaleDateString("en-IN"),
                        themeColor: company.themeColor || "#881337",
                        filename: `${(activeReport || "Report").replace(/[^a-zA-Z0-9_-]/g, "_")}_Report.pdf`,
                      });
                      res.save();
                      toast.success(`✓ ${activeReport} Report PDF downloaded!`);
                    } catch {
                      setPrintModalOpen(true);
                    }
                  }}
                  className="flex items-center gap-1 rounded bg-rose-600 px-2 py-1 text-xs font-bold text-white hover:bg-rose-700 transition"
                >
                  <FiDownload size={13} />
                  <span>PDF</span>
                </button>

                <button
                  type="button"
                  title="Print report"
                  aria-label="Print report"
                  onClick={() => setPrintModalOpen(true)}
                  className="flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition"
                >
                  <FiPrinter size={14} />
                  <span>Print</span>
                </button>
              </div>
            </div>

            {chartOpen && (
              <div className="mx-4 mb-3 rounded-md border border-slate-100 bg-slate-50 p-3">
                <p className="mb-2 text-sm text-slate-500">
                  {reportTitle(activeReport)} overview
                </p>

                <div className="flex h-20 items-end gap-2">
                  {visible.slice(0, 12).map((row, index) => {
                    const amount = amountOf(row);

                    const max = Math.max(
                      1,
                      ...visible.map((item) => amountOf(item))
                    );

                    return (
                      <div
                        key={row.id || index}
                        title={money(amount)}
                        className="min-w-3 flex-1 rounded-t bg-sky-500"
                        style={{
                          height: `${Math.max(5, (amount / max) * 100)}%`,
                        }}
                      />
                    );
                  })}
                </div>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-auto px-3 pb-3">
              <table
                className={`w-full ${isAllTransactions
                    ? "min-w-[1180px]"
                    : "min-w-[760px]"
                  } border-collapse text-left text-sm`}
              >
                <thead className="sticky top-0 z-[1] bg-slate-50 text-slate-500">
                  <tr>
                    {columns.map((column) => (
                      <th
                        key={column}
                        className="whitespace-nowrap border-b border-slate-200 px-3 py-3 font-semibold"
                      >
                        {column}

                        {!["Actions", "Print / Share"].includes(column) && (
                          <span className="ml-2 inline-flex text-slate-400">
                            {isAllTransactions ? (
                              <FiFilter size={13} />
                            ) : (
                              "▽"
                            )}
                          </span>
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>

                <tbody>
                  {visible.map((row, index) => {
                    const { amount, received, balance, status } = getRowAmounts(row);
                    const party = partyOf(row);
                    const invoiceNo = referenceOf(row) || index + 1;
                    const type = row.reportType || activeReport;

                    const isIncoming = [
                      "Sale",
                      "Sale Order",
                      "Payment-In",
                      "Cash Increase",
                    ].includes(type);

                    const isOutgoing = [
                      "Purchase",
                      "Purchase Order",
                      "Payment-Out",
                      "Expense",
                      "Credit Note",
                      "Cash Decrease",
                    ].includes(type);

                    const incomingAmount = isIncoming
                      ? ["Payment-In", "Cash Increase"].includes(type)
                        ? amount
                        : received
                      : 0;

                    const outgoingAmount = isOutgoing
                      ? [
                        "Payment-Out",
                        "Expense",
                        "Credit Note",
                        "Cash Decrease",
                      ].includes(type)
                        ? amount
                        : received
                      : 0;

                    return (
                      <tr
                        key={`${row.id || invoiceNo}-${index}`}
                        className="odd:bg-white even:bg-slate-50/70 hover:bg-sky-50"
                      >
                        {activeReport === "All parties" ||
                          activeReport === "Party Statement" ? (
                          <>
                            {cell(party)}
                            {cell(row.phone || "—")}
                            {cell(money(row.openingBalance || 0))}
                            {cell(row.updatedAt?.slice(0, 10) || "—")}
                          </>
                        ) : isAllTransactions ? (
                          <>
                            {cell(index + 1)}
                            {cell(
                              dateOf(row) || "—",
                              "whitespace-nowrap"
                            )}
                            {cell(invoiceNo, "text-right")}
                            {cell(party)}
                            {cell(row.category || row.form?.category || "—")}
                            {cell(type)}

                            {cell(
                              amount != null && !isNaN(amount) ? money(amount) : "—",
                              "whitespace-nowrap text-right"
                            )}

                            {cell(
                              received != null && !isNaN(received) ? money(received) : "—",
                              "whitespace-nowrap text-right"
                            )}

                            {cell(
                              balance != null && !isNaN(balance) ? money(balance) : "—",
                              "whitespace-nowrap text-right"
                            )}

                            {cell(
                              <div className="flex items-center gap-3 text-slate-500">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const inv = row.raw || row.source || row;
                                    if (inv) {
                                      navigate("/sales/sale-invoices/preview", {
                                        state: { invoice: inv, printAfterOpen: true },
                                      });
                                    } else {
                                      setPrintModalOpen(true);
                                    }
                                  }}
                                  title="Print transaction"
                                  aria-label="Print transaction"
                                  className="hover:text-sky-600"
                                >
                                  <FiPrinter size={19} />
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    handleShare(invoiceNo, party, amount)
                                  }
                                  title="Share transaction"
                                  aria-label="Share transaction"
                                  className="hover:text-sky-600"
                                >
                                  <FiShare2 size={18} />
                                </button>
                              </div>
                            )}

                            {cell(
                              status,
                              `font-medium ${statusClass(status)}`
                            )}

                            {cell(
                              <button
                                type="button"
                                title="More actions"
                                aria-label="More actions"
                                onClick={() => setPrintModalOpen(true)}
                                className="text-slate-500 hover:text-sky-600"
                              >
                                <FiMoreVertical size={18} />
                              </button>
                            )}
                          </>
                        ) : isPurchase ? (
                          <>
                            {cell(dateOf(row) || "—")}
                            {cell(invoiceNo, "text-right")}
                            {cell(party)}
                            {cell(paymentTypeOf(row))}
                            {cell(
                              amount != null && !isNaN(amount) ? money(amount) : "—",
                              "text-right"
                            )}
                            {cell(
                              balance != null && !isNaN(balance) ? money(balance) : "—",
                              "text-right"
                            )}
                            {cell(
                              status,
                              `font-medium ${statusClass(status)}`
                            )}
                            {cell(
                              <div className="flex items-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => navigateToEditTransaction(row, navigate)}
                                  className="text-slate-500 hover:text-sky-600 font-medium"
                                  title="View or Edit purchase bill"
                                >
                                  View/Edit
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const inv = row.raw || row.source || row;
                                    setSinglePrintRecord(inv);
                                    setPrintModalOpen(true);
                                  }}
                                  className="text-slate-500 hover:text-sky-600 font-medium"
                                  title="Print purchase bill"
                                >
                                  Print
                                </button>
                              </div>
                            )}
                          </>
                        ) : (
                          <>
                            {cell(dateOf(row) || "—")}
                            {cell(invoiceNo, "text-right")}
                            {cell(party)}
                            {cell(type)}
                            {cell(paymentTypeOf(row))}
                            {cell(
                              amount != null && !isNaN(amount) ? money(amount) : "—",
                              "text-right"
                            )}
                            {cell(
                              balance != null && !isNaN(balance) ? money(balance) : "—",
                              "text-right"
                            )}
                            {cell(
                              status,
                              `font-medium ${statusClass(status)}`
                            )}
                            {cell(
                              <button
                                type="button"
                                onClick={() => navigateToEditTransaction(row, navigate)}
                                className="text-slate-500 hover:text-sky-600 font-medium"
                              >
                                View/Edit
                              </button>
                            )}
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              {visible.length === 0 && (
                <div className="grid min-h-40 place-items-center text-sm text-slate-500">
                  {records.length
                    ? "No transactions match these filters."
                    : "No report data to show yet."}
                </div>
              )}
            </div>
          </section>
          <ReportPrintPreviewModal
            isOpen={printModalOpen}
            onClose={() => {
              setPrintModalOpen(false);
              setSinglePrintRecord(null);
            }}
            title={singlePrintRecord ? (isPurchase ? "Purchase Bill" : "Sale Invoice") : `${activeReport} Report`}
            dateFrom={singlePrintRecord ? undefined : from}
            dateTo={singlePrintRecord ? undefined : to}
            user={user}
            records={singlePrintRecord ? [singlePrintRecord] : visible}
            totalLabel={singlePrintRecord ? "Total Amount:" : `Total ${activeReport}:`}
            totalAmount={singlePrintRecord ? amountOf(singlePrintRecord) : totals.amount}
          />
        </div>
      )}
        </div>
      </div>
    </div>
  );
}

export default Reports;
