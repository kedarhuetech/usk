import { apiRequest } from "./apiClient.js";
import { isDatabaseMode } from "./dataStorageConfig.js";

function requireDatabaseMode() {
  if (!isDatabaseMode()) {
    throw new Error("Update Items In Bulk requires Database mode. Switch storage mode to Database and retry.");
  }
}

export async function fetchItemsForBulkUpdate() {
  requireDatabaseMode();
  const items = await apiRequest("/items?limit=all");
  if (!Array.isArray(items)) {
    throw new Error("The database returned an invalid item list. Retry loading items.");
  }
  return items;
}

export async function updateItemsInBulk({ itemIds, field, value }) {
  requireDatabaseMode();
  return apiRequest("/items/bulk-update", {
    method: "POST",
    body: JSON.stringify({ itemIds, field, value }),
  });
}
