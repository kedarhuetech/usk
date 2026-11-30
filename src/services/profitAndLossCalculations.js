const normalizeType = (value) => String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");

export function parseReportDate(value) {
  if (!value) return "";
  const text = String(value).trim();
  const match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)
    || (() => {
      const dmy = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
      return dmy ? [dmy[0], dmy[3], dmy[2], dmy[1]] : null;
    })();
  if (!match) return "";
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function transactionTypeOf(record = {}) {
  return normalizeType(record.transactionType || record.transaction_type || record.type);
}

function recordDate(record) {
  return parseReportDate(record?.transactionDate || record?.transaction_date || record?.date
    || record?.form?.invoiceDate || record?.form?.billDate || record?.createdAt);
}

function isCancelled(record) {
  const state = String(record?.status || record?.paymentStatus || record?.payment_status || "").trim().toLowerCase();
  return Boolean(record?.cancelled || record?.isCancelled || record?.is_cancelled
    || ["cancelled", "canceled", "void", "deleted"].includes(state));
}

function amountOf(record) {
  const candidates = [record?.totals?.finalTotal, record?.totals?.grandTotal, record?.totalAmount,
    record?.total_amount, record?.total, record?.amount, record?.form?.grandTotal, record?.form?.amount];
  const value = candidates.find((entry) => entry !== undefined && entry !== null && entry !== "");
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : 0;
}

function taxOf(record) {
  const candidates = [record?.totals?.totalTax, record?.totals?.tax, record?.totals?.gst,
    record?.taxAmount, record?.tax_amount, record?.form?.taxAmount];
  const value = candidates.find((entry) => entry !== undefined && entry !== null && entry !== "");
  if (value !== undefined) return Number.isFinite(Number(value)) ? Number(value) : 0;
  return Number(record?.totals?.cgst || 0) + Number(record?.totals?.sgst || 0) + Number(record?.totals?.igst || 0);
}

function expenseCategoryOf(record) {
  const direct = record?.category || record?.expenseCategory || record?.form?.category;
  if (direct) return String(direct).trim();
  const notes = String(record?.notes || record?.description || "");
  return notes.match(/(?:^|\|\s*)Category:\s*([^|\r\n]+)/i)?.[1]?.trim() || "";
}

function lineRows(record) {
  return Array.isArray(record?.rows) ? record.rows : Array.isArray(record?.items) ? record.items : [];
}

function costForLines(records, { reverse = false } = {}) {
  let total = 0;
  let missingCostCount = 0;
  let invalidQuantityCount = 0;
  for (const record of records) {
    for (const line of lineRows(record)) {
      const quantityValue = line.qty ?? line.quantity;
      const quantity = Number(quantityValue);
      if (!Number.isFinite(quantity) || quantity < 0) {
        invalidQuantityCount += 1;
        continue;
      }
      if (quantity === 0) continue;
      const costValue = line.purchasePrice ?? line.purchase_price;
      const unitCost = Number(costValue);
      if (costValue === undefined || costValue === null || costValue === "" || !Number.isFinite(unitCost) || unitCost < 0) {
        missingCostCount += 1;
        continue;
      }
      // A zero database default cannot be distinguished from a genuine zero cost.
      if (unitCost === 0) {
        missingCostCount += 1;
        continue;
      }
      const freeQuantity = Number(line.freeQty ?? line.free_qty ?? 0);
      const consumedQty = quantity + (Number.isFinite(freeQuantity) && freeQuantity > 0 ? freeQuantity : 0);
      total += consumedQty * unitCost * (reverse ? -1 : 1);
    }
  }
  return { total, missingCostCount, invalidQuantityCount };
}

function normalizeExpenseType(value) {
  const type = normalizeType(value).replace(/_/g, "");
  if (type === "direct" || type === "directexpense") return "direct";
  if (type === "indirect" || type === "indirectexpense") return "indirect";
  return "unknown";
}

