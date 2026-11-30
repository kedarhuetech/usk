// Implements the barcode generator page.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import {
  FiAlertCircle,
  FiDownload,
  FiInfo,
  FiPrinter,
  FiRefreshCw,
} from "react-icons/fi";
import Button from "../../components/Common/Button";
import Card from "../../components/Common/Card";
import { AUTH_BUSINESS_ID_KEY, AUTH_CHANGED_EVENT } from "../../services/authService.js";
import { STORAGE_MODE_KEY } from "../../services/dataStorageConfig.js";
import { fetchBarcodeGeneratorItems, fetchBarcodeScanningSetting } from "../../services/barcodeGeneratorApi.js";
import { getBarcodeBars } from "../../utils/barcode";
import { MAX_BARCODE_VALUE_LENGTH, validateBarcodeValue } from "../../utils/barcodeValidation.js";

const formats = [
  { id: "CODE128", label: "Code 128", hint: "Letters, numbers, and common symbols" },
  { id: "EAN13", label: "EAN-13", hint: "12 or 13 digits" },
  { id: "UPCA", label: "UPC-A", hint: "11 or 12 digits" },
];
const maxLabels = 100;

// This helper handles form logic.
function initialForm() {
  return { itemName: "", sku: "", barcodeValue: "", format: "CODE128", quantity: "1" };
}

function getItemBarcodeValue(item) {
  return String(item?.barcode || item?.barCode || item?.itemBarcode || item?.itemCode || "");
}

function readInitialPurchasePayload(locationState) {
  if (Array.isArray(locationState?.items) && locationState.items.length > 0) {
    return locationState.items;
  }
  try {
    const raw = sessionStorage.getItem("ledgerly:barcodePurchaseItems");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.items) && parsed.items.length > 0) return parsed.items;
    }
  } catch {
    return [];
  }
  return [];
}

function buildFormFromItem(item, matched) {
  return {
    ...initialForm(),
    itemName: item.itemName || matched?.itemName || "",
    sku: item.itemCode || matched?.itemCode || "",
    barcodeValue: getItemBarcodeValue(item) || getItemBarcodeValue(matched),
    quantity: String(Math.min(maxLabels, Math.max(1, Number(item.labels) || 1))),
  };
}

// Validates form.
function validateForm(form) {
  const quantity = Number(form.quantity);
  if (!form.itemName.trim()) return "Enter a product or item name.";
  if (form.itemName.length > 255) return "Product or item name must be 255 characters or fewer.";
  if (form.sku.length > 100) return "SKU / internal code must be 100 characters or fewer.";
  if (!/^\d+$/.test(form.quantity) || !Number.isInteger(quantity) || quantity < 1 || quantity > maxLabels) {
    return `Number of labels must be between 1 and ${maxLabels}.`;
  }
  return validateBarcodeValue(form.barcodeValue, form.format);
}

// Renders the barcode svg interface.
function BarcodeSvg({ barcode, className = "" }) {
  if (!barcode) return null;
  return (
    <svg
      role="img"
      aria-label={`${barcode.format} barcode for ${barcode.text}`}
      viewBox={`0 0 ${barcode.totalWidth} 58`}
      className={`h-20 w-full ${className}`}
      preserveAspectRatio="xMidYMid meet"
    >
      <rect width="100%" height="100%" fill="white" />
      {barcode.bars.map((bar) => (
        <rect key={`${bar.x}-${bar.width}`} x={bar.x} y="4" width={bar.width} height="42" fill="#0f172a" />
      ))}
      <text x="50%" y="55" textAnchor="middle" fontSize="8" fill="#0f172a">{barcode.text}</text>
    </svg>
  );
}

// Renders the barcode label interface.
function BarcodeLabel({ form, barcode }) {
  return (
    <div className="barcode-print-label w-full max-w-sm rounded-lg border border-slate-200 bg-white p-4 text-center">
      <p className="truncate text-sm font-semibold text-slate-800">{form.itemName || "Product name"}</p>
      {form.sku && <p className="mt-1 text-xs text-slate-500">SKU: {form.sku}</p>}
      <div className="mt-3"><BarcodeSvg barcode={barcode} /></div>
      <p className="mt-1 text-xs font-medium text-slate-700">{barcode?.text || "Barcode value"}</p>
    </div>
  );
}

