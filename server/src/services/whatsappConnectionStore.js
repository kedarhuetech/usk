// Implements the backend whatsapp connection store service.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getBusinessContextId } from "../utils/businessContext.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STORE_FILE = path.resolve(__dirname, "../../.whatsapp_connection_store.json");

const REQUIRED_WHATSAPP_PERMISSIONS = ["whatsapp_business_management", "whatsapp_business_messaging"];

function emptyConnection() {
  return {
  connected: false,
  source: "",
  user: null,
  permissions: [],
  token: null,
  assets: {
    businesses: [],
    wabas: [],
    phoneNumbers: [],
    templates: [],
    warnings: [],
  },
  selection: {
    businessId: "",
    wabaId: "",
    phoneNumberId: "",
    templateId: "",
  },
  connectedAt: null,
  lastError: "",
  lastTestResult: null,
  };
}

const whatsappConnections = new Map();
const DEFAULT_CONTEXT = "__unscoped_test_context__";

function resolveBusinessId(businessId) {
  return String(businessId || getBusinessContextId() || DEFAULT_CONTEXT).trim();
}

function connectionFor(businessId) {
  const id = resolveBusinessId(businessId);
  if (!whatsappConnections.has(id)) loadStore(id);
  if (!whatsappConnections.has(id)) whatsappConnections.set(id, emptyConnection());
  return whatsappConnections.get(id);
}

function saveConnection(businessId, next) {
  const id = resolveBusinessId(businessId);
  const connection = { ...connectionFor(id), ...next };
  whatsappConnections.set(id, connection);
  persistStore();
  return connection;
}

function persistStore() {
  try {
    fs.writeFileSync(STORE_FILE, JSON.stringify({ version: 2, connections: Object.fromEntries(whatsappConnections) }, null, 2), "utf8");
  } catch {}
}

function loadStore(businessId) {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const data = JSON.parse(fs.readFileSync(STORE_FILE, "utf8"));
      const id = resolveBusinessId(businessId);
      if (data?.connections && typeof data.connections === "object") {
        const saved = data.connections[id];
        if (saved && typeof saved === "object") whatsappConnections.set(id, saved);
      } else if (data?.businessId === id && data.connected) {
        whatsappConnections.set(id, data);
      }
    }
  } catch {}
}

// This helper handles assets logic.
function emptyAssets() {
  return {
    businesses: [],
    wabas: [],
    phoneNumbers: [],
    templates: [],
    warnings: [],
  };
}

