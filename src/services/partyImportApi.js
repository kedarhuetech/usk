import { apiRequest } from "./apiClient.js";

export async function fetchImportParties() {
  const records = await apiRequest("/parties?limit=all");
  if (!Array.isArray(records)) throw new Error("The database returned an invalid party list. Retry before importing.");
  return records;
}

export function importPartiesBatch(requestId, rows) {
  return apiRequest("/parties/import", {
    method: "POST",
    body: JSON.stringify({ requestId, rows }),
  });
}
