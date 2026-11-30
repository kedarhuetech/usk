import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const pageSource = readFileSync(new URL("./BarcodeGenerator.jsx", import.meta.url), "utf8");

test("barcode item list is fetched from MySQL and never initialized from cached inventory", () => {
  assert.match(pageSource, /fetchBarcodeGeneratorItems\(\)/);
  assert.doesNotMatch(pageSource, /getInventoryItems|loadBusinessItems/);
  assert.match(pageSource, /inventoryError/);
  assert.match(pageSource, /Retry database load/);
});

test("existing-item selection is controlled and clearing it removes old item values", () => {
  assert.match(pageSource, /value=\{selectedInventoryId\}/);
  assert.match(pageSource, /setSelectedInventoryId\(""\)/);
  assert.match(pageSource, /itemName: "", sku: "", barcodeValue: ""/);
});

test("invalid barcode forms do not remain visible in the preview", () => {
  assert.match(pageSource, /const validationError = validateForm\(form\)/);
  assert.match(pageSource, /barcode: barcode \|\| \(validationError \? null : getBarcodeBars/);
});

test("generator has no item barcode persistence call and labels the output as temporary", () => {
  assert.match(pageSource, /Barcode generated in this browser\. It was not saved to inventory\./);
  assert.doesNotMatch(pageSource, /itemsDb\.save|saveBusinessItem|\/items\/bulk-update/);
});
