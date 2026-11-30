// Implements the import parties page.
import { useRef, useState } from "react";
import { FiAlertCircle, FiCheckCircle, FiDownload, FiTrash2, FiUpload } from "react-icons/fi";
import * as XLSX from "xlsx";
import Button from "../../components/Common/Button";
import Card from "../../components/Common/Card";
import { partiesDb } from "../../services/databaseRepository.js";
import { isDatabaseMode } from "../../services/dataStorageConfig.js";
import { notifyBusinessDataChanged } from "../../services/businessDataChanged.js";
import { fetchImportParties, importPartiesBatch } from "../../services/partyImportApi.js";
import { hasExcelWorkbookSignature, normalizePartyImportHeader } from "../../utils/partyImportUtils.js";
import { validateGstin } from "../../utils/gstinUtils.js";
import { gstTypes } from "../../constants/partiesData.js";
import { getActiveBusinessId } from "../../config/businessConfig.js";

// Max file size: 5 MB
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const IMPORT_REQUEST_STORAGE_KEY = "ledgerly:partyImportRequest.v1";

function readPendingRequestId(fileMeta) {
  if (!fileMeta) return "";
  try {
    const saved = JSON.parse(sessionStorage.getItem(IMPORT_REQUEST_STORAGE_KEY) || "null");
    return saved?.businessId === getActiveBusinessId()
      && saved?.fileName === fileMeta.name
      && saved?.fileSize === fileMeta.size
      && saved?.lastModified === fileMeta.lastModified
      ? saved.requestId || ""
      : "";
  } catch { return ""; }
}

function writePendingRequestId(requestId, fileMeta) {
  if (!fileMeta) return;
  try {
    sessionStorage.setItem(IMPORT_REQUEST_STORAGE_KEY, JSON.stringify({
      requestId, businessId: getActiveBusinessId(), fileName: fileMeta.name,
      fileSize: fileMeta.size, lastModified: fileMeta.lastModified,
    }));
  } catch { /* Keep the in-memory retry identity when session storage is unavailable. */ }
}

function clearPendingRequestId() {
  try { sessionStorage.removeItem(IMPORT_REQUEST_STORAGE_KEY); } catch { /* Storage is optional. */ }
}

const columns = [
  ["partyName", "Party Name", true],
  ["partyType", "Party Type", false],
  ["gstin", "GSTIN", false],
  ["phone", "Phone", false],
  ["gstType", "GST Type", false],
  ["state", "State", false],
  ["email", "Email", false],
  ["billingAddress", "Billing Address", false],
  ["shippingAddress", "Shipping Address", false],
  ["openingBalance", "Opening Balance", false],
  ["openingBalanceType", "Opening Balance Type", false],
  ["asOfDate", "As Of Date", false],
  ["creditLimitType", "Credit Limit Type", false],
  ["creditLimit", "Credit Limit", false],
];

// Known GST type values accepted by the backend.
const GST_TYPES = new Map([
  ["registered", "Registered Business - Regular"],
  ["registeredregular", "Registered Business - Regular"],
  ["registeredbusinessregular", "Registered Business - Regular"],
  ["regular", "Registered Business - Regular"],
  ["registeredcomposition", "Registered Business - Composition"],
  ["registeredbusinesscomposition", "Registered Business - Composition"],
  ["composition", "Registered Business - Composition"],
  ["unregistered", "Unregistered / Consumer"],
  ["consumer", "Unregistered / Consumer"],
  ["unregisteredconsumer", "Unregistered / Consumer"],
]);

// Known party type values.
const PARTY_TYPES = new Map([
  ["customer", "customer"],
  ["buyer", "customer"],
  ["client", "customer"],
  ["supplier", "supplier"],
  ["vendor", "supplier"],
  ["creditor", "supplier"],
  ["both", "both"],
  ["customerandsupplier", "both"],
]);

// Known balance type values.
const BALANCE_TYPES = new Map([
  ["topay", "to-pay"],
  ["payable", "to-pay"],
  ["creditor", "to-pay"],
  ["toreceive", "to-receive"],
  ["receivable", "to-receive"],
  ["debtor", "to-receive"],
]);

