import { API_BASE_URL, apiRequest } from "./apiClient.js";
import { saveSmartAdsMetricsSnapshot, saveSmartAdsSettings } from "./smartAdsStorage.js";

function rememberSmartAdsSettings(settings) {
  try { saveSmartAdsSettings(settings); }
  catch { /* Browser preference storage must not block Meta's server-side session. */ }
}

// This helper handles api url logic.
function metaApiUrl(path) {
  return new URL(`${API_BASE_URL}${path}`, window.location.origin);
}

// Gets meta connection status.
export async function getMetaConnectionStatus() {
  const result = await apiRequest("/auth/meta/status");
  if (result.selection) rememberSmartAdsSettings({ selectedAssets: result.selection });
  return result;
}

// Gets meta ads insights.
export async function getMetaAdsInsights({ datePreset = "last_30d", signal } = {}) {
  const url = metaApiUrl("/api/meta/ads/insights");
  url.searchParams.set("datePreset", datePreset);
  const result = await apiRequest(url.pathname.replace(/^\/api/, "") + url.search, { signal, cache: "no-store" });
  if (result.account?.id) {
    try { saveSmartAdsMetricsSnapshot(`account:${result.account.id}:${datePreset}`, result); }
    catch { /* Keep live Insights usable even if the local snapshot cannot be cached. */ }
  }
  return result;
}

export async function getMetaCampaigns({ after = "", limit = 25, signal } = {}) {
  const url = metaApiUrl("/api/meta/ads/campaigns");
  if (after) url.searchParams.set("after", after);
  url.searchParams.set("limit", String(limit));
  return apiRequest(url.pathname.replace(/^\/api/, "") + url.search, { signal, cache: "no-store" });
}

export async function getMetaAccountEligibility({ signal } = {}) {
  const url = metaApiUrl("/api/meta/ads/account-eligibility");
  return apiRequest(url.pathname.replace(/^\/api/, "") + url.search, { signal, cache: "no-store" });
}

export async function setMetaCampaignStatus(campaignId, status) {
  return apiRequest(`/meta/ads/campaigns/${encodeURIComponent(campaignId)}/status`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }),
  });
}

export async function getMetaCampaignInsights(campaignId, { datePreset = "last_30d", signal } = {}) {
  const url = metaApiUrl(`/api/meta/ads/campaigns/${encodeURIComponent(campaignId)}/insights`);
  url.searchParams.set("datePreset", datePreset);
  const result = await apiRequest(url.pathname.replace(/^\/api/, "") + url.search, { signal, cache: "no-store" });
  try { saveSmartAdsMetricsSnapshot(`campaign:${campaignId}:${datePreset}`, result); }
  catch { /* Keep live Insights usable even if the local snapshot cannot be cached. */ }
  return result;
}

// Starts meta connection.
export async function startMetaConnection({ rerequest = false } = {}) {
  const result = await apiRequest("/auth/meta/start", {
    method: "POST",
    body: JSON.stringify({ rerequest }),
  });
  window.location.assign(result.authorizationUrl);
}

// Gets meta assets.
export async function getMetaAssets({ businessId } = {}) {
  const url = metaApiUrl("/api/meta-business/assets");
  if (businessId) url.searchParams.set("businessId", businessId);
  const result = await apiRequest(url.pathname.replace(/^\/api/, "") + url.search);
  if (result.selection) rememberSmartAdsSettings({ selectedAssets: result.selection });
  return result;
}

// Saves meta asset selection.
export async function saveMetaAssetSelection(selection) {
  rememberSmartAdsSettings({ selectedAssets: selection });
  const result = await apiRequest("/meta-business/selection", {
    method: "POST",
    body: JSON.stringify(selection),
  });
  if (result.selection) rememberSmartAdsSettings({ selectedAssets: result.selection });
  return result;
}

// Disconnects meta.
export async function disconnectMeta() {
  return apiRequest("/auth/meta/disconnect", {
    method: "POST",
  });
}

// This helper handles meta campaign logic.
export async function publishMetaCampaign(campaign) {
  return apiRequest("/meta/ads/publish", {
    method: "POST",
    body: JSON.stringify({ campaign }),
  });
}
