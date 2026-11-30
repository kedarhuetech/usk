// Defines backend API routes for meta auth.
import { Router } from "express";
import { getMetaOAuthConfig } from "../config/metaOAuth.js";
import { fetchMetaAssets } from "../services/metaAssetsService.js";
import {
  META_OAUTH_STATE_COOKIE,
  buildMetaAuthorizationRequest,
  exchangeCodeForAccessToken,
  exchangeForLongLivedUserToken,
  getMetaPermissions,
  getMetaUser,
  normalizeMetaError,
  validateMetaOAuthState,
} from "../services/metaOAuthService.js";
import {
  disconnectMetaConnection,
  getMetaPublicConnection,
  setMetaConnection,
  setMetaConnectionError,
} from "../services/metaConnectionStore.js";
import { requireAuth } from "../middleware/authMiddleware.js";
import { runWithBusinessContext } from "../utils/businessContext.js";

const router = Router();
const OAUTH_COOKIE_PATH = "/api/auth/meta";

// Checks whether secure request.
function isSecureRequest(req) {
  return req.secure || String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
}

// This helper handles cookie options logic.
function oauthCookieOptions(req, maxAge) {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(req),
    path: OAUTH_COOKIE_PATH,
    ...(maxAge ? { maxAge } : {}),
  };
}

// Reads cookie.
function readCookie(req, name) {
  const cookies = String(req.headers.cookie || "").split(";");
  const found = cookies.find((cookie) => cookie.trim().startsWith(`${name}=`));
  if (!found) return "";
  return decodeURIComponent(found.trim().slice(name.length + 1));
}

// Clears meta o auth state cookie.
function clearMetaOAuthStateCookie(req, res) {
  res.clearCookie(META_OAUTH_STATE_COOKIE, oauthCookieOptions(req));
  res.clearCookie("vyapar_meta_oauth_state", oauthCookieOptions(req));
}

// This helper handles ads redirect logic.
function smartAdsRedirect(status, message = "") {
  const config = getMetaOAuthConfig();
  const url = new URL("/business-growth/smart-ads", config.clientOrigin);
  url.searchParams.set("meta", status);
  if (message) url.searchParams.set("message", message);
  return url.toString();
}

function startMetaOAuth(req, res, respondWithUrl = false) {
  try {
    const { authorizationUrl, stateCookie, maxAgeMs } = buildMetaAuthorizationRequest(req.body?.returnTo || req.query.returnTo, {
      rerequest: req.body?.rerequest === true || req.body?.rerequest === "true" || req.query.rerequest === "true",
      businessId: req.user.businessId,
    });
    res.cookie(META_OAUTH_STATE_COOKIE, stateCookie, oauthCookieOptions(req, maxAgeMs));
    return respondWithUrl ? res.json({ success: true, authorizationUrl }) : res.redirect(authorizationUrl);
  } catch (error) {
    const normalized = normalizeMetaError(error, "Unable to start Meta OAuth");
    if (respondWithUrl) return res.status(503).json({ success: false, message: normalized.message });
    return res.redirect(smartAdsRedirect("error", normalized.message));
  }
}

router.post("/meta/start", requireAuth, (req, res) => startMetaOAuth(req, res, true));
router.get("/meta", requireAuth, (req, res) => startMetaOAuth(req, res));

router.get("/meta/callback", async (req, res) => {
  const { code, state, error, error_description } = req.query;
  const stateCookie = readCookie(req, META_OAUTH_STATE_COOKIE) || readCookie(req, "vyapar_meta_oauth_state");
  clearMetaOAuthStateCookie(req, res);

  const stateRecord = validateMetaOAuthState(String(state || ""), stateCookie);
  if (!stateRecord?.businessId) {
    return res.redirect(smartAdsRedirect("error", "Meta OAuth state is invalid or expired."));
  }
  const businessId = stateRecord.businessId;

  if (error) {
    const message = String(error_description || error || "Meta login was cancelled.");
    setMetaConnectionError(message, businessId);
    return res.redirect(smartAdsRedirect("error", message));
  }

  if (!code) {
    const message = "Meta authorization code missing.";
    setMetaConnectionError(message, businessId);
    return res.redirect(smartAdsRedirect("error", message));
  }

  return runWithBusinessContext(businessId, async () => {
   try {
    const shortLivedToken = await exchangeCodeForAccessToken(String(code));
    let tokenPayload = shortLivedToken;
    let longLived = false;

    try {
      tokenPayload = await exchangeForLongLivedUserToken(shortLivedToken.access_token);
      longLived = true;
    } catch {
      tokenPayload = shortLivedToken;
    }

    const accessToken = tokenPayload.access_token;
    const [user, permissions, assets] = await Promise.all([
      getMetaUser(accessToken),
      getMetaPermissions(accessToken),
      fetchMetaAssets(accessToken),
    ]);

    setMetaConnection({
      user,
      permissions,
      assets,
      token: {
        accessToken,
        tokenType: tokenPayload.token_type || "bearer",
        expiresIn: tokenPayload.expires_in || shortLivedToken.expires_in || null,
        longLived,
        obtainedAt: new Date().toISOString(),
      },
    }, businessId);

    return res.redirect(smartAdsRedirect("connected"));
  } catch (callbackError) {
    const normalized = normalizeMetaError(callbackError, "Meta OAuth callback failed");
    setMetaConnectionError(normalized.message, businessId);
    return res.redirect(smartAdsRedirect("error", normalized.message));
   }
  });
});

router.get("/meta/status", requireAuth, (_req, res) => {
  const config = getMetaOAuthConfig();
  return res.json({
    success: true,
    configured: config.configured,
    graphApiVersion: config.graphApiVersion,
    ...getMetaPublicConnection(),
  });
});

router.post("/meta/disconnect", requireAuth, (req, res) => {
  const connection = disconnectMetaConnection(req.user.businessId);
  return res.json({
    success: true,
    message: "Meta disconnected",
    ...connection,
  });
});

export default router;