// Renders the barcode generator interface.
function BarcodeGenerator() {
  const [barcodeScanningEnabled, setBarcodeScanningEnabled] = useState(true);
  const [barcodeSettingVerified, setBarcodeSettingVerified] = useState(false);
  const [barcodeSettingError, setBarcodeSettingError] = useState("");
  const location = useLocation();

  const [inventory, setInventory] = useState([]);
  const [inventoryLoading, setInventoryLoading] = useState(true);
  const [inventoryError, setInventoryError] = useState("");
  const [selectedInventoryId, setSelectedInventoryId] = useState("");
  const inventoryRequestId = useRef(0);
  const [purchaseItems] = useState(() => readInitialPurchasePayload(location.state));
  const [form, setForm] = useState(() => {
    if (purchaseItems.length === 0) return initialForm();
    const first = purchaseItems[0];
    const matched = inventory.find(
      (candidate) =>
        (first.itemCode && candidate.itemCode === first.itemCode) ||
        (first.itemName && candidate.itemName?.toLowerCase() === first.itemName.toLowerCase())
    );
    return buildFormFromItem(first, matched);
  });
  const [generated, setGenerated] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(() =>
    purchaseItems.length > 0
      ? `Loaded ${purchaseItems.length} item${purchaseItems.length > 1 ? "s" : ""} from purchase bill.`
      : ""
  );

  const loadBarcodeSetting = useCallback(async () => {
    try {
      const enabled = await fetchBarcodeScanningSetting();
      setBarcodeScanningEnabled(enabled);
      setBarcodeSettingVerified(true);
      setBarcodeSettingError("");
    } catch (loadError) {
      setBarcodeSettingVerified(false);
      setBarcodeSettingError(`Could not verify barcode scanning settings from MySQL: ${loadError.message || "Please retry."}`);
    }
  }, []);

  const loadInventory = useCallback(async () => {
    const requestId = ++inventoryRequestId.current;
    setInventory([]);
    setInventoryError("");
    setInventoryLoading(true);
    try {
      const databaseItems = await fetchBarcodeGeneratorItems();
      if (requestId !== inventoryRequestId.current) return;
      setInventory(databaseItems.filter((item) => String(item.type || item.itemType || item.item_type || "product").toLowerCase() !== "service"));
    } catch (loadError) {
      if (requestId !== inventoryRequestId.current) return;
      setInventory([]);
      setSelectedInventoryId("");
      setInventoryError(`Could not load inventory items from the database: ${loadError.message || "Please retry."}`);
    } finally {
      if (requestId === inventoryRequestId.current) setInventoryLoading(false);
    }
  }, []);

  useEffect(() => {
    const clearSelectedItem = () => {
      setSelectedInventoryId("");
      setForm((current) => ({ ...current, itemName: "", sku: "", barcodeValue: "" }));
      setGenerated(null);
      setError("");
      setNotice("");
      loadInventory();
      loadBarcodeSetting();
    };
    const handleStorage = (event) => {
      if (!event.key || event.key === STORAGE_MODE_KEY || event.key === AUTH_BUSINESS_ID_KEY) clearSelectedItem();
    };

    queueMicrotask(() => {
      loadInventory();
      loadBarcodeSetting();
    });
    window.addEventListener(AUTH_CHANGED_EVENT, clearSelectedItem);
    window.addEventListener("ledgerly:storage-mode-changed", clearSelectedItem);
    window.addEventListener("storage", handleStorage);
    return () => {
      inventoryRequestId.current += 1;
      window.removeEventListener(AUTH_CHANGED_EVENT, clearSelectedItem);
      window.removeEventListener("ledgerly:storage-mode-changed", clearSelectedItem);
      window.removeEventListener("storage", handleStorage);
    };
  }, [loadBarcodeSetting, loadInventory]);

  useEffect(() => {
    if (purchaseItems.length > 0) {
      try {
        sessionStorage.removeItem("ledgerly:barcodePurchaseItems");
      } catch {
        // Ignore storage cleanup errors
      }
    }
  }, [purchaseItems.length]);

  const selectedFormat = formats.find((format) => format.id === form.format);

  // Updates form.
  const updateForm = (field, value) => {
    if (["itemName", "sku", "barcodeValue"].includes(field)) setSelectedInventoryId("");
    setForm((current) => {
      const next = { ...current, [field]: value };
      if (field === "barcodeValue" && /[a-zA-Z\\-_]/.test(value) && (current.format === "EAN13" || current.format === "UPCA")) {
        next.format = "CODE128";
      }
      return next;
    });
    setGenerated(null);
    setError("");
    setNotice("");
  };

  // Handles inventory item.
  const chooseInventoryItem = (event) => {
    const item = inventory.find((candidate) => candidate.id === event.target.value);
    setGenerated(null);
    setError("");
    setNotice("");
    if (!item) {
      setSelectedInventoryId("");
      setForm((current) => ({ ...current, itemName: "", sku: "", barcodeValue: "" }));
      return;
    }
    setSelectedInventoryId(item.id);
    setForm((current) => ({
      ...current,
      itemName: item.itemName || item.name || "",
      sku: item.itemCode || "",
      barcodeValue: getItemBarcodeValue(item),
    }));
  };

  const choosePurchaseItem = (event) => {
    const idx = Number(event.target.value);
    const item = purchaseItems[idx];
    if (!item) return;
    const matched = inventory.find(
      (candidate) =>
        (item.itemCode && candidate.itemCode === item.itemCode) ||
        (item.itemName && candidate.itemName?.toLowerCase() === item.itemName.toLowerCase())
    );
    setSelectedInventoryId(matched?.id || "");
    setGenerated(null);
    setError("");
    setNotice("");
    setForm((current) => ({
      ...current,
      ...buildFormFromItem(item, matched),
    }));
  };

  // Generates result.
  const generate = () => {
    const validationError = validateForm(form);
    if (validationError) {
      setError(validationError);
      setGenerated(null);
      return;
    }
    setGenerated({ ...form, barcode: getBarcodeBars(form.barcodeValue, form.format) });
    setNotice("Barcode generated in this browser. It was not saved to inventory.");
  };

  // Downloads result.
  const download = () => {
    if (!generated?.barcode) {
      setError("Generate a valid barcode before downloading.");
      return;
    }
    try {
      const svg = document.querySelector("#generated-barcode svg")?.outerHTML;
      if (!svg) throw new Error("Barcode preview is unavailable.");
      const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      const filename = `${generated.itemName}-${generated.barcode.text}`
        .replace(/[^a-z0-9._-]+/gi, "-")
        .replace(/-+/g, "-")
        .replace(/^[.-]+|[.-]+$/g, "")
        .slice(0, 180) || "barcode";
      link.download = `${filename}.svg`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (downloadError) {
      setError(downloadError.message || "Unable to download the barcode.");
    }
  };

  // Prints result.
  const print = () => {
    if (!generated?.barcode) {
      setError("Generate a valid barcode before printing.");
      return;
    }
    const printWindow = window.open("", "_blank", "width=800,height=700");
    if (!printWindow) {
      setError("The print window was blocked. Allow pop-ups and try again.");
      return;
    }
    const label = document.querySelector("#generated-barcode .barcode-print-label")?.outerHTML;
    const copies = Array.from({ length: Number(generated.quantity) }, () => label).join("");
    printWindow.document.write(`<html><head><title>Barcode labels</title><style>
      @page { margin: 8mm; } body { margin: 0; font-family: Arial, sans-serif; }
      .sheet { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8mm; }
      .barcode-print-label { box-sizing: border-box; width: 80mm; padding: 4mm; text-align: center; border: 1px solid #cbd5e1; page-break-inside: avoid; break-inside: avoid; }
      .barcode-print-label p { margin: 1mm 0; font-size: 10pt; } .barcode-print-label svg { width: 100%; height: 22mm; }
    </style></head><body><div class="sheet">${copies}</div></body></html>`);
    printWindow.document.close();
    printWindow.focus();
    printWindow.print();
  };

  const barcode = generated?.barcode;
  const formPreview = useMemo(() => {
    const validationError = validateForm(form);
    return {
      ...form,
      barcode: barcode || (validationError ? null : getBarcodeBars(form.barcodeValue, form.format)),
    };
  }, [barcode, form]);

  return (
    <div className="min-h-full bg-slate-100 p-4 sm:p-5">
      <div className="mx-auto max-w-7xl space-y-5">
        <header>
          <h1 className="text-2xl font-bold text-slate-900">Barcode Generator</h1>
          <p className="mt-1 text-sm text-slate-500">Create scannable product labels in your browser without changing inventory data.</p>
        </header>

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
          <Card className="p-5">
            {barcodeSettingError && <p role="status" className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">{barcodeSettingError} Barcode generation and printing remain available.</p>}
            {barcodeSettingVerified && !barcodeScanningEnabled && (
              <div className="mb-4 flex items-start gap-3 rounded-lg border border-sky-200 border-l-4 border-l-sky-500 bg-sky-50/70 p-4 text-sm text-sky-900">
                <FiAlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-sky-600" />
                <p>Barcode Scanning Support is currently disabled in Settings &rarr; Item Settings. You can still generate and print labels here, but barcode lookup and scanning in Item forms and Invoices is turned off.</p>
              </div>
            )}
            <div className="flex items-start gap-3 rounded-lg bg-blue-50 p-4 text-sm text-blue-800">
              <FiInfo className="mt-0.5 h-4 w-4 shrink-0" />
              <p>Code 128 is suitable for internal product codes. EAN-13 and UPC-A require numeric retail identifiers with valid check digits.</p>
            </div>

            {purchaseItems.length > 0 && (
              <div className="mt-5">
                <label className="mb-2 block text-sm font-semibold text-slate-700" htmlFor="purchase-barcode-item">
                  Purchase bill items ({purchaseItems.length})
                </label>
                <select id="purchase-barcode-item" defaultValue="0" onChange={choosePurchaseItem} className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100">
                  {purchaseItems.map((item, idx) => (
                    <option key={`${item.id || item.itemName}-${idx}`} value={idx}>
                      {item.itemName}{item.labels ? ` (${item.labels} labels)` : ""}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="mt-5">
              <label className="mb-2 block text-sm font-semibold text-slate-700" htmlFor="inventory-item">Use an existing item</label>
              {inventoryLoading ? (
                <p role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">Loading inventory items from MySQL…</p>
              ) : inventoryError ? (
                <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
                  <p role="alert">{inventoryError}</p>
                  <Button onClick={loadInventory} className="mt-2 border border-rose-300 text-rose-800 hover:bg-white"><FiRefreshCw /> Retry database load</Button>
                </div>
              ) : inventory.length === 0 ? (
                <p className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">No product inventory items were returned by MySQL. You can still enter a label manually.</p>
              ) : (
                <select id="inventory-item" value={selectedInventoryId} onChange={chooseInventoryItem} className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100">
                  <option value="">Select an inventory item</option>
                  {inventory.map((item) => {
                    const codeOrBarcode = getItemBarcodeValue(item);
                    const name = item.itemName || item.name || "Unnamed item";
                    const itemCode = item.itemCode || "";
                    const details = [itemCode && `SKU ${itemCode}`, codeOrBarcode && `Barcode ${codeOrBarcode}`].filter(Boolean).join(" · ");
                    return <option key={item.id} value={item.id}>{name}{details ? ` (${details})` : ""}</option>;
                  })}
                </select>
              )}
            </div>

            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-semibold text-slate-700">
                Product or item name
                <input value={form.itemName} maxLength={255} onChange={(event) => updateForm("itemName", event.target.value)} placeholder="e.g. Cotton shirt" className="mt-2 h-10 w-full rounded-lg border border-slate-300 px-3 font-normal outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" />
              </label>
              <label className="text-sm font-semibold text-slate-700">
                SKU / internal code
                <input value={form.sku} maxLength={100} onChange={(event) => updateForm("sku", event.target.value)} placeholder="Optional" className="mt-2 h-10 w-full rounded-lg border border-slate-300 px-3 font-normal outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" />
              </label>
              <label className="text-sm font-semibold text-slate-700 sm:col-span-2">
                Barcode value
                <input value={form.barcodeValue} maxLength={MAX_BARCODE_VALUE_LENGTH} onChange={(event) => updateForm("barcodeValue", event.target.value)} placeholder={form.format === "CODE128" ? "e.g. PROD-1001" : "Enter numeric value"} className="mt-2 h-10 w-full rounded-lg border border-slate-300 px-3 font-normal outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" />
              </label>
              <label className="text-sm font-semibold text-slate-700">
                Barcode format
                <select value={form.format} onChange={(event) => updateForm("format", event.target.value)} className="mt-2 h-10 w-full rounded-lg border border-slate-300 bg-white px-3 font-normal outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100">
                  {formats.map((format) => <option key={format.id} value={format.id}>{format.label}</option>)}
                </select>
                <span className="mt-1 block text-xs font-normal text-slate-500">{selectedFormat.hint}</span>
              </label>
              <label className="text-sm font-semibold text-slate-700">
                Number of labels
                <input type="number" min="1" max={maxLabels} step="1" value={form.quantity} onChange={(event) => updateForm("quantity", event.target.value)} className="mt-2 h-10 w-full rounded-lg border border-slate-300 px-3 font-normal outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100" />
                <span className="mt-1 block text-xs font-normal text-slate-500">Maximum {maxLabels} labels per print.</span>
              </label>
            </div>

            {error && <div role="alert" className="mt-4 flex gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"><FiAlertCircle className="mt-0.5 shrink-0" />{error}</div>}
            {notice && <div role="status" className="mt-4 flex gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"><FiRefreshCw className="mt-0.5 shrink-0" />{notice}</div>}

            <div className="mt-5 flex flex-wrap gap-3">
              <Button onClick={generate} className="bg-[#1A1F71] text-white hover:bg-[#14185D]">Generate Barcode</Button>
              <Button onClick={download} className="border border-slate-300 text-slate-700 hover:bg-slate-50"><FiDownload /> Download SVG</Button>
              <Button onClick={print} className="border border-slate-300 text-slate-700 hover:bg-slate-50"><FiPrinter /> Print Labels</Button>
            </div>
          </Card>

          <Card id="generated-barcode" className="flex min-h-80 flex-col items-center justify-center p-5">
            <h2 className="mb-4 text-base font-bold text-slate-800">Barcode Preview</h2>
            {formPreview.barcode ? (
              <BarcodeLabel form={formPreview} barcode={formPreview.barcode} />
            ) : (
              <div className="grid min-h-48 w-full place-items-center rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">
                Enter valid details and click Generate Barcode.
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

export default BarcodeGenerator;
