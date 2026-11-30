import test from "node:test";
import assert from "node:assert/strict";
import { transactionsDb } from "./databaseRepository.js";

function installApi(fetchImpl) {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const storage = new Map([["usk_auth_business_id", "pagination-test-business"]]);
  globalThis.window = { localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  } };
  globalThis.fetch = fetchImpl;
  return () => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    globalThis.fetch = previousFetch;
  };
}

const jsonResponse = (data) => new Response(JSON.stringify({ success: true, data }), {
  status: 200,
  headers: { "content-type": "application/json" },
});

test("listByType pages past the 5,000 row all-record cap and returns every matching transaction", async () => {
  const calls = [];
  const restore = installApi(async (url) => {
    const parsed = new URL(String(url), "http://localhost");
    calls.push(parsed.searchParams.get("page"));
    const page = Number(parsed.searchParams.get("page"));
    const data = page === 1
      ? Array.from({ length: 1000 }, (_, index) => ({ id: `p-${index}`, transactionType: "payment_in" }))
      : [{ id: "p-last", transactionType: "payment_in" }];
    return jsonResponse(data);
  });
  try {
    const rows = await transactionsDb.listByType("payment_in", { throwOnError: true });
    assert.equal(rows.length, 1001);
    assert.deepEqual(calls, ["1", "2"]);
  } finally { restore(); }
});

test("listAll fetches each page and strict mode propagates database errors", async () => {
  const calls = [];
  const restore = installApi(async (url) => {
    const parsed = new URL(String(url), "http://localhost");
    const page = Number(parsed.searchParams.get("page"));
    calls.push(page);
    return jsonResponse(page === 1
      ? Array.from({ length: 1000 }, (_, index) => ({ id: `sale-${index}`, transactionType: "sale" }))
      : [{ id: "sale-last", transactionType: "sale" }]);
  });
  try {
    const rows = await transactionsDb.listAll({ throwOnError: true });
    assert.equal(rows.length, 1001);
    assert.deepEqual(calls, [1, 2]);
  } finally { restore(); }

  const restoreFailure = installApi(async () => new Response(JSON.stringify({ success: false, message: "offline" }), {
    status: 503,
    headers: { "content-type": "application/json" },
  }));
  try {
    await assert.rejects(transactionsDb.listAll({ throwOnError: true }), /offline/);
    await assert.rejects(transactionsDb.listByType("payment_out", { throwOnError: true }), /offline/);
  } finally { restoreFailure(); }
});
