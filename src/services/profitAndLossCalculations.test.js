import test from "node:test";
import assert from "node:assert/strict";
import { calculateProfitAndLoss, fetchAllPeriodTransactions, buildProfitAndLossPrintRows } from "./profitAndLossCalculations.js";

const period = { from: "2026-11-01", to: "2026-11-30" };
const tx = (id, transactionType, totalAmount, extra = {}) => ({
  id,
  transactionType,
  transactionDate: "2026-11-10",
  totalAmount,
  taxAmount: 0,
  rows: [],
  ...extra,
});

test("Profit & Loss reconciles sales, POS, returns, historical COGS, expenses and explicit discounts", () => {
  const transactions = [
    tx("sale", "sale", 118, { taxAmount: 18, rows: [{ qty: 2, purchasePrice: 30 }] }),
    tx("pos", "pos", 59, { taxAmount: 9, rows: [{ qty: 1, purchasePrice: 30 }] }),
    tx("return", "credit_note", 23.6, { taxAmount: 3.6, rows: [{ qty: 1, purchasePrice: 30 }] }),
    tx("direct", "expense", 10, { category: "Freight" }),
    tx("indirect", "expense", 5, { category: "Rent" }),
    tx("unknown", "expense", 7, { notes: "one off" }),
    tx("paid-in", "payment_in", 40, { discountAmount: 2 }),
    tx("paid-out", "payment_out", 40, { discountAmount: 3 }),
    tx("cancelled", "sale", 999, { status: "Cancelled" }),
  ];
  const data = calculateProfitAndLoss({
    transactions,
    expenseCategories: [
      { categoryName: "Freight", expenseType: "direct" },
      { categoryName: "Rent", expenseType: "indirect" },
    ],
    ...period,
  });

  assert.equal(data.grossSales, 177);
  assert.equal(data.saleReturns, 23.6);
  assert.equal(data.netSales, 130);
  assert.equal(data.costOfGoodsSold, 60);
  assert.equal(data.directExpensesTotal, 12);
  assert.equal(data.indirectExpensesTotal, 5);
  assert.equal(data.unclassifiedExpenseAmount, 7);
  assert.equal(data.paymentOutDiscount, 3);
  assert.equal(data.grossProfit, 58);
  assert.equal(data.netProfit, 49);
  assert.equal(data.sourceCounts.sales, 2);
  assert.ok(data.warnings.some((warning) => warning.includes("included in net profit as unclassified")));
  assert.equal(buildProfitAndLossPrintRows(data).reduce((sum, row) => sum + row.amount, 0), data.netProfit);
});

test("cancelled returns are ignored, negative net balances remain negative, invalid dates are excluded", () => {
  const data = calculateProfitAndLoss({
    transactions: [
      tx("sale", "sale", 10),
      tx("return", "sale_return", 15),
      tx("void-return", "sale_return", 100, { status: "void" }),
      tx("bad-date", "sale", 200, { transactionDate: "not a date" }),
    ],
    ...period,
  });
  assert.equal(data.netSales, -5);
  assert.equal(data.saleReturns, 15);
  assert.equal(data.excludedDateCount, 1);
  assert.ok(data.warnings.some((warning) => warning.includes("Net sales are negative")));
});

test("duplicate IDs and missing historical line costs are visible and do not use item master values", () => {
  const data = calculateProfitAndLoss({
    transactions: [
      tx("same", "sale", 100, { rows: [{ qty: 2, purchasePrice: 0 }] }),
      tx("same", "sale", 100, { rows: [{ qty: 2, purchasePrice: 0 }] }),
    ],
    ...period,
  });
  assert.equal(data.duplicateTransactionsExcluded, 1);
  assert.equal(data.costOfGoodsSold, 0);
  assert.equal(data.costOfGoodsSoldComplete, false);
  assert.equal(data.openingStock, null);
  assert.equal(data.closingStock, null);
  assert.equal(data.costMissingCount, 1);
});

test("paged loader traverses every page, deduplicates IDs and refuses malformed pages", async () => {
  const calls = [];
  const pages = [
    [{ id: "1" }, { id: "2" }],
    [{ id: "2", value: "latest" }, { id: "3" }],
    [{ id: "4" }],
  ];
  const result = await fetchAllPeriodTransactions(async (params) => {
    calls.push(params);
    return pages[params.page - 1];
  }, { ...period, pageSize: 2 });
  assert.deepEqual(calls.map((call) => call.page), [1, 2, 3]);
  assert.deepEqual(result, [{ id: "1" }, { id: "2", value: "latest" }, { id: "3" }, { id: "4" }]);
  await assert.rejects(fetchAllPeriodTransactions(async () => ({ data: [] }), { ...period, pageSize: 2 }), /invalid response/);
  await assert.rejects(fetchAllPeriodTransactions(async () => ([{}]), { ...period, pageSize: 2 }), /without an ID/);
});

test("historical stock values stay unavailable and invalid report periods are rejected", () => {
  assert.throws(() => calculateProfitAndLoss({ transactions: [], from: "2026-11-30", to: "2026-11-01" }), /valid report period/);
  const data = calculateProfitAndLoss({ transactions: [], ...period });
  assert.equal(data.openingStockFA, null);
  assert.equal(data.closingStockFA, null);
});