const normalized = (value) => String(value ?? "").trim();
const sameMoney = (left, right) => Number(left || 0) === Number(right || 0);

function importedPartyMatches(saved, expected) {
  return String(saved.id) === String(expected.id)
    && normalized(saved.partyName || saved.name || saved.party_name) === normalized(expected.partyName)
    && String(saved.partyType || saved.party_type) === String(expected.partyType)
    && normalized(saved.gstType || saved.gst_type) === normalized(expected.gstType)
    && normalized(saved.partyGroup || saved.group || saved.party_group) === normalized(expected.partyGroup || expected.group)
    && normalized(saved.pan).toUpperCase() === normalized(expected.pan).toUpperCase()
    && normalized(saved.phone) === normalized(expected.phone)
    && normalized(saved.email).toLowerCase() === normalized(expected.email).toLowerCase()
    && normalized(saved.gstin).toUpperCase() === normalized(expected.gstin).toUpperCase()
    && sameMoney(saved.openingBalance ?? saved.opening_balance, expected.openingBalance)
    && sameMoney(saved.currentBalance ?? saved.current_balance, expected.currentBalance)
    && String(saved.balanceType || saved.balance_type).replace(/-/g, "_") === String(expected.balanceType).replace(/-/g, "_")
    && String(saved.asOfDate || saved.as_of_date || "") === String(expected.asOfDate || "")
    && sameMoney(saved.creditLimit ?? saved.credit_limit, expected.creditLimit)
    && normalized(saved.creditLimitType || saved.credit_limit_type) === normalized(expected.creditLimitType)
    && normalized(saved.billingAddress || saved.billingStreet || saved.billing_street) === normalized(expected.billingStreet)
    && normalized(saved.city || saved.billingCity || saved.billing_city) === normalized(expected.billingCity)
    && normalized(saved.state || saved.billingState || saved.billing_state) === normalized(expected.billingState)
    && normalized(saved.pincode || saved.billingPincode || saved.billing_pincode) === normalized(expected.billingPincode)
    && normalized(saved.shippingAddress || saved.shippingStreet || saved.shipping_street) === normalized(expected.shippingStreet)
    && normalized(saved.shippingCity || saved.shipping_city) === normalized(expected.shippingCity)
    && normalized(saved.shippingState || saved.shipping_state) === normalized(expected.shippingState)
    && normalized(saved.shippingPincode || saved.shipping_pincode) === normalized(expected.shippingPincode);
}
// Required template headings use a trailing asterisk (for example, "Party Name *").
const headerKey = normalizePartyImportHeader;

const fieldAliases = {
  partyName: ["party name", "name", "customer name", "supplier name", "vendor name", "business name", "contact name"],
  partyType: ["party type", "type", "customer or supplier", "account type"],
  gstin: ["gstin", "gst number", "gst identification number", "gst no", "gstin number"],
  phone: ["phone", "phone number", "phone no", "mobile", "mobile number", "contact number", "contact no"],
  gstType: ["gst type", "gst registration type", "gst status"],
  state: ["state", "state name"],
  email: ["email", "email address", "e-mail", "e-mail address"],
  billingAddress: ["billing address", "bill to address", "bill address"],
  shippingAddress: ["shipping address", "ship to address", "delivery address", "shipping addr"],
  openingBalance: ["opening balance", "opening bal", "opening amount"],
  openingBalanceType: ["opening balance type", "balance type", "opening bal type"],
  asOfDate: ["as of date", "as on date", "opening balance date", "balance date"],
  creditLimitType: ["credit limit type", "limit type"],
  creditLimit: ["credit limit", "credit limit amount", "credit amount"],
};

const fieldByHeader = new Map();
columns.forEach(([key, label]) => {
  [key, label, ...(fieldAliases[key] || [])].forEach((alias) => fieldByHeader.set(headerKey(alias), key));
});

