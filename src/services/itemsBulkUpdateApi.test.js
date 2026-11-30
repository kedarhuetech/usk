import test from "node:test";
import assert from "node:assert/strict";
import { fetchItemsForBulkUpdate, updateItemsInBulk } from "./itemsBulkUpdateApi.js";

const storageModeKey = "ledgerly:storageMode";
const itemCacheKey = "ledgerly:inventoryItems.v1:demo-business";

function installBrowserAndFetch({ storageMode, response, fetchImpl } = {}) {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const values = new Map([[itemCacheKey, JSON.stringify([{ id: "stale-local" }])]]);
  if (storageMode) values.set(storageModeKey, storageMode);
  const reads = [];
  globalThis.window = {
    localStorage: {
      getItem(key) {
        reads.push(key);
        return values.get(key) ?? null;
      },
      setItem(key, value) { values.set(key, String(value)); },
      removeItem(key) { values.delete(key); },
    },
  };
  globalThis.fetch = fetchImpl || (async () => new Response(JSON.stringify(response), {
    status: 200,
    headers: { "content-type": "application/json" },
  }));
  return {
    reads,
    restore() {
      if (previousWindow === undefined) delete globalThis.window;
      else globalThis.window = previousWindow;
      globalThis.fetch = previousFetch;
    },
  };
}

test("bulk item list uses the authenticated API and never reads the item cache", async () => {
  const browser = installBrowserAndFetch({ response: { success: true, data: [{ id: "mysql-item" }] } });
  try {
    assert.deepEqual(await fetchItemsForBulkUpdate(), [{ id: "mysql-item" }]);
    assert.ok(browser.reads.includes(storageModeKey));
    assert.ok(!browser.reads.includes(itemCacheKey));
  } finally {
    browser.restore();
  }
});

test("bulk item list rejects API failure without returning cached business data", async () => {
  const browser = installBrowserAndFetch({
    fetchImpl: async () => new Response(JSON.stringify({ success: false, message: "Database unavailable" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    }),
  });
  try {
    await assert.rejects(fetchItemsForBulkUpdate(), /Database unavailable/);
    assert.ok(!browser.reads.includes(itemCacheKey));
  } finally {
    browser.restore();
  }
});

test("local storage mode blocks bulk reads and updates before making API requests", async () => {
  let requestCount = 0;
  const browser = installBrowserAndFetch({ storageMode: "local", fetchImpl: async () => { requestCount += 1; } });
  try {
    await assert.rejects(fetchItemsForBulkUpdate(), /requires Database mode/);
    await assert.rejects(updateItemsInBulk({ itemIds: ["a"], field: "salePrice", value: "5" }), /requires Database mode/);
    assert.equal(requestCount, 0);
    assert.ok(!browser.reads.includes(itemCacheKey));
  } finally {
    browser.restore();
  }
});

test("bulk update rejects database/API failures instead of reporting a local save", async () => {
  const browser = installBrowserAndFetch({
    fetchImpl: async () => new Response(JSON.stringify({ success: false, message: "Database unavailable" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    }),
  });
  try {
    await assert.rejects(
      updateItemsInBulk({ itemIds: ["existing-item"], field: "salePrice", value: "25" }),
      /Database unavailable/,
    );
    assert.ok(!browser.reads.includes(itemCacheKey));
  } finally {
    browser.restore();
  }
});

test("bulk update sends selected IDs and field changes to the database endpoint", async () => {
  let request;
  const browser = installBrowserAndFetch({
    fetchImpl: async (url, options) => {
      request = { url: String(url), options };
      return new Response(JSON.stringify({ success: true, data: { updatedCount: 2 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });
  try {
    assert.deepEqual(await updateItemsInBulk({ itemIds: ["a", "b"], field: "salePrice", value: "5" }), { updatedCount: 2 });
    assert.match(request.url, /\/api\/items\/bulk-update$/);
    assert.equal(request.options.method, "POST");
    assert.deepEqual(JSON.parse(request.options.body), { itemIds: ["a", "b"], field: "salePrice", value: "5" });
    assert.ok(!browser.reads.includes(itemCacheKey));
  } finally {
    browser.restore();
  }
});
