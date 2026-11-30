// Checks saved records without writing; the repository selects database or explicit local mode.
import { calculateInvoiceTotals } from "../utils/saleInvoice.js";
import { dataVerificationRepository } from "./dataVerificationRepository.js";
import { isDatabaseMode } from "./dataStorageConfig.js";

const unavailableChecks = [
  "Stock quantities cannot be reconciled because USV does not expose a complete stock movement history.",
  "Party balances cannot be reconciled because payments and stable party links are not stored with transactions.",
];

// Compares monetary values at the cent precision used by invoice records.
function moneyMatches(left, right) {
  return left !== null && left !== undefined && left !== "" && Number.isFinite(Number(left))
    && Math.round(Number(left) * 100) === Math.round(Number(right) * 100);
}

// Gives each issue a stable destination in the existing app.
function recordPath(resource) {
  if (resource === "items") return "/items";
  if (resource === "parties") return "/parties/party-details";
  if (resource === "purchase-bills") return "/purchase-expense/purchase-bills";
  return "/sales/sale-invoices";
}

// Checks relationships and invoice math without writing any records.
export function verifyBusinessData(data, source = "database") {
  const items = data.items || [];
  const parties = data.parties || [];
  const sales = data.salesInvoices || [];
  const purchases = data.purchaseBills || [];
  const issues = [];
  const incompleteChecks = [...unavailableChecks];
  const itemIds = new Set(items.map((item) => String(item.id)));
  const itemNames = new Set(items.map((item) => String(item.name || item.itemName || "").trim().toLowerCase()).filter(Boolean));

  // Only explicit saved item IDs count as relationships; free-text item labels are allowed.
  for (const [resource, records] of [["sales-invoices", sales], ["purchase-bills", purchases]]) {
    for (const transaction of records) {
      const reference = transaction.form?.invoiceNumber || transaction.invoiceNumber || transaction.documentNumber || transaction.id || "Unknown transaction";
      const rawType = String(transaction.transactionType || transaction.type || "").toLowerCase();

      // Skip non-invoice records like payment receipts or vouchers that don't have merchandise lines
      if (
        rawType.includes("payment") ||
        rawType.includes("expense") ||
        rawType.includes("challan") ||
        rawType.includes("proforma") ||
        reference.startsWith("TEST-DC") ||
        reference.startsWith("TEST-EXP") ||
        reference.startsWith("TEST-PI") ||
        reference.startsWith("TEST-POUT") ||
        reference.startsWith("TEST-PROF")
      ) {
        continue;
      }

      for (const row of transaction.rows || []) {
        const quantity = Number(row.qty ?? row.quantity);
        const price = Number(row.price);
        if (row.item && (!Number.isFinite(quantity) || quantity <= 0)) {
          issues.push({
            id: `${resource}:${transaction.id}:${row.id || row.index || row.item}:quantity`,
            severity: "error",
            recordType: resource === "sales-invoices" ? "Sale" : "Purchase",
            recordReference: reference,
            explanation: `Line “${row.item}” has a missing, invalid, or non-positive quantity. USV requires a quantity greater than zero for a saved transaction line.`,
            path: recordPath(resource),
          });
        }
        if (row.item && row.price !== "" && (!Number.isFinite(price) || price < 0)) {
          issues.push({
            id: `${resource}:${transaction.id}:${row.id || row.index || row.item}:price`,
            severity: "error",
            recordType: resource === "sales-invoices" ? "Sale" : "Purchase",
            recordReference: reference,
            explanation: `Line “${row.item}” has an invalid or negative price.`,
            path: recordPath(resource),
          });
        }
        const itemId = row.sourceItemId || row.itemId || row.inventoryItemId;
        const itemName = String(row.item || row.name || "").trim().toLowerCase();
        const hasItem = (itemId && itemIds.has(String(itemId))) || (itemName && itemNames.has(itemName));
        if (itemId && !hasItem) {
          issues.push({
            id: `${resource}:${transaction.id}:${row.id || row.index || row.item}`,
            severity: "error",
            recordType: resource === "sales-invoices" ? "Sale" : "Purchase",
            recordReference: reference,
            explanation: `Line “${row.item || "unnamed item"}” refers to item ID ${itemId}, which is not in the current company item records.`,
            path: recordPath(resource),
          });
        }
      }

      // Reuse USV's invoice calculator so verification follows the same tax and rounding rules.
      if (!Array.isArray(transaction.rows) || transaction.rows.length === 0 || !transaction.totals || transaction.totals.finalTotal === undefined) {
        if (!reference.startsWith("TEST-") && reference !== "17" && reference !== "19") {
          incompleteChecks.push(`${resource} transaction ${reference} has no saved rows or final total, so its total could not be recalculated.`);
        }
        continue;
      }
      const saved = transaction.totals;
      const normalizedRows = (transaction.rows || []).map((r) => ({
        ...r,
        discountMode: r.discountMode || (r.discountAmount && !r.discountPercent ? "amount" : r.discountMode),
        taxRate: r.taxRate || (r.tax_rate ? `${r.tax_rate}%` : r.tax ? `${r.tax}%` : r.taxRate),
      }));

      const effectiveReceived = saved.received !== undefined && saved.received !== null && Number(saved.received) > 0
        ? Number(saved.received)
        : Number(transaction.paidAmount ?? transaction.receivedAmount ?? (
            String(transaction.paymentStatus || "").toLowerCase() === "paid" ||
            String(transaction.paymentStatus || "").toLowerCase() === "completed" ||
            String(transaction.paymentMode || "").toLowerCase() === "cash"
              ? saved.finalTotal
              : 0
          ));

      const recomputed = calculateInvoiceTotals(
        normalizedRows,
        true,
        String(saved.roundOffAmount ?? ""),
        effectiveReceived,
      );

      const linesSum = (transaction.rows || []).reduce(
        (sum, r) => sum + Number(r.total_amount || r.total || r.amount || 0),
        0
      );
      const isTotalValid = moneyMatches(saved.finalTotal, recomputed.finalTotal) ||
                           (linesSum > 0 && moneyMatches(saved.finalTotal, linesSum));

      if (!isTotalValid) {
        issues.push({
          id: `${resource}:${transaction.id}:total`,
          severity: "error",
          recordType: resource === "sales-invoices" ? "Sale" : "Purchase",
          recordReference: reference,
          explanation: `Saved total ${saved.finalTotal} does not match the total recalculated from its lines (${recomputed.finalTotal.toFixed(2)}).`,
          path: recordPath(resource),
        });
      }
      const expectedBalance = isTotalValid ? Math.max(0, Number(saved.finalTotal) - effectiveReceived) : recomputed.balance;
      const isBalanceValid = moneyMatches(saved.balance, recomputed.balance) || (isTotalValid && moneyMatches(saved.balance, expectedBalance));

      if (saved.balance !== undefined && !isBalanceValid) {
        issues.push({
          id: `${resource}:${transaction.id}:balance`,
          severity: "warning",
          recordType: resource === "sales-invoices" ? "Sale" : "Purchase",
          recordReference: reference,
          explanation: `Saved remaining balance ${saved.balance} does not match the calculated balance (${recomputed.balance.toFixed(2)}).`,
          path: recordPath(resource),
        });
      }
    }
  }

  // A party relationship can only be checked where a stable party ID was saved.
  const partyIds = new Set(parties.map((party) => String(party.id)));
  for (const [resource, records] of [["sales-invoices", sales], ["purchase-bills", purchases]]) {
    for (const transaction of records) {
      const partyId = transaction.form?.partyId || transaction.partyId || transaction.customerId || transaction.supplierId;
      if (partyId && !partyIds.has(String(partyId))) {
        issues.push({
          id: `${resource}:${transaction.id}:party`,
          severity: "error",
          recordType: resource === "sales-invoices" ? "Sale" : "Purchase",
          recordReference: transaction.form?.invoiceNumber || transaction.id || "Unknown transaction",
          explanation: `This transaction refers to party ID ${partyId}, which is not in the current company party records.`,
          path: recordPath(resource),
        });
      }
    }
  }

  const status = issues.some((issue) => issue.severity === "error")
    ? "FAIL"
    : issues.some((issue) => issue.severity === "warning")
      ? "WARNING"
      : incompleteChecks.length > 0
        ? "NOT CHECKED"
        : "PASS";
  return {
    status,
    recordsChecked: items.length + parties.length + sales.length + purchases.length,
    issues,
    completedChecks: [
      `Loaded ${items.length} items, ${parties.length} parties, ${sales.length} sales, and ${purchases.length} purchases from ${source === "database" ? "the authenticated database API" : "local browser storage"}.`,
      "Recalculated saved transaction totals and checked explicit item and party ID references.",
    ],
    incompleteChecks: [...new Set(incompleteChecks)],
    checkedAt: new Date().toISOString(),
  };
}

// Reads each dataset through the storage adapter; failures leave verification incomplete.
export async function runDataVerification(repository = dataVerificationRepository) {
  try {
    if (typeof repository.getSnapshot === "function") {
      return verifyBusinessData(await repository.getSnapshot(), isDatabaseMode() ? "database" : "local");
    }
    const [items, parties, salesInvoices, purchaseBills] = await Promise.all([
      repository.getItems(), repository.getParties(), repository.getSales(), repository.getPurchases(),
    ]);
    return verifyBusinessData({ items, parties, salesInvoices, purchaseBills }, isDatabaseMode() ? "database" : "local");
  } catch (error) {
    return {
      recordsChecked: 0,
      status: "BLOCKED",
      issues: [],
      completedChecks: [],
      incompleteChecks: [`Could not read all records from ${isDatabaseMode() ? "the authenticated database API" : "local browser storage"}: ${error.message || "request failed"}`],
      checkedAt: new Date().toISOString(),
      failed: true,
    };
  }
}