// Resolves column mappings.
function resolveColumnMappings(headerRow) {
  const mappedFields = new Map();
  const mapping = [];
  headerRow.forEach((header) => {
    const originalHeader = normalized(header);
    if (!originalHeader) return;
    const key = fieldByHeader.get(headerKey(originalHeader));
    if (!key) return;
    if (mappedFields.has(key)) {
      throw new Error(`The columns "${mappedFields.get(key)}" and "${originalHeader}" both map to ${columns.find(([field]) => field === key)?.[1] || key}. Keep only one of these columns.`);
    }
    mappedFields.set(key, originalHeader);
    mapping.push({ key, label: columns.find(([field]) => field === key)?.[1] || key, header: originalHeader });
  });
  if (!mappedFields.has("partyName")) {
    throw new Error("The spreadsheet must include a party name column. Accepted examples: Name, Party Name, Customer Name, Supplier Name, or Vendor Name.");
  }
  return {
    indexes: columns.map(([key]) => ({ key, index: headerRow.findIndex((header) => fieldByHeader.get(headerKey(header)) === key) })),
    mapping,
  };
}

// Parses an Excel date serial or date string into YYYY-MM-DD.
function parseDate(raw) {
  const str = normalized(raw);
  if (!str) return "";
  // Excel serial number
  if (/^\d{4,6}$/.test(str)) {
    try {
      const d = XLSX.SSF.parse_date_code(Number(str));
      if (d) return `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
    } catch { /* fall through */ }
  }
  // Attempt common formats
  const patterns = [
    /^(\d{4})-(\d{1,2})-(\d{1,2})$/, // YYYY-MM-DD
    /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/, // DD/MM/YYYY or DD-MM-YYYY
    /^(\d{1,2})[-/]([A-Za-z]+)[-/](\d{4})$/, // DD-Mon-YYYY
  ];
  for (const p of patterns) {
    const m = str.match(p);
    if (m) {
      const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
      let y, mo, d;
      if (p === patterns[0]) {
        [, y, mo, d] = m;
      } else if (p === patterns[1]) {
        [, d, mo, y] = m;
      } else {
        [, d, , y] = m;
        mo = months[m[2].toLowerCase().slice(0, 3)] || 0;
      }
      const year = Number(y);
      const month = Number(mo);
      const day = Number(d);
      const date = new Date(Date.UTC(year, month - 1, day));
      if (month >= 1 && month <= 12 && day >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day) {
        return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      }
    }
  }
  return ""; // Unparseable date — omit to avoid backend rejection
}

// Normalises and validates a single party row.
function normaliseRow(party) {
  const errors = [];

  // partyName
  party.partyName = normalized(party.partyName);
  if (!party.partyName) errors.push("Party Name is required");
  if (party.partyName.length > 255) errors.push("Party Name must be 255 characters or fewer");

  // partyType — normalise to a supported backend type; blank defaults to customer.
  const ptKey = normalized(party.partyType).toLowerCase().replace(/[^a-z]/g, "");
  const rawPartyType = normalized(party.partyType);
  party.partyType = PARTY_TYPES.get(ptKey) ?? (rawPartyType ? "" : "customer");
  if (rawPartyType && !party.partyType) errors.push("Party Type must be customer, supplier, or a supported alias");

  // phone — strip non-digits for display/dedup but store formatted
  party.phone = normalized(party.phone);
  if (party.phone.length > 32) errors.push("Phone must be 32 characters or fewer");
  const phoneDigits = party.phone.replace(/\D/g, "");
  if (party.phone && (!/^[+()\d.\-\s]+$/.test(party.phone) || phoneDigits.length < 5)) errors.push("Phone must contain at least 5 digits and use supported phone characters");

  // email — lowercase
  party.email = normalized(party.email).toLowerCase();
  if (party.email.length > 191) errors.push("Email must be 191 characters or fewer");
  if (party.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(party.email)) errors.push("Email address is invalid");

  // gstin — uppercase
  party.gstin = normalized(party.gstin).toUpperCase();
  if (party.gstin.length > 32) errors.push("GSTIN must be 32 characters or fewer");
  if (party.gstin) {
    const gstinResult = validateGstin(party.gstin, { required: false });
    if (!gstinResult.valid) errors.push(gstinResult.error);
  }

  // gstType — normalise to known values
  const gtKey = normalized(party.gstType).toLowerCase().replace(/[^a-z]/g, "");
  party.gstType = (GST_TYPES.get(gtKey) ?? normalized(party.gstType)) || "Unregistered / Consumer";
  if (party.gstType && !gstTypes.includes(party.gstType)) errors.push("GST Type must be one of the supported application values");
  if (party.gstin && (!party.gstType || party.gstType === "Unregistered / Consumer")) errors.push("A GSTIN requires a registered GST Type");

  // state — trim only
  party.state = normalized(party.state);

  // openingBalance — numeric string or omit
  const balRaw = normalized(party.openingBalance).replace(/[₹,]/g, "");
  const balNum = Number(balRaw);
  party.openingBalance = balRaw && Number.isFinite(balNum) ? String(balNum) : "";
  if (balRaw && (!Number.isFinite(balNum) || !/^\d{1,10}(\.\d{1,2})?$/.test(balRaw))) {
    errors.push("Opening Balance must be a valid amount with up to 2 decimal places");
  }

  // openingBalanceType — normalise to "to-pay" | "to-receive" | ""
  const btKey = normalized(party.openingBalanceType).toLowerCase().replace(/[^a-z]/g, "");
  party.openingBalanceType = BALANCE_TYPES.get(btKey) ?? normalized(party.openingBalanceType);
  if (!party.openingBalanceType) party.openingBalanceType = party.partyType === "supplier" ? "to-pay" : "to-receive";
  if (party.openingBalanceType && !["to-pay", "to-receive"].includes(party.openingBalanceType)) errors.push("Opening Balance Type must be To Pay or To Receive");

  // asOfDate — parse to YYYY-MM-DD
  const rawDate = normalized(party.asOfDate);
  party.asOfDate = parseDate(rawDate);
  if (rawDate && !party.asOfDate) errors.push("As Of Date is not a supported valid date");

  // creditLimit — numeric or omit
  const clRaw = normalized(party.creditLimit).replace(/[₹,]/g, "");
  const clNum = Number(clRaw);
  party.creditLimit = clRaw && Number.isFinite(clNum) ? String(clNum) : "";
  if (clRaw && (!Number.isFinite(clNum) || !/^\d{1,10}(\.\d{1,2})?$/.test(clRaw))) {
    errors.push("Credit Limit must be a valid amount with up to 2 decimal places");
  }

  // creditLimitType — trim
  const creditLimitKey = normalized(party.creditLimitType).toLowerCase().replace(/[^a-z]/g, "");
  party.creditLimitType = creditLimitKey === "customlimit" ? "custom-limit" : creditLimitKey === "nolimit" ? "no-limit" : (normalized(party.creditLimitType) || "no-limit");
  if (party.creditLimitType && !["no-limit", "custom-limit"].includes(party.creditLimitType)) errors.push("Credit Limit Type must be no-limit or custom-limit");

  return errors;
}

// Parses rows.
function parseRows(rows, worksheet) {
  if (!rows.length) throw new Error("The spreadsheet is empty.");
  const { indexes, mapping } = resolveColumnMappings(rows[0]);
  const parsedRows = rows.slice(1).flatMap((row, index) => {
    if (!row.some((value) => normalized(value))) return [];
    const party = {};
    indexes.forEach(({ key, index: columnIndex }) => { party[key] = columnIndex < 0 ? "" : normalized(row[columnIndex]); });
    const warnings = [];
    for (const key of ["phone", "gstin"]) {
      const columnIndex = indexes.find((entry) => entry.key === key)?.index ?? -1;
      if (columnIndex >= 0) {
        const cell = worksheet?.[XLSX.utils.encode_cell({ r: index + 1, c: columnIndex })];
        if (cell?.t === "n") warnings.push(`Possible identifier formatting issue: ${key === "phone" ? "Phone" : "GSTIN"} is stored as a number; Excel may already have removed leading zeros. Store identifiers as text.`);
      }
    }
    return [{ rowNumber: index + 2, ...party, warnings }];
  });
  return { rows: parsedRows, mapping };
}

// Validates and normalises rows.
function validateRows(rows) {
  const seenNames = new Set();
  const seenPhones = new Set();
  const seenEmails = new Set();
  const seenGstins = new Set();
  return rows.map((row) => {
    const errors = normaliseRow(row);

    if (row.partyName) {
      const nameKey = row.partyName.toLowerCase().replace(/\s+/g, " ");
      const phone = row.phone.replace(/\D/g, "");
      const email = row.email;

      // Dedup by name
      if (seenNames.has(nameKey)) {
        errors.push("Duplicate party in this file");
      } else {
        seenNames.add(nameKey);
      }

      const gstin = normalized(row.gstin).toUpperCase();
      if ((phone && seenPhones.has(phone)) || (email && seenEmails.has(email)) || (gstin && seenGstins.has(gstin))) {
        row.warnings = [...(row.warnings || []), "Possible match: this phone, email, or GSTIN is also used by another row. Shared contacts are allowed; verify before importing."];
      }
      if (phone) seenPhones.add(phone);
      if (email) seenEmails.add(email);
      if (gstin) seenGstins.add(gstin);
    }

    return { ...row, errors };
  });
}

// Renders the import parties interface.
function ImportParties() {
  const inputRef = useRef(null);
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState([]);
  const [columnMapping, setColumnMapping] = useState([]);
  const [fileError, setFileError] = useState("");
  const [status, setStatus] = useState({ type: "", message: "" });
  const [saving, setSaving] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [workbookNotice, setWorkbookNotice] = useState("");
  const [fileMeta, setFileMeta] = useState(null);
  const pendingImportRef = useRef(null);

  // Downloads template.
  const downloadTemplate = () => {
    const headers = columns.map(([, label, required]) => required ? `${label} *` : label);
    const example = [
      "ABC Traders", "customer", "27ABCDE1234F1Z5", "9876543210",
      "Registered - Regular", "Maharashtra", "abc@example.com",
      "123 MG Road, Mumbai", "", "5000", "to-receive", "2026-04-01", "", "",
    ];
    const worksheet = XLSX.utils.aoa_to_sheet([headers, example]);
    worksheet["!cols"] = headers.map((header) => ({ wch: Math.max(20, header.length + 2) }));
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Parties");
    XLSX.writeFile(workbook, "USV_Parties_Template.xlsx");
  };

  // Handles file.
  const chooseFile = async (file) => {
    if (!file) return;
    setFileError("");
    setStatus({ type: "", message: "" });
    setFileName("");
    setRows([]);
    setColumnMapping([]);
    setWorkbookNotice("");
    setFileMeta({ name: file.name, size: file.size, lastModified: file.lastModified });
    pendingImportRef.current = null;
    if (!/\.(xlsx|xls)$/i.test(file.name)) {
      setFileError("Choose an .xls or .xlsx party spreadsheet.");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setFileError(`File is too large (${(file.size / (1024 * 1024)).toFixed(1)} MB). Maximum allowed size is 5 MB.`);
      return;
    }
    setParsing(true);
    try {
      const buffer = await file.arrayBuffer();
      if (!hasExcelWorkbookSignature(buffer, file.name)) {
        throw new Error("The file contents do not match a supported .xls or .xlsx workbook.");
      }
      const workbook = XLSX.read(buffer, { type: "array", cellDates: false });
      if (workbook.SheetNames.length > 1) {
        setWorkbookNotice(`Only the first worksheet, “${workbook.SheetNames[0]}”, will be imported. Other worksheets are ignored.`);
      }
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      if (!sheet) throw new Error("The workbook does not contain a worksheet.");
      if (Object.entries(sheet).some(([address, cell]) => !address.startsWith("!") && cell?.f)) {
        throw new Error("This worksheet contains formulas. Replace formula cells with their final values before importing.");
      }
      const parsed = parseRows(XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false }), sheet);
      setRows(validateRows(parsed.rows));
      setColumnMapping(parsed.mapping);
      setFileName(file.name);
    } catch (error) {
      setFileError(error.message || "Could not read this spreadsheet.");
    } finally {
      setParsing(false);
    }
  };

  // Imports rows.
  const importRows = async () => {
    const validRows = rows.filter((row) => !row.errors.length);
    if (!validRows.length) {
      setStatus({ type: "error", message: "There are no valid party rows to import." });
      return;
    }
    setSaving(true);
    setStatus({ type: "", message: "" });
    try {
      if (!isDatabaseMode()) throw new Error("Import Parties requires Database mode. No records were imported.");
      const retryRequestId = pendingImportRef.current?.requestId || readPendingRequestId(fileMeta);
      const existing = retryRequestId ? [] : await fetchImportParties();
      const existingNames = new Set(
        existing
          .map((p) => normalized(p.partyName || p.name || p.party_name).toLowerCase().replace(/\s+/g, " "))
          .filter(Boolean)
      );
      const existingPhones = new Set(existing.map((p) => String(p.phone || "").replace(/\D/g, "")).filter(Boolean));
      const existingEmails = new Set(existing.map((p) => normalized(p.email).toLowerCase()).filter(Boolean));
      const existingGstins = new Set(existing.map((p) => normalized(p.gstin).toUpperCase()).filter(Boolean));
      let duplicates = 0;
      let possibleMatches = validRows.filter((row) => row.warnings?.some((warning) => warning.startsWith("Possible match:"))).length;
      const importableRows = [];
      for (const row of validRows) {
        row.importError = "";
        row.warnings = row.warnings || [];
        const nameKey = normalized(row.partyName).toLowerCase().replace(/\s+/g, " ");
        const phone = row.phone.replace(/\D/g, "");
        const email = normalized(row.email).toLowerCase();
        const gstin = normalized(row.gstin).toUpperCase();
        if (existingNames.has(nameKey)) {
          duplicates += 1;
          row.importError = "Definite duplicate: a party with this name already exists in this business.";
          continue;
        }
        if ((phone && existingPhones.has(phone)) || (email && existingEmails.has(email)) || (gstin && existingGstins.has(gstin))) {
          const warning = "Possible match: another party shares this phone, email, or GSTIN. Shared contacts are allowed; verify before importing.";
          if (!row.warnings.includes(warning)) {
            possibleMatches += 1;
            row.warnings.push(warning);
          }
        }
        importableRows.push(row);
      }
      if (pendingImportRef.current) {
        importableRows.splice(0, importableRows.length, ...pendingImportRef.current.sourceRows);
        possibleMatches = pendingImportRef.current.possibleMatches;
      }
      if (!importableRows.length) {
        setRows([...rows]);
        setStatus({ type: "error", message: `Imported 0 parties. Skipped: ${rows.length - validRows.length} invalid, ${duplicates} duplicate, 0 database failures.` });
        return;
      }

      if (!pendingImportRef.current) {
        const requestId = retryRequestId || crypto.randomUUID();
        const payloadRows = importableRows.map((row) => {
          const party = { ...row };
          ["errors", "warnings", "importError"].forEach((key) => delete party[key]);
          return party;
        });
        pendingImportRef.current = { requestId, rows: payloadRows, sourceRows: importableRows, possibleMatches };
        writePendingRequestId(requestId, fileMeta);
      }
      const { requestId, rows: payloadRows, sourceRows } = pendingImportRef.current;
      let response;
      try {
        response = await importPartiesBatch(requestId, payloadRows);
      } catch (error) {
        const rowErrors = error.payload?.rows || [];
        for (const result of rowErrors) {
          const source = rows.find((row) => row.rowNumber === result.rowNumber);
          if (source) source.importError = result.errors.join(" ");
        }
        if (error.status >= 400 && error.status < 500) {
          pendingImportRef.current = null;
          clearPendingRequestId();
        }
        if (!rowErrors.length) sourceRows.forEach((row) => { row.importError = error.message || "The import request failed."; });
        setRows([...rows]);
        setStatus({ type: "error", message: `${error.message || "Import failed."} No rows were reported as successfully imported. Retry the same request if the network response was uncertain.` });
        return;
      }

      const imported = Number(response?.importedCount || 0);
      let verificationMessage = "";
      try {
        const savedParties = await partiesDb.listAll({ throwOnError: true });
        const savedById = new Map(savedParties.map((party) => [String(party.id), party]));
        const expectedParties = Array.isArray(response?.parties) ? response.parties : [];
        const verified = expectedParties.filter((expected) => {
          const saved = savedById.get(String(expected.id));
          return saved && importedPartyMatches(saved, expected);
        }).length;
        if (verified !== imported) verificationMessage = ` API confirmed ${imported} saved, but the follow-up fetch found ${verified}. Retry verification before starting another import.`;
        else notifyBusinessDataChanged();
      } catch {
        verificationMessage = ` API confirmed ${imported} saved, but the follow-up database verification failed. Retry this same import to safely retrieve its result.`;
      }
      setRows([...rows]);
      const fileDuplicates = rows.filter((row) => row.errors.some((message) => message.includes("Duplicate party in this file"))).length;
      const invalidCount = rows.filter((row) => row.errors.length && !row.errors.some((message) => message.includes("Duplicate party in this file"))).length;
      setStatus({
        type: !verificationMessage ? "success" : "error",
        message: `Total ${rows.length}. Imported ${imported}. Skipped ${duplicates + fileDuplicates} definite duplicates (${duplicates} existing, ${fileDuplicates} in file), ${invalidCount} validation failures, ${possibleMatches} possible matches allowed, 0 database failures.${verificationMessage}`,
      });
      if (!verificationMessage) {
        pendingImportRef.current = null;
        clearPendingRequestId();
      }
    } catch (error) {
      setStatus({ type: "error", message: `Import stopped before saving because parties could not be checked: ${error.message}` });
    } finally {
      setSaving(false);
    }
  };

  const validCount = rows.filter((row) => !row.errors.length).length;
  return (
    <div className="min-h-full bg-slate-100 p-4 sm:p-5">
      <div className="mx-auto max-w-6xl space-y-5">
        <header>
          <h1 className="text-2xl font-bold text-slate-900">Import Parties</h1>
          <p className="mt-1 text-sm text-slate-500">Upload customer, supplier, or other party records into your business database.</p>
        </header>
        <div className="grid gap-5 lg:grid-cols-2">
          <Card className="p-5">
            <h2 className="text-lg font-bold text-slate-800">Download Excel Template</h2>
            <p className="mt-2 text-sm text-slate-500">Party Name is required. Party Type accepts customer, supplier, or both. Enter opening balances as positive amounts and choose To Pay or To Receive; use YYYY-MM-DD dates. Format phone numbers and GSTINs as text in Excel to preserve leading zeros.</p>
            <Button onClick={downloadTemplate} className="mt-5 bg-[#1A1F71] text-white hover:bg-[#14185D]"><FiDownload /> Download Template</Button>
          </Card>
          <Card className="p-5">
            <h2 className="text-lg font-bold text-slate-800">Upload your .xls / .xlsx file</h2>
            <p className="mt-2 text-sm text-slate-500">Drag a party spreadsheet here or browse for a file (max 5 MB). The workbook’s first worksheet is imported.</p>
            <div onDragOver={(event) => event.preventDefault()} onDrop={(event) => { event.preventDefault(); chooseFile(event.dataTransfer.files?.[0]); }} className="mt-4 rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 p-7 text-center">
              <FiUpload className="mx-auto h-8 w-8 text-slate-400" />
              <Button onClick={() => inputRef.current?.click()} className="mt-3 border border-slate-300 text-slate-700 hover:bg-white">Browse</Button>
              <input ref={inputRef} type="file" accept=".xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="hidden" onChange={(event) => { chooseFile(event.target.files?.[0]); event.target.value = ""; }} />
            </div>
            {fileName && <div className="mt-3 flex items-center justify-between rounded bg-slate-100 p-3 text-sm"><span>{fileName}</span><button type="button" aria-label="Remove selected file" onClick={() => { setFileName(""); setRows([]); setFileError(""); setColumnMapping([]); setStatus({ type: "", message: "" }); }} className="text-rose-600"><FiTrash2 /></button></div>}
          </Card>
        </div>
        {parsing && <p role="status" className="rounded-lg bg-blue-50 p-3 text-sm text-blue-800">Reading and validating spreadsheet…</p>}
        {workbookNotice && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">{workbookNotice}</p>}
        {fileError && <p role="alert" className="flex gap-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-800"><FiAlertCircle className="mt-0.5 shrink-0" />{fileError}</p>}
        {status.message && (
          <p role={status.type === "error" ? "alert" : "status"} className={`flex gap-2 rounded-lg p-3 text-sm ${status.type === "error" ? "bg-rose-50 text-rose-800" : "bg-emerald-50 text-emerald-800"}`}>
            {status.type === "error" ? <FiAlertCircle className="mt-0.5 shrink-0" /> : <FiCheckCircle className="mt-0.5 shrink-0" />}
            {status.message}
          </p>
        )}
        {rows.length > 0 && (
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
              <div>
                <h2 className="font-bold text-slate-800">Preview before import</h2>
                <p className="text-sm text-slate-500">{rows.length} rows · {validCount} valid · {rows.length - validCount} invalid</p>
              </div>
              <div className="flex gap-3">
                <Button onClick={() => { setRows([]); setFileName(""); setColumnMapping([]); setStatus({ type: "", message: "" }); }} className="border border-slate-300 text-slate-700 hover:bg-white">Cancel</Button>
                <Button onClick={importRows} disabled={saving || !validCount} className="bg-emerald-600 text-white hover:bg-emerald-700">{saving ? "Importing…" : "Confirm Import"}</Button>
              </div>
            </div>
            {columnMapping.length > 0 && <div className="border-b border-slate-200 bg-slate-50 px-5 py-3 text-sm text-slate-600"><strong>Detected columns:</strong> {columnMapping.map(({ header, label }) => `${header} → ${label}`).join(" · ")}</div>}
            <div className="max-h-96 overflow-auto">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Row</th>
                    <th className="px-5 py-3">Party Name</th>
                    <th className="px-5 py-3">Type</th>
                    <th className="px-5 py-3">Phone</th>
                    <th className="px-5 py-3">Email</th>
                    <th className="px-5 py-3">GSTIN</th>
                    <th className="px-5 py-3">Opening Balance</th>
                    <th className="px-5 py-3">Validation</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.rowNumber} className="border-t border-slate-100">
                      <td className="px-5 py-3 text-slate-500">{row.rowNumber}</td>
                      <td className="px-5 py-3 font-medium">{row.partyName || "-"}</td>
                      <td className="px-5 py-3 capitalize">{row.partyType || "—"}</td>
                      <td className="px-5 py-3">{row.phone || "-"}</td>
                      <td className="px-5 py-3">{row.email || "-"}</td>
                      <td className="px-5 py-3">{row.gstin || "-"}</td>
                      <td className="px-5 py-3">
                        {row.openingBalance
                          ? `₹${row.openingBalance} (${row.openingBalanceType || "—"})`
                          : "-"}
                      </td>
                    <td className={`px-5 py-3 ${row.errors.length || row.importError ? "text-rose-700" : row.warnings?.length ? "text-amber-700" : "text-emerald-700"}`}>
                        {row.errors.length ? row.errors.join("; ") : row.importError || row.warnings?.join(" ") || "Ready"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}

export default ImportParties;
