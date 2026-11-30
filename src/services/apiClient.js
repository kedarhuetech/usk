import { getActiveBusinessId } from "../config/businessConfig.js";

// Sends app requests to the existing backend with the active business context.
const RAW_URL = (typeof import.meta !== "undefined" && import.meta.env?.VITE_API_BASE_URL)
  || (typeof globalThis !== "undefined" && globalThis.process?.env?.VITE_API_BASE_URL)
  || (typeof window === "undefined" ? "http://127.0.0.1:5000" : "/api");
// Clean base URL without trailing slash or trailing /api
export const API_BASE_URL = RAW_URL.replace(/\/api\/?$/, "").replace(/\/$/, "");

// Adds the company header and sends a request through the shared API client.
export async function apiRequest(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }

  const activeBizId = getActiveBusinessId();
  const safeBizId = (!activeBizId || activeBizId === "local-development") ? "demo-business" : activeBizId;
  headers.set("X-Business-Id", safeBizId);

  // Attach JWT Bearer token if user is signed in
  if (typeof window !== "undefined" && window.localStorage) {
    const token = window.localStorage.getItem("usk_auth_token");
    if (token && !headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
  }

  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  // Automatically prefixes /api if not present
  const fullUrl = cleanPath.startsWith("/api")
    ? `${API_BASE_URL}${cleanPath}`
    : `${API_BASE_URL}/api${cleanPath}`;

  let response;
  try {
    response = await fetch(fullUrl, {
      ...options,
      headers,
      credentials: "include", // Preserves login session cookies
    });
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error(`Cannot reach the Vyapaar backend at ${API_BASE_URL || "the same-origin /api endpoint"}. Check that the backend is running and the Vite API proxy targets the correct port.`, { cause: error });
    }
    throw error;
  }

  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json()
    : await response.blob();

  if (!response.ok || (payload && payload.success === false)) {
    const error = new Error(payload?.message || `Request failed (${response.status})`);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }

  return payload?.data ?? payload;
}

export const companyProfileApi = {
  get: () => apiRequest("/settings/company-profile"),
  save: (profile) =>
    apiRequest("/settings/company-profile", {
      method: "POST",
      body: JSON.stringify(profile),
    }),
  uploadAsset: (file, assetType) => {
    const body = new FormData();
    body.append("file", file);
    if (assetType) body.append("assetType", assetType);
    return apiRequest("/settings/company-profile/assets", { method: "POST", body });
  },
};

export const businessGrowthApi = {
  list: (resource) => apiRequest(`/business-growth/${resource}`),
  listPage: (resource, { limit = 50, cursor = "" } = {}) => {
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set("cursor", cursor);
    return apiRequest(`/business-growth/${resource}?${query.toString()}`);
  },
  save: (resource, value) =>
    apiRequest(`/business-growth/${resource}`, {
      method: "POST",
      body: JSON.stringify(value),
    }),
  remove: (resource, id) =>
    apiRequest(`/business-growth/${resource}/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  upload: (file, entityType, entityId) => {
    const body = new FormData();
    body.append("file", file);
    body.append("entityType", entityType);
    if (entityId) body.append("entityId", entityId);
    return apiRequest("/business-growth/assets", { method: "POST", body });
  },
};

export const itemsApi = {
  uploadImage: (file) => {
    const body = new FormData();
    body.append("file", file);
    return apiRequest("/items/images", { method: "POST", body });
  },
  deleteImage: (imageId) => {
    return apiRequest(`/items/images/${encodeURIComponent(imageId)}`, { method: "DELETE" });
  },
  previewUnused: () => apiRequest("/items/unused/preview"),
  deleteUnused: () => apiRequest("/items/unused", { method: "DELETE" }),
};

export const tallyApi = {
  listBatches: (limit = 20) => apiRequest(`/utilities/tally/batches?limit=${encodeURIComponent(limit)}`),
  checkHash: (hash) => apiRequest(`/utilities/tally/batches/check-hash?hash=${encodeURIComponent(hash)}`),
  recordBatch: (payload) => apiRequest("/utilities/tally/batches", { method: "POST", body: JSON.stringify(payload) }),
};

export const transactionsApi = {
  uploadAttachment: (file) => {
    const body = new FormData();
    body.append("file", file);
    return apiRequest("/transactions/attachments", { method: "POST", body });
  },
  deleteAttachment: (fileId) => {
    return apiRequest(`/transactions/attachments/${encodeURIComponent(fileId)}`, { method: "DELETE" });
  },
};

// Provides the existing API operations for company business records.
export const businessDataApi = {
  // Reuses the existing API for item, party, and transaction records.
  summary: () => apiRequest("/business-data/summary"),
  list: (resource) => apiRequest(`/business-data/${resource}`),
  save: (resource, value) =>
    apiRequest(`/business-data/${resource}`, {
      method: "POST",
      body: JSON.stringify(value),
    }),
  remove: (resource, id) =>
    apiRequest(`/business-data/${resource}/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
};
