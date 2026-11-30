import { getBarcodeBars } from "./barcode.js";

export const MAX_BARCODE_VALUE_LENGTH = 100;

export function validateBarcodeValue(value, format) {
  const rawValue = String(value ?? "");
  if (!rawValue) return "Enter a barcode value.";
  if (rawValue.length > MAX_BARCODE_VALUE_LENGTH) {
    return `Barcode values must be ${MAX_BARCODE_VALUE_LENGTH} characters or fewer.`;
  }
  if (!["CODE128", "EAN13", "UPCA"].includes(format)) {
    return "Choose a supported barcode format.";
  }
  if (format === "EAN13" && !/^\d{12,13}$/.test(rawValue)) {
    return "EAN-13 requires 12 digits, or 13 digits including a valid check digit.";
  }
  if (format === "UPCA" && !/^\d{11,12}$/.test(rawValue)) {
    return "UPC-A requires 11 digits, or 12 digits including a valid check digit.";
  }
  if (format === "CODE128" && !/^[\x20-\x7E]+$/.test(rawValue)) {
    return "Code 128 supports printable letters, numbers, spaces, and symbols only.";
  }

  const barcode = getBarcodeBars(rawValue, format);
  if (!barcode && format !== "CODE128" && (format === "EAN13" ? rawValue.length === 13 : rawValue.length === 12)) {
    return `${format === "EAN13" ? "EAN-13" : "UPC-A"} check digit is invalid. Check the final digit.`;
  }
  if (!barcode) return "This barcode value is not valid for the selected format.";
  if (format !== "CODE128" && rawValue.length === barcode.text.length && rawValue !== barcode.text) {
    return `${format === "EAN13" ? "EAN-13" : "UPC-A"} check digit is invalid. Check the final digit.`;
  }
  return "";
}
