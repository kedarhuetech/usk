import test from "node:test";
import assert from "node:assert/strict";
import { createPartyImportHandler, normalizeBulkParty, partyImportRecordId } from "./partiesRouter.js";

test("bulk party normalization preserves classification, direction, and supported fields", () => {
  const result = normalizeBulkParty({
    partyName: "  Acme   Traders ", partyType: "both", phone: "+91 020 12345678",
    email: " SALES@ACME.EXAMPLE ", openingBalance: "1250.50", openingBalanceType: "to-pay",
    asOfDate: "2026-02-28", billingAddress: "Main Road", creditLimitType: "custom-limit", creditLimit: "5000.00",
  }, 2);
  assert.deepEqual(result.errors, []);
  assert.equal(result.party.partyName, "Acme Traders");
  assert.equal(result.party.partyType, "both");
  assert.equal(result.party.email, "sales@acme.example");
  assert.equal(result.party.balanceType, "to_pay");
  assert.equal(result.party.openingBalance, "1250.50");
  assert.equal(result.party.billingStreet, "Main Road");
});

test("bulk party validation rejects invalid email, GSTIN, amount, and calendar date", () => {
  const result = normalizeBulkParty({
    partyName: "Invalid Party", partyType: "customer", email: "not-an-email", gstin: "bad-gstin",
    openingBalance: "12.345", asOfDate: "2026-02-30", creditLimitType: "unknown",
  });
  assert.ok(result.errors.some((error) => error.startsWith("Email")));
  assert.ok(result.errors.some((error) => error.toLowerCase().includes("gst")));
  assert.ok(result.errors.some((error) => error.startsWith("Opening Balance")));
  assert.ok(result.errors.some((error) => error.includes("calendar date")));
  assert.ok(result.errors.some((error) => error.startsWith("Credit Limit Type")));
});

test("bulk party validation permits blank optional type and preserves leading-zero phone", () => {
  const result = normalizeBulkParty({ partyName: "No Type", phone: "09876543210" });
  assert.deepEqual(result.errors, []);
  assert.equal(result.party.partyType, "customer");
  assert.equal(result.party.phone, "09876543210");
  assert.equal(result.party.balanceType, "to_receive");
});

test("bulk import row IDs are stable for safe retries and differ by request or row", () => {
  const request = "2f9a52a4-2c45-4a2b-96df-27466bcb97ca";
  const first = partyImportRecordId(request, 0);
  assert.equal(first, partyImportRecordId(request, 0));
  assert.notEqual(first, partyImportRecordId(request, 1));
  assert.notEqual(first, partyImportRecordId("8cbb8bc9-09ea-45d7-9505-e300723b1298", 0));
  assert.ok(first.length <= 64);
});

function createFakeDb({ failInsert = false } = {}) {
  const records = new Map();
  const state = { begins: 0, commits: 0, rollbacks: 0, inserts: 0, tenantScopes: [] };
  const fakePool = {
    async getConnection() {
      return {
        async beginTransaction() { state.begins += 1; },
        async commit() { state.commits += 1; },
        async rollback() { state.rollbacks += 1; },
        release() {},
        async query(sql, params) {
          if (sql.includes("WHERE business_id = ? AND id IN")) {
            const [, ...ids] = params;
            state.tenantScopes.push(params[0]);
            return [[...records.values()].filter((record) => record.business_id === params[0] && ids.includes(record.id))];
          }
          if (sql.includes("SELECT id, party_name FROM parties WHERE business_id = ?")) {
            state.tenantScopes.push(params[0]);
            return [[...records.values()].filter((record) => record.business_id === params[0]).map(({ id, party_name }) => ({ id, party_name }))];
          }
          if (sql.startsWith("INSERT INTO parties")) {
            state.inserts += 1;
            if (failInsert) throw new Error("simulated database failure");
            const columns = ["id", "business_id", "party_name", "phone", "email", "gstin", "pan", "party_type", "opening_balance", "current_balance", "balance_type", "credit_limit", "credit_limit_type", "party_group", "gst_type", "as_of_date", "billing_street", "billing_city", "billing_state", "billing_pincode", "shipping_street", "shipping_city", "shipping_state", "shipping_pincode", "is_active"];
            for (let offset = 0; offset < params.length; offset += columns.length) {
              const record = Object.fromEntries(columns.map((column, i) => [column, params[offset + i]]));
              records.set(record.id, record);
            }
            return [{ affectedRows: params.length / columns.length }];
          }
          if (sql.includes("SELECT * FROM parties WHERE business_id = ? AND id IN")) {
            const [, ...ids] = params;
            return [[...records.values()].filter((record) => record.business_id === params[0] && ids.includes(record.id))];
          }
          throw new Error(`Unexpected test SQL: ${sql}`);
        },
      };
    },
  };
  return { fakePool, records, state };
}

function fakeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

const sampleRequest = () => ({
  requestId: "2f9a52a4-2c45-4a2b-96df-27466bcb97ca",
  rows: [{ rowNumber: 2, partyName: "Atomic Import Customer", partyType: "customer", phone: "09876543210", openingBalance: "250.00", openingBalanceType: "to-receive" }],
});

test("bulk route commits tenant-scoped parties and an exact retry replays without inserting again", async () => {
  const { fakePool, state } = createFakeDb();
  const handler = createPartyImportHandler(fakePool);
  const req = { body: sampleRequest(), user: { businessId: "isolated-test-business" } };
  const first = fakeResponse();
  await handler(req, first);
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.data.importedCount, 1);
  assert.equal(first.body.data.replayed, false);
  assert.equal(state.commits, 1);
  assert.equal(state.inserts, 1);
  assert.ok(state.tenantScopes.every((businessId) => businessId === "isolated-test-business"));

  const replay = fakeResponse();
  await handler(req, replay);
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.body.data.replayed, true);
  assert.equal(state.inserts, 1);
  assert.equal(state.commits, 1);

  const changedRequest = sampleRequest();
  changedRequest.rows[0].partyName = "Changed Payload";
  const collision = fakeResponse();
  await handler({ body: changedRequest, user: { businessId: "isolated-test-business" } }, collision);
  assert.equal(collision.statusCode, 409);
  assert.equal(state.inserts, 1);
});

test("bulk route rolls back a failed database insert and rejects a supplied tenant", async () => {
  const { fakePool, state } = createFakeDb({ failInsert: true });
  const handler = createPartyImportHandler(fakePool);
  const failed = fakeResponse();
  const originalError = console.error;
  console.error = () => {};
  try { await handler({ body: sampleRequest(), user: { businessId: "isolated-test-business" } }, failed); }
  finally { console.error = originalError; }
  assert.equal(failed.statusCode, 500);
  assert.equal(state.rollbacks, 1);
  assert.equal(state.commits, 0);

  const forged = fakeResponse();
  await handler({ body: { ...sampleRequest(), businessId: "other-tenant" }, user: { businessId: "isolated-test-business" } }, forged);
  assert.equal(forged.statusCode, 400);
  assert.equal(state.begins, 1);
});
