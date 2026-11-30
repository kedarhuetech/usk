import test from "node:test";
import assert from "node:assert/strict";
import { resolveCashAmount } from "./cashTransactionTypes.js";

test("cash movement resolves only the cash portion of split payment receipts/payments", () => {
  const paymentLines = [
    { itemName: "Cash", totalAmount: 325.25 },
    { itemName: "UPI", totalAmount: 500 },
    { itemName: "Cheque", totalAmount: 200 },
  ];
  assert.equal(resolveCashAmount({ transactionType: "payment_in", paymentMode: "Cash, UPI, Cheque", paidAmount: 1025.25, paymentLines }), 325.25);
  assert.equal(resolveCashAmount({ transactionType: "payment_out", paymentMode: "Cash, UPI", paidAmount: 825.25, paymentLines }), 325.25);
});

test("invoice cash movement uses the paid amount while non-cash invoice modes create no cash", () => {
  assert.equal(resolveCashAmount({ transactionType: "sale", paymentMode: "Cash", paidAmount: 420, paymentLines: [{ itemName: "Widget", totalAmount: 420 }] }), 420);
  assert.equal(resolveCashAmount({ transactionType: "purchase", paymentMode: "Bank Transfer", paidAmount: 420 }), 0);
});

test("cash amount is never greater than the recorded payment total", () => {
  assert.equal(resolveCashAmount({ transactionType: "payment_in", paymentMode: "Cash", paidAmount: 100, paymentLines: [{ itemName: "Cash", totalAmount: 150 }] }), 100);
  assert.equal(resolveCashAmount({ transactionType: "payment_in", paidAmount: -100, paymentLines: [{ itemName: "Cash", totalAmount: 150 }] }), 0);
});
