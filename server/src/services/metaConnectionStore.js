// Keeps Meta credentials and selections isolated per authenticated business.
import { getBusinessContextId } from "../utils/businessContext.js";

function emptyConnection() {
  return {
  connected: false,
  user: null,
  permissions: [],
  token: null,
  assets: {
    businesses: [],
    pages: [],
    instagramAccounts: [],
    adAccounts: [],
    warnings: [],
  },
  selection: {
    businessId: "",
    pageId: "",
    instagramAccountId: "",
    adAccountId: "",
  },
  connectedAt: null,
  lastError: "",
  };
}

const metaConnections = new Map();
const DEFAULT_CONTEXT = "__unscoped_test_context__";

function resolveBusinessId(businessId) {
  return String(businessId || getBusinessContextId() || DEFAULT_CONTEXT).trim();
}

function connectionFor(businessId) {
  const id = resolveBusinessId(businessId);
  if (!metaConnections.has(id)) metaConnections.set(id, emptyConnection());
  return metaConnections.get(id);
}

function saveConnection(businessId, next) {
  const id = resolveBusinessId(businessId);
  const connection = { ...connectionFor(id), ...next };
  metaConnections.set(id, connection);
  return connection;
}

const REQUIRED_PUBLISH_PERMISSIONS = ["ads_management", "ads_read", "business_management", "pages_show_list", "pages_read_engagement"];
const PAGE_ADVERTISE_TASKS = new Set(["ADVERTISE", "MANAGE", "CREATE_CONTENT", "MODERATE"]);

// This helper handles assets logic.
function emptyAssets() {
  return {
    businesses: [],
    pages: [],
    instagramAccounts: [],
    adAccounts: [],
    warnings: [],
  };
}

// This helper handles selection logic.
function emptySelection() {
  return {
    businessId: "",
    pageId: "",
    instagramAccountId: "",
    adAccountId: "",
  };
}

// This helper handles permissions logic.
function grantedPermissions(permissions = []) {
  return new Set(
    permissions
      .filter((permission) => permission?.status === "granted")
      .map((permission) => permission.permission),
  );
}

// Finds by id.
function findById(records = [], id = "") {
  return records.find((record) => record.id === id) || null;
}

// This helper handles advertising access logic.
function pageAdvertisingAccess(page = null) {
  const tasks = Array.isArray(page?.tasks) ? page.tasks : [];
  if (!tasks.length) return "unknown";
  return tasks.some((task) => PAGE_ADVERTISE_TASKS.has(task)) ? true : false;
}

// Builds meta readiness.
export function buildMetaReadiness(connection = emptyConnection()) {
  const connected = Boolean(connection.connected);
  const assets = connection.assets || emptyAssets();
  const selection = connection.selection || emptySelection();
  const selectedPage = findById(assets.pages, selection.pageId);
  const selectedAdAccount = findById(assets.adAccounts, selection.adAccountId);
  const granted = grantedPermissions(connection.permissions);
  const missingPermissions = REQUIRED_PUBLISH_PERMISSIONS.filter((permission) => !granted.has(permission));
  const selectedPageAccess = pageAdvertisingAccess(selectedPage);
  let hasRequiredAccess = "unknown";
  let blockingReason = "";
  let blockingCode = "";

  if (!connected) {
    blockingReason = "Connect Meta before publishing Smart Ads.";
    blockingCode = "META_NOT_CONNECTED";
    hasRequiredAccess = false;
  } else if (!(assets.pages || []).length) {
    blockingReason = "No Facebook Page found. Smart Ads requires a Facebook Page to publish ads.";
    blockingCode = "META_PAGE_REQUIRED";
    hasRequiredAccess = false;
  } else if (!(assets.adAccounts || []).length) {
    blockingReason = "No Ad Account found. A Meta Ad Account is required to publish ads.";
    blockingCode = "META_AD_ACCOUNT_REQUIRED";
    hasRequiredAccess = false;
  } else if (!selectedPage) {
    blockingReason = "Select a Facebook Page before publishing Smart Ads.";
    blockingCode = "META_PAGE_SELECTION_REQUIRED";
  } else if (!selectedAdAccount) {
    blockingReason = "Select a Meta Ad Account before publishing Smart Ads.";
    blockingCode = "META_AD_ACCOUNT_SELECTION_REQUIRED";
  } else if (missingPermissions.length) {
    blockingReason = "Meta permissions are incomplete. Reconnect Meta and grant the required advertising access.";
    blockingCode = "META_PERMISSION_REQUIRED";
    hasRequiredAccess = false;
  } else if (selectedPageAccess === false) {
    blockingReason = "You don't have permission to advertise with this Facebook Page or Ad Account.";
    blockingCode = "META_ASSET_ACCESS_REQUIRED";
    hasRequiredAccess = false;
  } else {
    hasRequiredAccess = true;
  }

  const readyToPublish = connected && Boolean(selectedPage) && Boolean(selectedAdAccount) && hasRequiredAccess === true;

  return {
    connected,
    hasBusiness: Boolean((assets.businesses || []).length),
    hasPage: Boolean((assets.pages || []).length),
    hasAdAccount: Boolean((assets.adAccounts || []).length),
    hasSelectedPage: Boolean(selectedPage),
    hasSelectedAdAccount: Boolean(selectedAdAccount),
    hasRequiredAccess,
    instagramRequired: false,
    hasInstagram: Boolean(selection.instagramAccountId),
    readyToPublish,
    blockingReason,
    blockingCode,
    missingPermissions,
  };
}