export function calculateProfitAndLoss({ transactions = [], expenseCategories = [], from, to } = {}) {
  const start = parseReportDate(from);
  const end = parseReportDate(to);
  if (!start || !end || start > end) throw new Error("Choose a valid report period with the start date on or before the end date.");

  const warnings = [];
  const excludedDates = [];
  const unique = new Map();
  for (const record of Array.isArray(transactions) ? transactions : []) {
    if (!record) continue;
    const id = String(record.id ?? "").trim();
    const key = id || `${transactionTypeOf(record)}:${recordDate(record)}:${record.documentNumber || record.number || unique.size}`;
    if (!unique.has(key)) unique.set(key, record);
  }

  const periodRecords = [];
  for (const record of unique.values()) {
    const date = recordDate(record);
    if (!date) {
      excludedDates.push(record);
      continue;
    }
    if (date >= start && date <= end) periodRecords.push(record);
  }
  if (excludedDates.length) warnings.push(`${excludedDates.length} transaction(s) with missing or invalid dates were excluded.`);

  const active = (types) => periodRecords.filter((record) => types.includes(transactionTypeOf(record)) && !isCancelled(record));
  const sales = active(["sale", "pos", "sale_invoice", "pos_sale"]);
  const saleReturns = active(["credit_note", "sale_return", "salesreturn"]);
  const purchases = active(["purchase", "purchase_bill"]);
  const purchaseReturns = active(["debit_note", "purchase_return", "purchasereturn"]);
  const expenses = active(["expense", "expenses"]);
  const paymentIns = active(["payment_in", "paymentin"]);
  const paymentOuts = active(["payment_out", "paymentout"]);

  const grossSales = sales.reduce((sum, record) => sum + amountOf(record), 0);
  const saleReturnsTotal = saleReturns.reduce((sum, record) => sum + amountOf(record), 0);
  const salesTax = sales.reduce((sum, record) => sum + taxOf(record), 0);
  const saleReturnTax = saleReturns.reduce((sum, record) => sum + taxOf(record), 0);
  const netSales = grossSales - saleReturnsTotal - salesTax + saleReturnTax;
  const grossPurchases = purchases.reduce((sum, record) => sum + amountOf(record), 0);
  const purchaseReturnsTotal = purchaseReturns.reduce((sum, record) => sum + amountOf(record), 0);
  const purchaseTax = purchases.reduce((sum, record) => sum + taxOf(record), 0);
  const purchaseReturnTax = purchaseReturns.reduce((sum, record) => sum + taxOf(record), 0);
  const netPurchases = grossPurchases - purchaseReturnsTotal;

  const categoryMap = new Map((Array.isArray(expenseCategories) ? expenseCategories : []).map((category) => [
    String(typeof category === "string" ? category : category?.categoryName || category?.name || "").trim().toLowerCase(), normalizeExpenseType(category?.expenseType || category?.expense_type),
  ]).filter(([name]) => name));
  const directExpenseRecords = [];
  const indirectExpenseRecords = [];
  const unclassifiedExpenses = [];
  for (const expense of expenses) {
    const name = expenseCategoryOf(expense);
    const classification = categoryMap.get(name.toLowerCase());
    if (classification === "direct") directExpenseRecords.push({ record: expense, name });
    else if (classification === "indirect") indirectExpenseRecords.push({ record: expense, name });
    else unclassifiedExpenses.push(expense);
  }

  const sumExpenses = (entries) => entries.reduce((sum, entry) => sum + amountOf(entry.record), 0);
  const directExpensesAmount = sumExpenses(directExpenseRecords);
  const indirectExpensesAmount = sumExpenses(indirectExpenseRecords);
  const unclassifiedExpenseAmount = unclassifiedExpenses.reduce((sum, record) => sum + amountOf(record), 0);
  const directCategoryMap = new Map();
  for (const entry of directExpenseRecords) directCategoryMap.set(entry.name, (directCategoryMap.get(entry.name) || 0) + amountOf(entry.record));
  const directCategories = [...directCategoryMap].map(([name, amount]) => ({ name, amount }));

  const saleCost = costForLines(sales);
  const returnedCost = costForLines(saleReturns, { reverse: true });
  const costMissingCount = saleCost.missingCostCount + returnedCost.missingCostCount;
  const invalidQuantityCount = saleCost.invalidQuantityCount + returnedCost.invalidQuantityCount;
  const costOfGoodsSold = saleCost.total + returnedCost.total;
  if (costMissingCount) warnings.push(`${costMissingCount} sale/return line(s) have no usable historical unit cost. COGS and profit are incomplete.`);
  if (invalidQuantityCount) warnings.push(`${invalidQuantityCount} sale/return line(s) have an invalid or negative quantity and were excluded from COGS.`);
  if (unclassifiedExpenses.length) warnings.push(`${unclassifiedExpenses.length} expense(s) have no category classification from the business expense categories. Their amounts are included in net profit as unclassified expenses.`);

  const discountOf = (record) => {
    const value = Number(record.discountAmount ?? record.discount_amount ?? record.discount ?? record.form?.discount ?? 0);
    return Number.isFinite(value) && value > 0 ? value : 0;
  };
  const paymentInDiscount = paymentIns.reduce((sum, record) => sum + discountOf(record), 0);
  const paymentOutDiscount = paymentOuts.reduce((sum, record) => sum + discountOf(record), 0);
  const otherIncome = paymentOutDiscount;
  const grossProfit = netSales - costOfGoodsSold - directExpensesAmount - paymentInDiscount;
  const netProfit = grossProfit + otherIncome - indirectExpensesAmount - unclassifiedExpenseAmount;

  // The schema has only current item stock/cost and no dated inventory valuation ledger.
  // Never derive historical stock values from today's item master.
  warnings.push("Historical opening and closing stock values are unavailable: the database has no dated inventory valuation snapshots or configured valuation policy. They were not estimated from current item prices.");

  const negativeNetSales = netSales < 0;
  const negativeNetPurchases = netPurchases < 0;
  if (negativeNetSales) warnings.push("Net sales are negative for this period because returns exceed sales.");
  if (negativeNetPurchases) warnings.push("Net purchases are negative for this period because returns exceed purchases.");

  const directExpenseTotal = directExpensesAmount + paymentInDiscount;
  const totalIncome = netSales + otherIncome;
  const totalExpenses = costOfGoodsSold + directExpenseTotal + indirectExpensesAmount + unclassifiedExpenseAmount;
  return {
    grossSales,
    saleTotal: grossSales,
    saleReturns: saleReturnsTotal,
    creditNote: saleReturnsTotal,
    netSales,
    netSaleRevenue: netSales,
    saleAccountsTotal: netSales,
    additionalChargesOnSale: 0,
    saleFA: 0,
    grossPurchases,
    purchaseTotal: grossPurchases,
    purchaseReturns: purchaseReturnsTotal,
    debitNote: purchaseReturnsTotal,
    netPurchase: netPurchases,
    totalSales: grossSales,
    totalPurchase: grossPurchases,
    costOfGoodsSold,
    salesCost: saleCost.total,
    saleReturnCost: Math.abs(returnedCost.total),
    costOfGoodsSoldComplete: costMissingCount === 0 && invalidQuantityCount === 0,
    costMissingCount,
    invalidQuantityCount,
    directExpense: directExpensesAmount,
    otherDirectExpenses: directExpensesAmount,
    directExpensesTotal: directExpenseTotal,
    directCategories,
    unclassifiedExpenseCount: unclassifiedExpenses.length,
    unclassifiedExpenseAmount,
    indirectExpensesTotal: indirectExpensesAmount,
    otherExpense: indirectExpensesAmount,
    costOfFinancing: 0,
    loanInterest: 0,
    loanProcessingFee: 0,
    loanCharges: 0,
    paymentInDiscount,
    paymentOutDiscount,
    purchaseFA: 0,
    otherDirectIncomes: 0,
    otherIncomesDirectTotal: otherIncome,
    otherIncomesIndirectTotal: 0,
    profitOnSaleOfAssets: 0,
    appreciationOnAssets: 0,
    otherIncome,
    totalIncomes: totalIncome,
    totalExpenses,
    openingStock: null,
    closingStock: null,
    openingStockAvailable: false,
    closingStockAvailable: false,
    openingStockFA: null,
    closingStockFA: null,
    gstPayable: salesTax - saleReturnTax,
    gstReceivable: purchaseTax - purchaseReturnTax,
    tcsPayable: 0,
    tdsPayable: 0,
    tcsReceivable: 0,
    tdsReceivable: 0,
    grossProfit,
    netProfit,
    excludedDateCount: excludedDates.length,
    duplicateTransactionsExcluded: unique.size < (Array.isArray(transactions) ? transactions.length : 0)
      ? (Array.isArray(transactions) ? transactions.length : 0) - unique.size : 0,
    posSalesCount: sales.filter((record) => ["pos", "pos_sale"].includes(transactionTypeOf(record))).length,
    warnings,
    period: { from: start, to: end },
    sourceCounts: { sales: sales.length, saleReturns: saleReturns.length, purchases: purchases.length, purchaseReturns: purchaseReturns.length, expenses: expenses.length, paymentIns: paymentIns.length, paymentOuts: paymentOuts.length },
  };
}

