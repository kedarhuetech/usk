// Implements the update items in bulk page.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FiAlertCircle, FiCheckCircle, FiSearch, FiX } from "react-icons/fi";
import Button from "../../components/Common/Button";
import Card from "../../components/Common/Card";
import { units, taxModes, taxOptions, discountTypes } from "../../constants/itemsData";
import { isDatabaseMode, STORAGE_MODE_KEY } from "../../services/dataStorageConfig.js";
import { fetchItemsForBulkUpdate, updateItemsInBulk } from "../../services/itemsBulkUpdateApi.js";
import { useAppSettings } from "../../hooks/useAppSettings";
import { notifyBusinessDataChanged } from "../../services/businessDataChanged.js";

const fields = [
  { key: "itemName", label: "Item Name", type: "text" },
  { key: "hsn", label: "HSN / SAC", type: "text" },
  { key: "category", label: "Category", type: "text" },
  { key: "subCategory", label: "Sub-category", type: "text" },
  { key: "itemCode", label: "Item Code", type: "text" },
  { key: "barcode", label: "Barcode", type: "text" },
  { key: "itemType", label: "Item Type", type: "select", options: ["product", "service"] },
  { key: "unit", label: "Unit", type: "select", options: units },
  { key: "salePrice", label: "Sale Price", type: "number" },
  { key: "saleTaxMode", label: "Sale Tax Mode", type: "select", options: taxModes },
  { key: "purchasePrice", label: "Purchase Price", type: "number" },
  { key: "purchaseTaxMode", label: "Purchase Tax Mode", type: "select", options: taxModes },
  { key: "discount", label: "Discount", type: "number" },
  { key: "discountType", label: "Discount Type", type: "select", options: discountTypes },
  { key: "taxRate", label: "Tax Rate", type: "select", options: taxOptions },
  { key: "openingQuantity", label: "Opening Quantity", type: "number" },
  { key: "atPrice", label: "At Price", type: "number" },
  { key: "asOfDate", label: "As Of Date", type: "date" },
  { key: "location", label: "Location", type: "text" },
  { key: "minimumStock", label: "Minimum Stock", type: "number" },
  { key: "description", label: "Description", type: "textarea" },
  { key: "isActive", label: "Active Status", type: "select", options: ["Active", "Inactive"] },
];

const numericFields = new Set(["salePrice", "purchasePrice", "discount", "openingQuantity", "atPrice", "minimumStock"]);

// This helper handles value logic.
function itemValue(item, key) {
  if (key === "itemName") return item.itemName || item.name || "";
  if (key === "itemCode") return item.itemCode || item.code || "";
  if (key === "barcode") return item.barcode || "";
  if (key === "unit") return item.unit || item.baseUnit || "";
  if (key === "hsn") return item.hsn || item.hsnCode || item.sac || "";
  if (key === "subCategory") return item.subCategory || item.sub_category || "";
  if (key === "itemType") return item.type || item.itemType || "product";
  if (key === "minimumStock") return item.minimumStock ?? item.minStock ?? "";
  if (key === "openingQuantity") return item.openingQuantity ?? item.openingStock ?? item.stock ?? "";
  if (key === "isActive") return item.isActive === false ? "Inactive" : "Active";
  return item[key] ?? "";
}

