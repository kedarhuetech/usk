import test from "node:test";
import assert from "node:assert/strict";
import { fetchBarcodeGeneratorItems } from "./barcodeGeneratorApi.js";

const storageModeKey = "ledgerly:storageMode";
const itemCacheKey = "ledgerly:inventoryItems.v1:demo-business";

function installBrowserAndFetch({ storageMode = "database", fetchImpl } = {}) {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const reads = [];
  const values = new Map([
    [storageModeKey, storageMode],
    ["usk_auth_business_id", "test-business"],
    ["usk_auth_token", "test-token"],
    [itemCacheKey, JSON.stringify([{ id: "stale-cache-item" }])],
  ]);
  globalThis.window = {
    localStorage: {
      getItem(key) { reads.push(key); return values.get(key) ?? null; },
    },
  };
  globalThis.fetch = fetchImpl || (async () => new Response(JSON.stringify({ success: true, data: [{ id: "mysql-item" }] }), {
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

test("existing barcode-generator items come from the authenticated MySQL API, never the item cache", async () => {
  let request;
  const browser = installBrowserAndFetch({ fetchImpl: async (url, options) => {
    request = { url: String(url), options };
    return new Response(JSON.stringify({ success: true, data: [{ id: "mysql-item" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  } });
  try {
    assert.deepEqual(await fetchBarcodeGeneratorItems(), [{ id: "mysql-item" }]);
    assert.match(request.url, /\/api\/items\?limit=all$/);
    assert.equal(request.options.headers.get("Authorization"), "Bearer test-token");
    assert.ok(browser.reads.includes(storageModeKey));
    assert.ok(!browser.reads.includes(itemCacheKey));
  } finally {
    browser.restore();
  }
});

test("database failure rejects without returning stale cached inventory", async () => {
  const browser = installBrowserAndFetch({ fetchImpl: async () => new Response(JSON.stringify({ success: false, message: "Database unavailable" }), {
    status: 503,
    headers: { "content-type": "application/json" },
  }) });
  try {
    await assert.rejects(fetchBarcodeGeneratorItems(), /Database unavailable/);
    assert.ok(!browser.reads.includes(itemCacheKey));
  } finally {
    browser.restore();
  }
});

test("local storage mode blocks existing-item loads before an API request", async () => {
  let requests = 0;
  const browser = installBrowserAndFetch({ storageMode: "local", fetchImpl: async () => { requests += 1; } });
  try {
    await assert.rejects(fetchBarcodeGeneratorItems(), /requires Database mode/);
    assert.equal(requests, 0);
    assert.ok(!browser.reads.includes(itemCacheKey));
  } finally {
    browser.restore();
  }
});

test("invalid API payloads are reported instead of appearing as an empty inventory", async () => {
  const browser = installBrowserAndFetch({ fetchImpl: async () => new Response(JSON.stringify({ success: true, data: { items: [] } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  }) });
  try {
    await assert.rejects(fetchBarcodeGeneratorItems(), /invalid item list/);
  } finally {
    browser.restore();
  }
});

test("barcode scanning setting is fetched from MySQL rather than guessed from defaults", async () => {
  let requestUrl = "";
  const browser = installBrowserAndFetch({ fetchImpl: async (url) => {
    requestUrl = String(url);
    return new Response(JSON.stringify({ success: true, data: { enableBarcodeScanning: false } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  } });
  try {
    const { fetchBarcodeScanningSetting } = await import("./barcodeGeneratorApi.js");
    assert.equal(await fetchBarcodeScanningSetting(), false);
    assert.match(requestUrl, /\/api\/settings$/);
    assert.ok(!browser.reads.includes(itemCacheKey));
  } finally {
    browser.restore();
  }
});
