/**
 * Business-scoped database maintenance API.
 * Database-wide metrics and table optimization are reserved for system admins.
 */

import { Router } from "express";
import { getDatabaseMaintenanceStatus, optimizeTargetTables, pruneAuditTrails } from "../services/dbMaintenanceService.js";

const router = Router();

function isSystemAdmin(req) {
  return ["system_admin", "superadmin"].includes(String(req.user?.role || "").toLowerCase());
}

router.get("/status", async (req, res) => {
  if (!isSystemAdmin(req)) {
    return res.status(403).json({ success: false, message: "System administrator access is required." });
  }
  try {
    return res.json(await getDatabaseMaintenanceStatus());
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post("/run", async (req, res) => {
  if (String(req.user?.role || "").toLowerCase() !== "owner") {
    return res.status(403).json({ success: false, message: "Business owner access is required." });
  }

  const requestedRetention = Number(req.body?.retentionDays ?? req.query.retentionDays ?? process.env.AUDIT_RETENTION_DAYS ?? 30);
  if (!Number.isInteger(requestedRetention) || requestedRetention < 1 || requestedRetention > 3650) {
    return res.status(400).json({ success: false, message: "retentionDays must be a whole number between 1 and 3650." });
  }

  try {
    // Never accept businessId from the request; maintenance is limited to the authenticated tenant.
    const report = await pruneAuditTrails({
      businessId: req.user.businessId,
      retentionDays: requestedRetention,
      compactDuplicates: req.body?.compactDuplicates !== false && req.query.compactDuplicates !== "false",
      dryRun: req.body?.dryRun === true || req.query.dryRun === "true",
    });
    return res.json({ success: true, businessId: req.user.businessId, ...report });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post("/optimize", async (req, res) => {
  if (!isSystemAdmin(req)) {
    return res.status(403).json({ success: false, message: "System administrator access is required." });
  }
  try {
    return res.json({ success: true, results: await optimizeTargetTables() });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

export default router;