// Renders the update items in bulk interface.
function UpdateItemsInBulk() {
  const appSettings = useAppSettings();
  const enableItemCategory = appSettings.enableItemCategory ?? true;
  const [items, setItems] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("All categories");
  const [type, setType] = useState("All types");
  const [selectedField, setSelectedField] = useState("");
  const [fieldValues, setFieldValues] = useState({});
  const [step, setStep] = useState("select");
  const [loading, setLoading] = useState(true);
  const [databaseMode, setDatabaseMode] = useState(isDatabaseMode);
  const [databaseItemsLoaded, setDatabaseItemsLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const loadRequestId = useRef(0);

  const loadItems = useCallback(async () => {
    const requestId = ++loadRequestId.current;
    setItems([]);
    setSelectedIds([]);
    setDatabaseItemsLoaded(false);
    setError("");
    setStatus("");
    setDatabaseMode(isDatabaseMode());
    if (!isDatabaseMode()) {
      setLoading(false);
      setError("Database mode is required. Switch storage mode to Database, then retry loading items.");
      return false;
    }

    setLoading(true);
    setStatus("Loading items from database…");
    try {
      const databaseItems = await fetchItemsForBulkUpdate();
      if (requestId !== loadRequestId.current || !isDatabaseMode()) return;
      setItems(databaseItems);
      setDatabaseItemsLoaded(true);
      setStatus(`Database items loaded successfully (${databaseItems.length}).`);
      return true;
    } catch (loadError) {
      if (requestId !== loadRequestId.current) return false;
      setItems([]);
      setError(`Could not load items from the database: ${loadError.message || "Please retry."}`);
      setStatus("");
      return false;
    } finally {
      if (requestId === loadRequestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) loadItems();
    });
    const refreshStorageMode = () => {
      const databaseIsEnabled = isDatabaseMode();
      setDatabaseMode(databaseIsEnabled);
      if (!databaseIsEnabled) {
        loadRequestId.current += 1;
        setLoading(false);
        setItems([]);
        setSelectedIds([]);
        setDatabaseItemsLoaded(false);
        setStep("select");
        setStatus("");
        setError("Database mode is required. Switch storage mode to Database, then retry loading items.");
      } else {
        loadItems();
      }
    };
    const refreshFromStorage = (event) => {
      if (!event.key || event.key === STORAGE_MODE_KEY) refreshStorageMode();
    };
    window.addEventListener("ledgerly:storage-mode-changed", refreshStorageMode);
    window.addEventListener("storage", refreshFromStorage);
    return () => {
      active = false;
      loadRequestId.current += 1;
      window.removeEventListener("ledgerly:storage-mode-changed", refreshStorageMode);
      window.removeEventListener("storage", refreshFromStorage);
    };
  }, [loadItems]);

  const categories = useMemo(() => ["All categories", ...new Set(items.map((item) => item.category).filter(Boolean))], [items]);
  const visibleItems = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter((item) => {
      const matchesQuery = !needle || `${item.itemName || item.name || ""} ${item.itemCode || item.code || ""}`.toLowerCase().includes(needle);
      const matchesCategory = !enableItemCategory || category === "All categories" || item.category === category;
      const matchesType = type === "All types" || (item.type || "product") === type;
      return matchesQuery && matchesCategory && matchesType;
    });
  }, [items, query, category, type, enableItemCategory]);
  const selectedItems = useMemo(() => items.filter((item) => selectedIds.includes(item.id)), [items, selectedIds]);
  const activeFields = fields;
  const selectedFieldDefinition = activeFields.find((field) => field.key === selectedField);

  // Toggles item.
  const toggleItem = (id) => setSelectedIds((current) => current.includes(id) ? current.filter((value) => value !== id) : [...current, id]);
  // Toggles visible.
  const toggleVisible = () => {
    const visibleIds = visibleItems.map((item) => item.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
    setSelectedIds((current) => allSelected ? current.filter((id) => !visibleIds.includes(id)) : [...new Set([...current, ...visibleIds])]);
  };
  // Handles field.
  const chooseField = (key) => {
    setSelectedField(key);
    if (!(key in fieldValues)) setFieldValues((current) => ({ ...current, [key]: "" }));
  };
  // Validates result.
  const validate = () => {
    if (!selectedItems.length) return "Select at least one existing item.";
    if (!selectedFieldDefinition) return "Choose one existing item field to update.";
    const value = String(fieldValues[selectedField] ?? "").trim();
    if (selectedField === "itemName") {
      if (!value) return "Item Name cannot be blank.";
      if (selectedItems.length > 1) return "Cannot bulk rename multiple items to the exact same Item Name. Item names must be unique.";
    }
    if (selectedFieldDefinition.type === "select" && !value) return `Choose a ${selectedFieldDefinition.label}.`;
    if (selectedField === "itemCode" && value && selectedItems.length > 1) {
      return "Cannot assign the same Item Code to multiple items. Item codes must be unique.";
    }
    if (selectedField === "barcode" && value && selectedItems.length > 1) {
      return "Cannot assign the same Barcode to multiple items. Barcodes must be unique.";
    }
    if (numericFields.has(selectedField) && value && (!Number.isFinite(Number(value)) || Number(value) < 0 || !/^\d+(?:\.\d{1,2})?$/.test(value))) return `${selectedFieldDefinition.label} must be a non-negative number with at most two decimal places.`;
    if (selectedField === "openingQuantity" && selectedItems.some((item) => item.isBatchTracked || item.isSerialTracked || item.batches?.length)) {
      return "Opening quantity cannot be bulk changed for batch or serial tracked items. Update their stock details individually.";
    }
    return "";
  };
  // Handles to preview.
  const continueToPreview = () => {
    const validationError = validate();
    if (validationError) { setError(validationError); return; }
    setError("");
    setStep("preview");
  };
  // Applies update.
  const applyUpdate = async () => {
    const validationError = validate();
    if (validationError) { setError(validationError); return; }
    setSaving(true);
    setError("");
    setStatus("Updating items in database…");
    const value = fieldValues[selectedField] ?? "";
    try {
      const result = await updateItemsInBulk({
        itemIds: selectedItems.map((item) => item.id),
        field: selectedField,
        value,
      });
      notifyBusinessDataChanged();
      setSelectedIds([]);
      setStep("select");
      const refreshed = await loadItems();
      setStatus(refreshed
        ? `All ${result.updatedCount} item updates committed successfully and reloaded from the database.`
        : `All ${result.updatedCount} item updates committed, but the item list could not be reloaded. Retry the database load.`);
    } catch (err) {
      setError(`Bulk update failed. No changes were committed. ${err.message || "Retry the update."}`);
      setStatus("");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-full bg-slate-100 p-4 sm:p-5">
      <div className="mx-auto max-w-7xl space-y-5">
        <header><h1 className="text-2xl font-bold text-slate-900">Update Items In Bulk</h1><p className="mt-1 text-sm text-slate-500">Load existing items from the database, choose a field, review the change, and commit the update to MySQL.</p></header>
        {error && <p role="alert" className="flex gap-2 rounded-lg bg-rose-50 p-3 text-sm text-rose-800"><FiAlertCircle />{error}</p>}
        {status && <p role="status" className="flex gap-2 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800"><FiCheckCircle />{status}</p>}
        {!loading && !databaseItemsLoaded && <Button onClick={loadItems} className="border border-slate-300 text-slate-700 hover:bg-white">Retry database load</Button>}
        {step === "select" ? (
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 border-b border-slate-200 p-4">
              <label className="flex min-w-56 flex-1 items-center gap-2 rounded-md border border-slate-300 bg-white px-3"><FiSearch className="text-slate-400" /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search item name or code" className="h-10 w-full outline-none" /></label>
              {enableItemCategory && <select value={category} onChange={(event) => setCategory(event.target.value)} className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm"><option>All categories</option>{categories.slice(1).map((value) => <option key={value}>{value}</option>)}</select>}
              <select value={type} onChange={(event) => setType(event.target.value)} className="h-10 rounded-md border border-slate-300 bg-white px-3 text-sm"><option>All types</option><option value="product">Products</option><option value="service">Services</option></select>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3 text-sm"><label className="flex items-center gap-2 font-semibold text-slate-700"><input type="checkbox" checked={visibleItems.length > 0 && visibleItems.every((item) => selectedIds.includes(item.id))} onChange={toggleVisible} />Select visible ({visibleItems.length})</label><span className="text-slate-500">{selectedIds.length} selected</span></div>
            {loading ? <p className="p-8 text-center text-sm text-slate-500">Loading items from database…</p> : databaseItemsLoaded && <div className="max-h-[28rem] overflow-auto"><table className="min-w-full text-left text-sm"><thead className="bg-white text-xs uppercase text-slate-500"><tr><th className="w-12 px-4 py-3"></th><th className="px-4 py-3">Item</th><th className="px-4 py-3">Code</th>{enableItemCategory && <th className="px-4 py-3">Category</th>}<th className="px-4 py-3">Type</th></tr></thead><tbody>{visibleItems.map((item) => <tr key={item.id} className="border-t border-slate-100"><td className="px-4 py-3"><input type="checkbox" checked={selectedIds.includes(item.id)} onChange={() => toggleItem(item.id)} aria-label={`Select ${item.itemName || item.name}`} /></td><td className="px-4 py-3 font-semibold text-slate-800">{item.itemName || item.name || "-"}</td><td className="px-4 py-3 text-slate-600">{item.itemCode || item.code || "-"}</td>{enableItemCategory && <td className="px-4 py-3 text-slate-600">{item.category || "-"}</td>}<td className="px-4 py-3 text-slate-600">{item.type || "product"}</td></tr>)}</tbody></table>{!visibleItems.length && <p className="p-8 text-center text-sm text-slate-500">No items match the current search and filters.</p>}</div>}
            {databaseItemsLoaded && <div className="flex flex-wrap items-end gap-3 border-t border-slate-200 p-4"><label className="min-w-64 flex-1 text-sm font-semibold text-slate-700">Field to update<select value={selectedField} onChange={(event) => chooseField(event.target.value)} className="mt-1 h-10 w-full rounded-md border border-slate-300 bg-white px-3 font-normal"><option value="">Choose a supported field</option>{activeFields.map((field) => <option key={field.key} value={field.key}>{field.label}</option>)}</select></label>{selectedFieldDefinition && <label className="min-w-64 flex-1 text-sm font-semibold text-slate-700">New value{selectedFieldDefinition.type === "select" ? <select value={fieldValues[selectedField] || ""} onChange={(event) => setFieldValues((current) => ({ ...current, [selectedField]: event.target.value }))} className="mt-1 h-10 w-full rounded-md border border-slate-300 bg-white px-3 font-normal"><option value="">Choose value</option>{selectedFieldDefinition.options.map((option) => <option key={option} value={option}>{option === "product" ? "Product" : option === "service" ? "Service" : option}</option>)}</select> : selectedFieldDefinition.type === "textarea" ? <textarea rows={3} value={fieldValues[selectedField] || ""} onChange={(event) => setFieldValues((current) => ({ ...current, [selectedField]: event.target.value }))} className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-normal" /> : <input type={selectedFieldDefinition.type} value={fieldValues[selectedField] || ""} onChange={(event) => setFieldValues((current) => ({ ...current, [selectedField]: event.target.value }))} className="mt-1 h-10 w-full rounded-md border border-slate-300 px-3 font-normal" />}</label>}<Button onClick={continueToPreview} disabled={!databaseItemsLoaded || !databaseMode || !selectedIds.length || !selectedField} className="bg-emerald-600 text-white hover:bg-emerald-700">Review Changes</Button></div>}
          </Card>
        ) : (
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4"><div><h2 className="font-bold text-slate-800">Review bulk update</h2><p className="text-sm text-slate-500">{selectedItems.length} existing item{selectedItems.length === 1 ? "" : "s"} will be updated.</p></div><div className="flex gap-3"><Button onClick={() => setStep("select")} disabled={saving} className="border border-slate-300 text-slate-700 hover:bg-white"><FiX /> Back</Button><Button onClick={applyUpdate} disabled={saving || !databaseMode || !databaseItemsLoaded} className="bg-emerald-600 text-white hover:bg-emerald-700">{saving ? "Updating items in database…" : "Confirm Update"}</Button></div></div>
            <div className="overflow-auto"><table className="min-w-full text-left text-sm"><thead className="bg-slate-50 text-xs uppercase text-slate-500"><tr><th className="px-4 py-3">Item</th><th className="px-4 py-3">Current {selectedFieldDefinition?.label}</th><th className="px-4 py-3">New {selectedFieldDefinition?.label}</th></tr></thead><tbody>{selectedItems.map((item) => <tr key={item.id} className="border-t border-slate-100"><td className="px-4 py-3 font-semibold text-slate-800">{item.itemName || item.name}</td><td className="px-4 py-3 text-slate-600">{String(itemValue(item, selectedField) || "-")}</td><td className="px-4 py-3 font-semibold text-emerald-700">{String(fieldValues[selectedField] || "-")}</td></tr>)}</tbody></table></div>
            <p className="border-t border-slate-200 bg-amber-50 p-4 text-sm text-amber-800">Only <strong>{selectedFieldDefinition?.label}</strong> will change. All other saved item fields remain unchanged.</p>
          </Card>
        )}
      </div>
    </div>
  );
}

export default UpdateItemsInBulk;