export async function fetchAllPeriodTransactions(fetchPage, { from, to, pageSize = 1000 } = {}) {
  const records = new Map();
  for (let page = 1; ; page += 1) {
    const response = await fetchPage({ page, limit: pageSize, startDate: from, endDate: to });
    if (!Array.isArray(response)) throw new Error(`Transactions page ${page} returned an invalid response.`);
    for (const record of response) {
      const id = String(record?.id ?? "").trim();
      if (!id) throw new Error(`Transactions page ${page} contains a record without an ID.`);
      records.set(id, record);
    }
    if (response.length < pageSize) break;
  }
  return [...records.values()];
}

export function buildProfitAndLossPrintRows(data) {
  return [
    { section: "Income", particulars: "Gross Sales (including POS)", amount: data.grossSales },
    { section: "Income", particulars: "Less: Sales Returns", amount: -data.saleReturns },
    { section: "Income", particulars: "Less: Sales Tax", amount: -data.gstPayable },
    { section: "Income", particulars: "Supplier Discounts Received", amount: data.paymentOutDiscount },
    { section: "Costs", particulars: "Cost of Goods Sold (historical line costs)", amount: -data.costOfGoodsSold },
    { section: "Costs", particulars: "Direct Expenses", amount: -data.directExpense },
    { section: "Costs", particulars: "Payment-in Discounts", amount: -data.paymentInDiscount },
    { section: "Costs", particulars: "Indirect Expenses", amount: -data.indirectExpensesTotal },
    { section: "Costs", particulars: "Unclassified Expenses", amount: -data.unclassifiedExpenseAmount },
  ].map((row, index) => ({ index: index + 1, ...row }));
}
