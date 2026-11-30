import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

const pageSource = readFileSync(new URL("./UpdateItemsInBulk.jsx", import.meta.url), "utf8");
const routerSource = readFileSync(new URL("../../../server/src/routes/itemsRouter.js", import.meta.url), "utf8");
const schemaSource = readFileSync(new URL("../../../server/src/db/initSchema.js", import.meta.url), "utf8");

test("every bulk item field has a matching MySQL update mapping and schema column", () => {
  const pageFields = pageSource.match(/const fields = \[([\s\S]*?)\n\];/)?.[1];
  const updateFields = routerSource.match(/const bulkUpdateFields = \{([\s\S]*?)\n\};/)?.[1];
  assert.ok(pageFields, "frontend field list should be present");
  assert.ok(updateFields, "backend field mapping should be present");

  const frontendKeys = [...pageFields.matchAll(/\{ key: "([A-Za-z]\w*)"/g)].map((match) => match[1]);
  const backendEntries = [...updateFields.matchAll(/^\s{2}([A-Za-z]\w*): \{ column: "([a-z_]+)"/gm)];
  const backendKeys = backendEntries.map((match) => match[1]);
  assert.deepEqual([...backendKeys].sort(), [...frontendKeys].sort(), "every shown field must have exactly one backend mapping");

  const extraColumns = [...schemaSource.matchAll(/addCol\("inventory_items", "([a-z_]+)/g)].map((match) => match[1]);
  const schemaColumns = new Set([
    ...[...schemaSource.matchAll(/^\s{6}([a-z_]+)\s+(?:VARCHAR|DECIMAL|DATE|TEXT|TINYINT|TIMESTAMP)/gm)].map((match) => match[1]),
    ...extraColumns,
  ]);
  for (const [, key, column] of backendEntries) {
    assert.ok(schemaColumns.has(column), `${key} maps to missing MySQL column ${column}`);
  }
});

test("successful updates reload saved items from the database before reporting refreshed success", () => {
  const applyUpdate = pageSource.match(/const applyUpdate = async \(\) => \{([\s\S]*?)\n {2}\};/)?.[1];
  assert.ok(applyUpdate, "bulk update handler should be present");
  const commitRequest = applyUpdate.indexOf("await updateItemsInBulk(");
  const databaseReload = applyUpdate.indexOf("await loadItems()");
  const refreshedSuccess = applyUpdate.indexOf("committed successfully and reloaded from the database");
  assert.ok(commitRequest >= 0, "handler should submit the update to the API");
  assert.ok(databaseReload > commitRequest, "handler should reload only after the API confirms commit");
  assert.ok(refreshedSuccess > databaseReload, "handler should report refreshed success only after reloading");
});
