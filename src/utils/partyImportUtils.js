export function normalizePartyImportHeader(value) {
  return String(value ?? "").trim().replace(/\s*\*\s*$/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function hasExcelWorkbookSignature(buffer, filename) {
  const bytes = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 8));
  const extension = String(filename || "").toLowerCase().split(".").pop();
  if (extension === "xlsx") return bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (extension === "xls") {
    return [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((value, index) => bytes[index] === value);
  }
  return false;
}
