import test from "node:test";
import assert from "node:assert/strict";
import { BitArray, Code128Reader, EAN13Reader } from "@zxing/library";
import { getBarcodeBars } from "./barcode.js";
import { MAX_BARCODE_VALUE_LENGTH, validateBarcodeValue } from "./barcodeValidation.js";

function decodeWithZXing(value, format) {
  const barcode = getBarcodeBars(value, format);
  assert.ok(barcode, `${format} should generate a barcode`);
  const row = new BitArray(barcode.totalWidth);
  for (const bar of barcode.bars) {
    for (let x = bar.x; x < bar.x + bar.width; x += 1) row.set(x);
  }
  const reader = format === "CODE128" ? new Code128Reader() : new EAN13Reader();
  return reader.decodeRow(0, row).getText();
}

test("Code 128 supports and independently decodes printable ASCII without trimming spaces", () => {
  const value = " ABC-123 ";
  assert.equal(validateBarcodeValue(value, "CODE128"), "");
  assert.equal(decodeWithZXing(value, "CODE128"), value);
  assert.match(validateBarcodeValue("ABC\u0001", "CODE128"), /printable/);
});

test("EAN-13 creates a valid check digit and rejects an invalid supplied check digit", () => {
  assert.equal(validateBarcodeValue("400638133393", "EAN13"), "");
  assert.equal(decodeWithZXing("400638133393", "EAN13"), "4006381333931");
  assert.equal(validateBarcodeValue("4006381333931", "EAN13"), "");
  assert.equal(decodeWithZXing("4006381333931", "EAN13"), "4006381333931");
  assert.match(validateBarcodeValue("4006381333932", "EAN13"), /check digit is invalid/);
  assert.equal(getBarcodeBars("4006381333932", "EAN13"), null);
  assert.match(validateBarcodeValue(" 400638133393", "EAN13"), /requires 12 digits/);
});

test("UPC-A preserves leading zeros and independently decodes with a valid check digit", () => {
  assert.equal(validateBarcodeValue("03600029145", "UPCA"), "");
  assert.equal(decodeWithZXing("03600029145", "UPCA"), "0036000291452");
  assert.equal(validateBarcodeValue("036000291452", "UPCA"), "");
  assert.equal(decodeWithZXing("036000291452", "UPCA").slice(1), "036000291452");
  assert.match(validateBarcodeValue("036000291453", "UPCA"), /check digit is invalid/);
  assert.equal(getBarcodeBars("036000291453", "UPCA"), null);
});

test("empty, unsupported, invalid-format and excessively long barcode values fail validation", () => {
  assert.match(validateBarcodeValue("", "CODE128"), /Enter a barcode value/);
  assert.match(validateBarcodeValue("123", "EAN13"), /requires 12 digits/);
  assert.match(validateBarcodeValue("12345678901", "EAN13"), /requires 12 digits/);
  assert.match(validateBarcodeValue("1234567890", "UPCA"), /requires 11 digits/);
  assert.match(validateBarcodeValue("123", "OTHER"), /supported barcode format/);
  assert.equal(validateBarcodeValue("A".repeat(MAX_BARCODE_VALUE_LENGTH + 1), "CODE128").includes("100 characters"), true);
});
