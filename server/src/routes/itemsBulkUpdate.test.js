import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { pool } from "../db/mysql.js";
import { requireAuth, signAuthToken } from "../middleware/authMiddleware.js";
import itemsRouter from "./itemsRouter.js";

let server;
let baseUrl;
let originalPoolQuery;
let originalGetConnection;
let databaseItems;
let databaseBatches;
let failAfterFirstUpdatedRow;
let failConnection;
let transactionStats;

const bizAItems = [
  { id: "item-a1", business_id: "biz-a", name: "Alpha", item_code: "A1", category: "General", unit: "PCS", sale_price: 10, opening_stock: 5, current_stock: 7, min_stock: 0, is_batch_tracked: 0, is_serial_tracked: 0, is_active: 1 },
  { id: "item-a2", business_id: "biz-a", name: "Beta", item_code: "A2", category: "General", unit: "PCS", sale_price: 20, opening_stock: 3, current_stock: 4, min_stock: 0, is_batch_tracked: 0, is_serial_tracked: 0, is_active: 1 },
];
const bizBItem = { id: "item-b1", business_id: "biz-b", name: "Private", item_code: "B1", category: "General", unit: "PCS", sale_price: 99, opening_stock: 1, current_stock: 1, min_stock: 0, is_batch_tracked: 0, is_serial_tracked: 0, is_active: 1 };

function resetDatabase() {
  databaseItems = structuredClone([...bizAItems, bizBItem]);
  databaseBatches = [];
  failAfterFirstUpdatedRow = false;
  failConnection = false;
  transactionStats = { commits: 0, rollbacks: 0, updateStatements: 0, insertStatements: 0 };
}

function makeConnection() {
  let workingItems = null;
  return {
    async beginTransaction() { workingItems = structuredClone(databaseItems); },
    async commit() {
      databaseItems = workingItems;
      transactionStats.commits += 1;
    },
    async rollback() {
      workingItems = null;
      transactionStats.rollbacks += 1;
    },
    release() {},
    async query(sql, params = []) {
      const query = String(sql).replace(/\s+/g, " ").trim();
      if (query.startsWith("SELECT id, is_batch_tracked")) {
        const [businessId, ...ids] = params;
        return [workingItems.filter((item) => item.business_id === businessId && ids.includes(item.id))];
      }
      if (query.startsWith("SELECT id FROM inventory_items")) {
        const [businessId, value, ...excludedIds] = params;
        const column = query.includes("TRIM(name)") ? "name" : query.includes("TRIM(barcode)") ? "barcode" : "item_code";
        const conflict = workingItems.find((item) => item.business_id === businessId
          && !excludedIds.includes(item.id)
          && String(item[column] || "").trim().toLowerCase() === String(value).trim().toLowerCase());
        return [conflict ? [{ id: conflict.id }] : []];
      }
      if (query.startsWith("SELECT item_id FROM item_batches")) {
        const [businessId, ...ids] = params;
        return [databaseBatches.filter((batch) => batch.business_id === businessId && ids.includes(batch.item_id))];
      }
      if (query.startsWith("UPDATE inventory_items SET")) {
        transactionStats.updateStatements += 1;
        const openingUpdate = query.includes("current_stock = current_stock +");
        const newValue = params[0];
        const businessId = params[openingUpdate ? 2 : 1];
        const ids = params.slice(openingUpdate ? 3 : 2);
        let updatedCount = 0;
        for (const item of workingItems) {
          if (item.business_id !== businessId || !ids.includes(item.id)) continue;
          if (failAfterFirstUpdatedRow && updatedCount === 0) {
            if (openingUpdate) {
              item.current_stock = Number(item.current_stock) + Number(newValue) - Number(item.opening_stock);
              item.opening_stock = Number(newValue);
            } else {
              const column = query.match(/SET ([a-z_]+) = \?/i)?.[1];
              item[column] = newValue;
            }
            throw new Error("Simulated SQL failure after the first row was tentatively changed.");
          }
          if (openingUpdate) {
            item.current_stock = Number(item.current_stock) + Number(newValue) - Number(item.opening_stock);
            item.opening_stock = Number(newValue);
          } else {
            const column = query.match(/SET ([a-z_]+) = \?/i)?.[1];
            item[column] = newValue;
          }
          updatedCount += 1;
        }
        return [{ affectedRows: updatedCount }];
      }
      if (query.startsWith("INSERT INTO inventory_items") || query.startsWith("REPLACE INTO inventory_items")) {
        transactionStats.insertStatements += 1;
        throw new Error("Bulk endpoint must never insert or upsert items.");
      }
      throw new Error(`Unexpected mocked SQL: ${query}`);
    },
  };
}

