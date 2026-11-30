import { apiRequest, API_BASE_URL } from "./apiClient.js";
import { defaultWhatsAppMarketingTemplates } from "../constants/whatsappMarketingData.js";

// Gets whats app connection status.
export async function getWhatsAppConnectionStatus() {
  return apiRequest("/auth/whatsapp/status");
}

// Gets whats app connection.
export async function getWhatsAppConnection() {
  return apiRequest("/whatsapp-business/connection");
}

// Starts whats app connection.
export async function startWhatsAppConnection() {
  const result = await apiRequest("/auth/whatsapp/start", { method: "POST" });
  window.location.assign(result.authorizationUrl);
}

// Connects whats app test mode.
export async function connectWhatsAppTestMode() {
  return apiRequest("/auth/whatsapp/test-connect", { method: "POST" });
}

// This helper handles whats app embedded signup logic.
export async function completeWhatsAppEmbeddedSignup(payload) {
  const enrichedPayload = {
    ...payload,
    redirectUri: typeof window !== "undefined" ? window.location.origin : "",
  };
  return apiRequest("/auth/whatsapp/embedded-signup", {
    method: "POST",
    body: JSON.stringify(enrichedPayload),
  });
}

// Gets whats app assets.
export async function getWhatsAppAssets({ businessId, wabaId } = {}) {
  const origin = typeof window !== "undefined" ? window.location.origin : "http://localhost:5000";
  const url = new URL(`${API_BASE_URL}/api/whatsapp-business/assets`, origin);
  if (businessId) url.searchParams.set("businessId", businessId);
  if (wabaId) url.searchParams.set("wabaId", wabaId);
  return apiRequest(url.pathname.replace(/^\/api/, "") + url.search);
}

// Gets whats app marketing templates from API.
export async function getWhatsAppMarketingTemplates(filters = {}) {
  try {
    const params = new URLSearchParams();
    if (filters.category && filters.category !== "All") params.set("category", filters.category);
    if (filters.subcategory && filters.subcategory !== "All") params.set("subcategory", filters.subcategory);
    if (filters.q && filters.q.trim()) params.set("q", filters.q.trim());
    const queryStr = params.toString() ? `?${params.toString()}` : "";
    const templates = await apiRequest(`/business-growth/whatsapp-marketing/templates${queryStr}`);
    const imageBaseUrl = API_BASE_URL || window.location.origin;
    const remote = (templates || []).map((template) => ({
      ...template,
      image: template.image?.startsWith("data:") || template.image?.startsWith("http")
        ? template.image
        : new URL(template.image, imageBaseUrl).toString(),
    }));
    if (remote.length > 0) {
      return remote;
    }
  } catch (error) {
    console.warn("Could not load backend marketing templates from API, using defaults:", error);
  }
  return defaultWhatsAppMarketingTemplates;
}

// Gets approved whats app templates.
export async function getApprovedWhatsAppTemplates() {
  return apiRequest("/whatsapp-business/templates");
}

// Gets whats app customers.
export async function getWhatsAppCustomers() {
  return apiRequest("/whatsapp-business/customers");
}

// Saves whats app selection.
export async function saveWhatsAppSelection(selection) {
  return apiRequest("/whatsapp-business/selection", {
    method: "POST",
    body: JSON.stringify(selection),
  });
}

// Validates whats app campaign.
export async function validateWhatsAppCampaign(payload) {
  return apiRequest("/whatsapp-business/campaigns/validate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// This helper handles whats app campaign logic.
export async function prepareWhatsAppCampaign(payload) {
  return apiRequest("/whatsapp-business/campaigns/prepare", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// Sends whats app campaign.
export async function sendWhatsAppCampaign(payload) {
  return apiRequest("/whatsapp-business/campaigns/send", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// This helper handles whats app campaign logic.
export async function scheduleWhatsAppCampaign(payload) {
  return apiRequest("/whatsapp-business/campaigns/schedule", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// Disconnects whats app business.
export async function disconnectWhatsAppBusiness() {
  return apiRequest("/auth/whatsapp/disconnect", { method: "POST" });
}

// Sends whats app test message.
export async function sendWhatsAppTestMessage(payload) {
  return apiRequest("/whatsapp-business/send-test", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// Requests approval for a new WhatsApp template from Meta.
export async function requestWhatsAppTemplateApproval(payload) {
  return apiRequest("/whatsapp-business/templates/request-approval", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}
