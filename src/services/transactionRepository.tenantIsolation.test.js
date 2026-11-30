import test from "node:test";
import assert from "node:assert/strict";
import {
  clearMemoryCollections,
  readTransactionCollection,
  readTransactionValue,
  writeTransactionCollection,
} from "./transactionRepository.js";
import { getScopedStorageKey } from "../config/businessConfig.js";

function installStorage(seed = {}) {
  const values = new Map(Object.entries(seed));
  globalThis.window = {
    localStorage: {
      getItem: (key) => values.has(key) ? values.get(key) : null,
      setItem: (key, value) => values.set(key, String(value)),
      removeItem: (key) => values.delete(key),
    },
  };
  clearMemoryCollections();
  return values;
}

test("authenticated report reads never fall back to another tenant's legacy cache", () => {
  const values = installStorage({
    usk_auth_business_id: "business-a",
    "ledgerly:saleInvoices.v1": JSON.stringify([{ id: "business-b-secret" }]),
    [getScopedStorageKey("ledgerly:saleInvoices.v1", "business-a")]: JSON.stringify([{ id: "business-a-sale" }]),
    "ledgerly:dashboardTotals.v1": JSON.stringify({ total: 999999 }),
  });

  assert.deepEqual(readTransactionCollection("ledgerly:saleInvoices.v1"), [{ id: "business-a-sale" }]);
  assert.equal(readTransactionValue("ledgerly:dashboardTotals.v1", { total: 0 }).total, 0);

  clearMemoryCollections();
  window.localStorage.setItem("usk_auth_business_id", "business-b");
  assert.deepEqual(readTransactionCollection("ledgerly:saleInvoices.v1"), []);
  assert.equal(values.get("ledgerly:saleInvoices.v1"), JSON.stringify([{ id: "business-b-secret" }]));
});

test("authenticated writes persist only under the active business key", () => {
  const values = installStorage({ usk_auth_business_id: "business-a" });
  writeTransactionCollection("ledgerly:expenses.v1", [{ id: "expense-a" }]);

  assert.equal(values.get(getScopedStorageKey("ledgerly:expenses.v1", "business-a")), JSON.stringify([{ id: "expense-a" }]));
  assert.equal(values.has("ledgerly:expenses.v1"), false);
  assert.deepEqual(readTransactionCollection("ledgerly:expenses.v1"), [{ id: "expense-a" }]);
});
