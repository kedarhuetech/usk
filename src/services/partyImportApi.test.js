import test from "node:test";
import assert from "node:assert/strict";
import { fetchImportParties, importPartiesBatch } from "./partyImportApi.js";

test("existing parties are fetched directly from the authenticated API without a cache fallback", async () => {
  const originalFetch = globalThis.fetch;
  let url = "";
  globalThis.fetch = async (requestUrl) => {
    url = requestUrl;
    return new Response(JSON.stringify({ success: true, data: [{ id: "p1", partyName: "Acme" }] }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  };
  try {
    const rows = await fetchImportParties();
    assert.equal(rows.length, 1);
    assert.match(url, /\/api\/parties\?limit=all$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("existing parties API failure rejects before a cached fallback can be used", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ success: false, message: "Database unavailable" }), {
    status: 503, headers: { "content-type": "application/json" },
  });
  try {
    await assert.rejects(fetchImportParties(), /Database unavailable/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bulk party API posts request identity and records to the authenticated parties endpoint", async () => {
  const originalFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (url, options) => {
    request = { url, options };
    return new Response(JSON.stringify({ success: true, data: { requestId: "request-id", replayed: false, importedCount: 1, parties: [] } }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  };
  try {
    const response = await importPartiesBatch("request-id", [{ partyName: "Acme" }]);
    assert.equal(response.importedCount, 1);
    assert.match(request.url, /\/api\/parties\/import$/);
    assert.equal(request.options.method, "POST");
    assert.deepEqual(JSON.parse(request.options.body), { requestId: "request-id", rows: [{ partyName: "Acme" }] });
    assert.equal(request.options.headers.get("X-Business-Id"), "demo-business");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bulk party API preserves row-level backend validation errors", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    success: false, message: "Import validation failed.", rows: [{ rowNumber: 3, errors: ["Email address is invalid."] }],
  }), { status: 400, headers: { "content-type": "application/json" } });
  try {
    await assert.rejects(importPartiesBatch("request-id", [{ partyName: "Acme" }]), (error) => {
      assert.equal(error.status, 400);
      assert.equal(error.payload.rows[0].rowNumber, 3);
      return true;
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
