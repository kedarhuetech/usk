import { normalizeTransactionTypeKey } from "./cashTransactionTypes.js";

/** Signed effect on the party's current balance: positive adds, negative reduces. */
export function getPartyBalanceImpact(type, balanceAmount, paidAmount, totalAmount = balanceAmount) {
  const normalized = normalizeTransactionTypeKey(type);
  const balance = Number(balanceAmount) || 0;
  const paid = Number(paidAmount) || 0;
  const total = Number(totalAmount) || 0;

  if (normalized === "sale" || normalized === "pos") return balance;
  if (normalized === "payment_in") return -paid;
  if (normalized === "purchase") return -balance;
  if (normalized === "payment_out") return paid;
  if (["sale_return", "credit_note"].includes(normalized)) return -total;
  if (["purchase_return", "debit_note"].includes(normalized)) return total;
  return 0;
}