function authToken(businessId = "biz-a") {
  return signAuthToken({ userId: `user-${businessId}`, businessId });
}

async function request({ method = "GET", path = "/", businessId = "biz-a", headerBusinessId = businessId, body, authenticated = true } = {}) {
  const headers = { "Content-Type": "application/json", "X-Business-Id": headerBusinessId };
  if (authenticated) headers.Authorization = `Bearer ${authToken(businessId)}`;
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

before(async () => {
  originalPoolQuery = pool.query;
  originalGetConnection = pool.getConnection;
  resetDatabase();
  pool.query = async (sql, params = []) => {
    const query = String(sql).replace(/\s+/g, " ").trim();
    if (query.includes("FROM users")) return [[{ token_version: 1, is_revoked: 0 }]];
    if (query.includes("INFORMATION_SCHEMA.COLUMNS")) return [[{ 1: 1 }]];
    if (query.startsWith("SELECT COUNT(*) AS total FROM inventory_items")) {
      return [[{ total: databaseItems.filter((item) => item.business_id === params[0]).length }]];
    }
    if (query.includes("FROM inventory_items") && query.startsWith("SELECT id, business_id")) {
      return [databaseItems.filter((item) => item.business_id === params[0])];
    }
    if (query.includes("FROM item_batches")) return [databaseBatches.filter((batch) => batch.business_id === params[0])];
    throw new Error(`Unexpected mocked pool SQL: ${query}`);
  };
  pool.getConnection = async () => {
    if (failConnection) throw new Error("Simulated MySQL connection failure.");
    return makeConnection();
  };

  const app = express();
  app.use(express.json());
  app.use("/api/items", requireAuth, itemsRouter);
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/items`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  pool.query = originalPoolQuery;
  pool.getConnection = originalGetConnection;
});

test("authenticated item reads are tenant scoped and ignore a forged business header", async () => {
  resetDatabase();
  const response = await request({ path: "?limit=all", businessId: "biz-a", headerBusinessId: "biz-b" });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data.map((item) => item.id).sort(), ["item-a1", "item-a2"]);
});

test("the bulk update endpoint rejects unauthenticated requests", async () => {
  const response = await request({ method: "POST", path: "/bulk-update", authenticated: false, body: { itemIds: ["item-a1"], field: "salePrice", value: "5" } });
  assert.equal(response.status, 401);
  assert.equal(transactionStats.updateStatements, 0);
});

test("one atomic update changes only the requested field for existing rows and ignores forged tenant IDs", async () => {
  resetDatabase();
  const response = await request({
    method: "POST",
    path: "/bulk-update",
    businessId: "biz-a",
    headerBusinessId: "biz-b",
    body: { businessId: "biz-b", itemIds: ["item-a1", "item-a2"], field: "salePrice", value: "45.25" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.data.updatedCount, 2);
  assert.equal(transactionStats.commits, 1);
  assert.equal(transactionStats.updateStatements, 1);
  assert.equal(transactionStats.insertStatements, 0);
  assert.equal(databaseItems.find((item) => item.id === "item-a1").sale_price, 45.25);
  assert.equal(databaseItems.find((item) => item.id === "item-a2").sale_price, 45.25);
  assert.equal(databaseItems.find((item) => item.id === "item-a1").category, "General");
  assert.equal(databaseItems.find((item) => item.id === "item-b1").sale_price, 99);
});

test("every selectable bulk field updates its mapped MySQL column", async () => {
  const cases = [
    ["itemName", "Gamma", "name"],
    ["hsn", "9983", "hsn_code"],
    ["category", "Supplies", "category"],
    ["subCategory", "Office", "sub_category"],
    ["itemCode", "G3", "item_code"],
    ["barcode", "1234567890", "barcode"],
    ["itemType", "service", "item_type"],
    ["unit", "KG", "unit"],
    ["salePrice", "25.50", "sale_price"],
    ["saleTaxMode", "With Tax", "sale_tax_mode"],
    ["purchasePrice", "15.25", "purchase_price"],
    ["purchaseTaxMode", "Without Tax", "purchase_tax_mode"],
    ["discount", "5", "discount"],
    ["discountType", "Flat Amount", "discount_type"],
    ["taxRate", "GST 18%", "tax_rate"],
    ["openingQuantity", "8", "opening_stock"],
    ["atPrice", "20", "at_price"],
    ["asOfDate", "2026-11-30", "as_of_date"],
    ["location", "Shelf A", "location"],
    ["minimumStock", "2", "min_stock"],
    ["description", "Bulk updated description", "description"],
    ["isActive", "Inactive", "is_active"],
  ];

  for (const [field, value, column] of cases) {
    resetDatabase();
    const response = await request({
      method: "POST", path: "/bulk-update",
      body: { itemIds: ["item-a1"], field, value },
    });
    assert.equal(response.status, 200, `${field} should be accepted: ${response.body.message}`);
    assert.equal(databaseItems.find((item) => item.id === "item-a1")[column],
      field === "taxRate" ? 18 : field === "isActive" ? 0 : field === "salePrice" || field === "purchasePrice" || field === "discount" || field === "openingQuantity" || field === "atPrice" || field === "minimumStock" ? Number(value) : value,
      `${field} should write ${column}`);
  }
});

test("duplicate and unauthorized IDs are rejected without committing any item changes", async () => {
  resetDatabase();
  const duplicate = await request({
    method: "POST", path: "/bulk-update",
    body: { itemIds: ["item-a1", "item-a1"], field: "salePrice", value: "40" },
  });
  assert.equal(duplicate.status, 400);
  assert.equal(transactionStats.updateStatements, 0);

  const unauthorized = await request({
    method: "POST", path: "/bulk-update",
    body: { itemIds: ["item-a1", "item-b1"], field: "salePrice", value: "40" },
  });
  assert.equal(unauthorized.status, 404);
  assert.equal(transactionStats.commits, 0);
  assert.deepEqual(databaseItems.map((item) => item.sale_price), [10, 20, 99]);
});

test("duplicate item names and codes are rejected by the backend", async () => {
  resetDatabase();
  const duplicateName = await request({
    method: "POST", path: "/bulk-update",
    body: { itemIds: ["item-a1"], field: "itemName", value: "Beta" },
  });
  assert.equal(duplicateName.status, 409);
  assert.match(duplicateName.body.message, /Item Name already exists/);
  assert.equal(transactionStats.updateStatements, 0);

  const duplicateSelectedCode = await request({
    method: "POST", path: "/bulk-update",
    body: { itemIds: ["item-a1", "item-a2"], field: "itemCode", value: "A3" },
  });
  assert.equal(duplicateSelectedCode.status, 400);
  assert.equal(transactionStats.updateStatements, 0);
  assert.deepEqual(databaseItems.map((item) => item.name), ["Alpha", "Beta", "Private"]);
});

test("a SQL failure after a tentative row change rolls the entire transaction back", async () => {
  resetDatabase();
  failAfterFirstUpdatedRow = true;
  const response = await request({
    method: "POST", path: "/bulk-update",
    body: { itemIds: ["item-a1", "item-a2"], field: "salePrice", value: "40" },
  });
  assert.equal(response.status, 500);
  assert.equal(transactionStats.commits, 0);
  assert.equal(transactionStats.rollbacks, 1);
  assert.deepEqual(databaseItems.map((item) => item.sale_price), [10, 20, 99]);
});

test("a database connection failure returns an error without modifying item data", async () => {
  resetDatabase();
  failConnection = true;
  const response = await request({
    method: "POST", path: "/bulk-update",
    body: { itemIds: ["item-a1", "item-a2"], field: "salePrice", value: "40" },
  });
  assert.equal(response.status, 500);
  assert.match(response.body.message, /MySQL connection failure/);
  assert.equal(transactionStats.commits, 0);
  assert.equal(transactionStats.updateStatements, 0);
  assert.deepEqual(databaseItems.map((item) => item.sale_price), [10, 20, 99]);
});

test("opening quantity adjusts ordinary current stock by the opening-stock delta", async () => {
  resetDatabase();
  const response = await request({
    method: "POST", path: "/bulk-update",
    body: { itemIds: ["item-a1"], field: "openingQuantity", value: "8" },
  });
  assert.equal(response.status, 200);
  assert.equal(databaseItems.find((item) => item.id === "item-a1").opening_stock, 8);
  assert.equal(databaseItems.find((item) => item.id === "item-a1").current_stock, 10);
});

test("tracked stock and unsupported fields are rejected without SQL updates", async () => {
  resetDatabase();
  databaseItems.find((item) => item.id === "item-a1").is_batch_tracked = 1;
  const tracked = await request({
    method: "POST", path: "/bulk-update",
    body: { itemIds: ["item-a1"], field: "openingQuantity", value: "8" },
  });
  assert.equal(tracked.status, 400);
  assert.equal(transactionStats.updateStatements, 0);

  const unsupported = await request({
    method: "POST", path: "/bulk-update",
    body: { itemIds: ["item-a2"], field: "secondaryUnit", value: "BOX" },
  });
  assert.equal(unsupported.status, 400);
  assert.equal(transactionStats.updateStatements, 0);
});