// This helper handles connection logic.
function publicConnection(businessId) {
  const metaConnection = connectionFor(businessId);
  return {
    connected: metaConnection.connected,
    user: metaConnection.user,
    permissions: metaConnection.permissions,
    assets: metaConnection.assets,
    selection: metaConnection.selection,
    readiness: buildMetaReadiness(metaConnection),
    connectedAt: metaConnection.connectedAt,
    lastError: metaConnection.lastError,
  };
}

// Gets meta connection.
export function getMetaConnection(businessId) {
  return connectionFor(businessId);
}

// Gets meta public connection.
export function getMetaPublicConnection(businessId) {
  return publicConnection(businessId);
}

// Sets meta connection.
export function setMetaConnection(nextConnection, businessId) {
  saveConnection(businessId, {
    ...nextConnection,
    connected: true,
    lastError: "",
    connectedAt: nextConnection.connectedAt || new Date().toISOString(),
  });
  return publicConnection(businessId);
}

// Sets meta connection error.
export function setMetaConnectionError(message, businessId) {
  saveConnection(businessId, {
    connected: false,
    user: null,
    permissions: [],
    token: null,
    assets: emptyAssets(),
    selection: emptySelection(),
    connectedAt: null,
    lastError: message || "Meta connection failed",
  });
  return publicConnection(businessId);
}

// Updates meta assets.
export function updateMetaAssets(assets, businessId) {
  const metaConnection = connectionFor(businessId);
  saveConnection(businessId, {
    assets: assets || metaConnection.assets,
  });
  return publicConnection(businessId);
}

// Updates meta connection snapshot.
export function updateMetaConnectionSnapshot({ user, permissions, assets, selection } = {}, businessId) {
  const metaConnection = connectionFor(businessId);
  saveConnection(businessId, {
    connected: true,
    user: user || metaConnection.user,
    permissions: permissions || metaConnection.permissions,
    assets: assets || metaConnection.assets,
    selection: selection || metaConnection.selection,
    lastError: "",
  });
  return publicConnection(businessId);
}

// This helper handles meta reconnect required logic.
export function markMetaReconnectRequired(message, businessId) {
  saveConnection(businessId, {
    connected: false,
    user: null,
    permissions: [],
    token: null,
    connectedAt: null,
    lastError: message || "Meta token expired. Reconnect Meta to continue.",
  });
  return publicConnection(businessId);
}

// Saves meta selection.
export function saveMetaSelection(selection = {}, businessId) {
  saveConnection(businessId, {
    selection: {
      businessId: selection.businessId || "",
      pageId: selection.pageId || "",
      instagramAccountId: selection.instagramAccountId || "",
      adAccountId: selection.adAccountId || "",
    },
  });
  return publicConnection(businessId);
}

// Disconnects meta connection.
export function disconnectMetaConnection(businessId) {
  metaConnections.set(resolveBusinessId(businessId), emptyConnection());
  return publicConnection(businessId);
}
