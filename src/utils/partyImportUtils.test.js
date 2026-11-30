import test from "node:test";
import assert from "node:assert/strict";
import { hasExcelWorkbookSignature, normalizePartyImportHeader } from "./partyImportUtils.js";

test("required template heading maps to the required Party Name field", () => {
  assert.equal(normalizePartyImportHeader(" Party Name * "), "partyname");
  assert.equal(normalizePartyImportHeader("PARTY NAME"), "partyname");
});

test("workbook signature must match the selected Excel extension", () => {
  const xlsx = Uint8Array.from([0x50, 0x4b, 0x03, 0x04]).buffer;
  const xls = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).buffer;
  const text = new TextEncoder().encode("not a workbook").buffer;
  assert.equal(hasExcelWorkbookSignature(xlsx, "parties.xlsx"), true);
  assert.equal(hasExcelWorkbookSignature(xls, "parties.xls"), true);
  assert.equal(hasExcelWorkbookSignature(xlsx, "parties.xls"), false);
  assert.equal(hasExcelWorkbookSignature(text, "parties.xlsx"), false);
  assert.equal(hasExcelWorkbookSignature(text, "parties.xlsm"), false);
});
