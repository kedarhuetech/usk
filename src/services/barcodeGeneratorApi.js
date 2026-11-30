import { apiRequest } from "./apiClient.js";
import { isDatabaseMode } from "./dataStorageConfig.js";

export async function fetchBarcodeGeneratorItems() {
  if (!isDatabaseMode()) {
    throw new Error("Barcode Generator requires Database mode to load existing items.");
  }

  const items = await apiRequest("/items?limit=all");
  if (!Array.isArray(items)) {
    throw new Error("The database returned an invalid item list. Retry loading items.");
  }
  return items;
}

export async function fetchBarcodeScanningSetting() {
  if (!isDatabaseMode()) {
    throw new Error("Barcode Generator requires Database mode to verify barcode settings.");
  }
  const settings = await apiRequest("/settings");
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("The database returned invalid item settings.");
  }
  return settings.enableBarcodeScanning !== false;
}
