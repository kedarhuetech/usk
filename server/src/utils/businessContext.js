import { AsyncLocalStorage } from "node:async_hooks";

const businessContext = new AsyncLocalStorage();

export function runWithBusinessContext(businessId, callback) {
  const id = String(businessId || "").trim();
  if (!id) throw new Error("A business context is required.");
  return businessContext.run(id, callback);
}

export function getBusinessContextId() {
  return businessContext.getStore() || "";
}