// This helper handles selection logic.
function emptySelection() {
  return {
    businessId: "",
    wabaId: "",
    phoneNumberId: "",
    templateId: "",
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

// Gets required whats app permissions.
export function getRequiredWhatsAppPermissions() {
  return [...REQUIRED_WHATSAPP_PERMISSIONS];
}

// Finds by id.
function findById(records = [], id = "") {
  return records.find((record) => record.id === id) || null;
}

// Builds whats app readiness.
export function buildWhatsAppReadiness(connection = emptyConnection()) {
  const connected = Boolean(connection.connected);
  const assets = connection.assets || emptyAssets();
  const selection = connection.selection || emptySelection();
  const selectedWaba = findById(assets.wabas, selection.wabaId);
  const selectedPhoneNumber = findById(assets.phoneNumbers, selection.phoneNumberId);
  const selectedTemplate = findById(assets.templates, selection.templateId);
  // Handles templates.
  const approvedTemplates = (assets.templates || []).filter((template) => template.status === "APPROVED");
  const granted = grantedPermissions(connection.permissions);
  const missingPermissions = REQUIRED_WHATSAPP_PERMISSIONS.filter((permission) => !granted.has(permission));
  let blockingReason = "";
  let blockingCode = "";

  if (!connected) {
    blockingReason = "Connect WhatsApp Business before sending a test template message.";
    blockingCode = "WHATSAPP_NOT_CONNECTED";
  } else if (missingPermissions.length) {
    blockingReason = "WhatsApp permissions are incomplete. Reconnect and grant WhatsApp Business access.";
    blockingCode = "INSUFFICIENT_PERMISSION";
  } else if (!(assets.wabas || []).length) {
    blockingReason = "No WhatsApp Business Account found. Complete WhatsApp Business setup in Meta Business Manager.";
    blockingCode = "NO_WABA";
  } else if (!selectedWaba) {
    blockingReason = "Select a WhatsApp Business Account.";
    blockingCode = "NO_WABA";
  } else if (!(assets.phoneNumbers || []).length) {
    blockingReason = "No registered WhatsApp business phone number found for this account.";
    blockingCode = "NO_PHONE_NUMBER";
  } else if (!selectedPhoneNumber) {
    blockingReason = "Select a WhatsApp business phone number.";
    blockingCode = "NO_PHONE_NUMBER";
  } else if (!approvedTemplates.length) {
    blockingReason = "No approved WhatsApp message template found for this account.";
    blockingCode = "TEMPLATE_NOT_APPROVED";
  }

  return {
    connected,
    hasBusiness: Boolean((assets.businesses || []).length),
    hasWaba: Boolean((assets.wabas || []).length),
    hasSelectedWaba: Boolean(selectedWaba),
    hasPhoneNumber: Boolean((assets.phoneNumbers || []).length),
    hasSelectedPhoneNumber: Boolean(selectedPhoneNumber),
    hasApprovedTemplate: Boolean(approvedTemplates.length),
    hasSelectedApprovedTemplate: Boolean(selectedTemplate?.status === "APPROVED"),
    requiredPermissionsAvailable: !missingPermissions.length,
    readyToSend: connected && !blockingReason,
    blockingReason,
    blockingCode,
    missingPermissions,
  };
}

// This helper handles connection logic.
function publicConnection(businessId) {
  const whatsappConnection = connectionFor(businessId);
  const assets = whatsappConnection.assets || emptyAssets();
  const selection = whatsappConnection.selection || emptySelection();
  const firstApproved = (assets.templates || []).find((t) => t.status === "APPROVED");
  const autoTemplateId = selection.templateId || (firstApproved ? firstApproved.id : "");
  const autoWabaId = selection.wabaId || (assets.wabas?.length ? assets.wabas[0].id : "");
  const autoPhoneId = selection.phoneNumberId || (assets.phoneNumbers?.length ? assets.phoneNumbers[0].id : "");

  const effectiveSelection = {
    businessId: selection.businessId || (assets.businesses?.length ? assets.businesses[0].id : ""),
    wabaId: autoWabaId,
    phoneNumberId: autoPhoneId,
    templateId: autoTemplateId,
  };

  return {
    success: true,
    connected: whatsappConnection.connected,
    source: whatsappConnection.source,
    user: whatsappConnection.user,
    permissions: whatsappConnection.permissions,
    assets: whatsappConnection.assets,
    selection: effectiveSelection,
    readiness: buildWhatsAppReadiness({ ...whatsappConnection, selection: effectiveSelection }),
    connectedAt: whatsappConnection.connectedAt,
    lastError: whatsappConnection.lastError,
    lastTestResult: whatsappConnection.lastTestResult,
  };
}

// Gets whats app connection.
export function getWhatsAppConnection(businessId) {
  return connectionFor(businessId);
}

// Gets whats app public connection.
export function getWhatsAppPublicConnection(businessId) {
  return publicConnection(businessId);
}

// Sets whats app connection.
export function setWhatsAppConnection(nextConnection, businessId) {
  const current = connectionFor(businessId);
  saveConnection(businessId, {
    ...nextConnection,
    connected: true,
    source: nextConnection.source || current.source || "oauth",
    lastError: "",
    connectedAt: nextConnection.connectedAt || new Date().toISOString(),
  });
  return publicConnection(businessId);
}

// Sets whats app connection error.
export function setWhatsAppConnectionError(message, businessId) {
  saveConnection(businessId, {
    connected: false,
    source: "",
    user: null,
    permissions: [],
    token: null,
    assets: emptyAssets(),
    selection: emptySelection(),
    connectedAt: null,
    lastError: message || "WhatsApp connection failed",
    lastTestResult: null,
  });
  return publicConnection(businessId);
}

// Updates whats app connection snapshot.
export function updateWhatsAppConnectionSnapshot({ user, permissions, assets, selection } = {}, businessId) {
  const whatsappConnection = connectionFor(businessId);
  saveConnection(businessId, {
    connected: true,
    user: user || whatsappConnection.user,
    permissions: permissions || whatsappConnection.permissions,
    assets: assets || whatsappConnection.assets,
    selection: selection || whatsappConnection.selection,
    lastError: "",
  });
  return publicConnection(businessId);
}

// This helper handles whats app reconnect required logic.
export function markWhatsAppReconnectRequired(message, businessId) {
  const current = connectionFor(businessId);
  saveConnection(businessId, {
    connected: false,
    source: current.source,
    user: null,
    permissions: [],
    token: null,
    connectedAt: null,
    lastError: message || "WhatsApp token expired. Reconnect WhatsApp Business to continue.",
  });
  return publicConnection(businessId);
}

// Saves whats app selection.
export function saveWhatsAppSelection(selection = {}, businessId) {
  saveConnection(businessId, {
    selection: {
      businessId: selection.businessId || "",
      wabaId: selection.wabaId || "",
      phoneNumberId: selection.phoneNumberId || "",
      templateId: selection.templateId || "",
    },
  });
  return publicConnection(businessId);
}

// Saves whats app test result.
export function saveWhatsAppTestResult(result, businessId) {
  saveConnection(businessId, {
    lastTestResult: result || null,
  });
  return publicConnection(businessId);
}

// Disconnects whats app connection.
export function disconnectWhatsAppConnection(businessId) {
  whatsappConnections.set(resolveBusinessId(businessId), emptyConnection());
  persistStore();
  return publicConnection(businessId);
}
