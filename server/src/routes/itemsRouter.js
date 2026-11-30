/**
 * Inventory Items API Router
 * 
 * Strict Relational Architecture (ZERO JSON Data Types):
 * - Items Master: Stored in inventory_items with pure SQL columns (DECIMAL, VARCHAR, INT, TEXT).
 * - Batches: Normalized in the item_batches child table (one row per batch) with foreign indexing.
 * - Lazy Loading: Paginated SQL queries (LIMIT/OFFSET) with indexed COUNT(*) for high scalability.
 */

import { Router } from "express";
import multer from "multer";
import { pool, businessIdFromRequest } from "../db/mysql.js";
import { storageService } from "../services/storage/storageService.js";
import { getFileMetadataById, deleteFileMetadata } from "../db/businessFilesRepository.js";

const router = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, done) => {
    const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif"];
    if (allowed.includes(file.mimetype)) {
      done(null, true);
    } else {
      done(new Error("Only JPG, PNG, WEBP, and GIF images are accepted."));
    }
  },
});

/**
 * Safely persists a Base64 data URL into filesystem storage and returns the imageId and imageUrl.
 */
async function persistBase64ItemImage(val, businessId, itemId) {
  if (!val || typeof val !== "string" || !val.startsWith("data:image/")) {
    return null;
  }
  try {
    const matches = val.match(/^data:([A-Za-z-+/]+);base64,(.+)$/);
    if (!matches || matches.length !== 3) return null;
    const mimeType = matches[1];
    const buffer = Buffer.from(matches[2], "base64");
    if (buffer.length > 10 * 1024 * 1024) return null;
    const ext = mimeType.split("/")[1] || "png";
    const filename = `item-${itemId || Date.now()}-${Date.now()}.${ext}`;

    const fileResult = await storageService.saveFileAndMetadata({
      businessId,
      category: "items",
      fileBuffer: buffer,
      originalFilename: filename,
      mimeType,
    });

    return {
      imageId: fileResult.id,
      imageUrl: `/api/items/images/${fileResult.id}`,
    };
  } catch (err) {
    console.error("Failed to persist Base64 item image:", err.message);
    return null;
  }
}

/**
 * POST /api/items/images
 * Uploads an item image directly to private filesystem storage with metadata in business_files.
 */
router.post(
  "/images",
  (req, res, next) => {
    upload.single("file")(req, res, (err) => {
      if (err) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({ success: false, message: "Image must be 10 MB or smaller." });
        }
        return res.status(400).json({ success: false, message: err.message || "File upload error." });
      }
      next();
    });
  },
  async (req, res) => {
    try {
      const businessId = businessIdFromRequest(req);
      if (!req.file) {
        return res.status(400).json({ success: false, message: "A JPG, PNG, WEBP, or GIF image is required." });
      }
      const originalFilename = (req.file.originalname || "").slice(0, 255);
      const mimeType = req.file.mimetype || "application/octet-stream";
      const sizeBytes = req.file.size;
      const fileBuffer = req.file.buffer;

      const fileResult = await storageService.saveFileAndMetadata({
        businessId,
        category: "items",
        fileBuffer,
        originalFilename,
        mimeType,
      });

      return res.status(201).json({
        success: true,
        data: {
          id: fileResult.id,
          imageId: fileResult.id,
          url: `/api/items/images/${fileResult.id}`,
          imageUrl: `/api/items/images/${fileResult.id}`,
          name: originalFilename,
          mimeType: fileResult.mimeType || mimeType,
          size: fileResult.sizeBytes || sizeBytes,
        },
      });
    } catch (error) {
      return res.status(error.status || 500).json({
        success: false,
        message: error.message || "Failed to upload item image.",
      });
    }
  }
);

/**
 * GET /api/items/images/:id
 * Streams item image binary from private filesystem storage.
 */
router.get("/images/:id", async (req, res) => {
  try {
    const businessId = businessIdFromRequest(req);
    const file = await getFileMetadataById(req.params.id, businessId);

    if (!file) {
      return res.status(404).json({ success: false, message: "Image not found." });
    }

    const exists = await storageService.fileExists(file.storage_key);
    if (!exists) {
      return res.status(404).json({ success: false, message: "Physical image file not found." });
    }

    res.type(file.mime_type || "application/octet-stream");
    if (file.size_bytes) {
      res.set("Content-Length", String(file.size_bytes));
    }
    res.set("Cache-Control", "private, max-age=86400");
    const stream = storageService.createReadStream(file.storage_key);
    return stream.pipe(res);
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Failed to load image." });
  }
});

/**
 * DELETE /api/items/images/:id
 * Deletes an item image if not referenced by other items.
 */
router.delete("/images/:id", async (req, res) => {
  try {
    const businessId = businessIdFromRequest(req);
    const fileId = req.params.id;

    const file = await getFileMetadataById(fileId, businessId);
    if (!file) {
      return res.status(404).json({ success: false, message: "Image not found." });
    }

    // Check if any item in inventory_items is currently using this image_id
    const [referencingItems] = await pool.query(
      `SELECT COUNT(*) AS count FROM inventory_items WHERE business_id = ? AND image_id = ?`,
      [businessId, fileId]
    );
    const refCount = referencingItems[0]?.count || 0;
    if (refCount > 0) {
      return res.status(409).json({
        success: false,
        message: `Cannot delete image because it is referenced by ${refCount} item(s).`,
      });
    }

    await storageService.deleteFile(file.storage_key, businessId).catch((err) => {
      console.warn(`[ItemsRouter] Failed to delete physical file ${file.storage_key}:`, err.message);
    });
    await deleteFileMetadata(fileId, businessId);

    return res.json({ success: true, message: "Image deleted successfully." });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Failed to delete image." });
  }
});

let extraItemColsPromise = null;
async function ensureExtraItemColumns() {
  if (!extraItemColsPromise) {
    extraItemColsPromise = (async () => {
      const cols = [
        ["location", "VARCHAR(255)"],
        ["sub_category", "VARCHAR(100)"],
        ["discount", "DECIMAL(12,2) DEFAULT 0.00"],
        ["discount_type", "VARCHAR(32) DEFAULT 'Percentage'"],
        ["sale_tax_mode", "VARCHAR(32) DEFAULT 'Without Tax'"],
        ["purchase_tax_mode", "VARCHAR(32) DEFAULT 'Without Tax'"],
        ["at_price", "DECIMAL(12,2) DEFAULT 0.00"],
        ["as_of_date", "DATE NULL"],
      ];
      for (const [col, def] of cols) {
        try {
          const [rows] = await pool.query(
            `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_items' AND COLUMN_NAME = ? LIMIT 1`,
            [col]
          );
          if (!rows.length) {
            await pool.query(`ALTER TABLE inventory_items ADD COLUMN ${col} ${def}`);
          }
        } catch {}
      }
    })();
  }
  return extraItemColsPromise;
}

function parseRateNumber(raw) {
  if (raw == null || raw === "") return 0;
  const match = String(raw).match(/(\d+(?:\.\d+)?)/);
  return match ? Number(match[1]) : 0;
}

function formatDateOnly(val) {
  if (!val) return "";
  if (val instanceof Date) {
    return `${val.getFullYear()}-${String(val.getMonth() + 1).padStart(2, "0")}-${String(val.getDate()).padStart(2, "0")}`;
  }
  return String(val).slice(0, 10);
}

/**
 * GET /api/items
 * Retrieves paginated list of inventory items with normalized batches.
 */
router.get("/", async (req, res) => {
  try {
    await ensureExtraItemColumns();
    const businessId = businessIdFromRequest(req);
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limitParam = req.query.limit;
    const isAll = limitParam === "all" || req.query.all === "true" || limitParam === "0";
    const limit = isAll
      ? 5000
      : Math.min(1000, Math.max(1, parseInt(limitParam, 10) || 50));
    const offset = isAll ? 0 : (page - 1) * limit;
    const search = (req.query.search || "").trim();
    const category = (req.query.category || "").trim();
    const itemType = (req.query.type || req.query.item_type || "").trim();
    const lowStockOnly = req.query.lowStockOnly === "true";

    const conditions = ["business_id = ?"];
    const params = [businessId];

    if (search) {
      conditions.push("(name LIKE ? OR item_code LIKE ? OR barcode LIKE ? OR hsn_code LIKE ?)");
      const term = `%${search}%`;
      params.push(term, term, term, term);
    }

    if (category && category !== "All") {
      conditions.push("category = ?");
      params.push(category);
    }

    if (itemType && itemType !== "all") {
      conditions.push("item_type = ?");
      params.push(itemType);
    }

    if (req.query.isActive !== undefined || req.query.is_active !== undefined) {
      const activeVal = req.query.isActive !== undefined ? req.query.isActive : req.query.is_active;
      conditions.push("is_active = ?");
      params.push(activeVal === "true" || activeVal === "1" ? 1 : 0);
    }

    if (lowStockOnly) {
      conditions.push("current_stock <= min_stock AND min_stock > 0");
    }

    const whereClause = conditions.join(" AND ");

    // Query 1: Total items count for pagination
    const [countRows] = await pool.query(
      `SELECT COUNT(*) AS total FROM inventory_items WHERE ${whereClause}`,
      params
    );
    const total = countRows[0]?.total || 0;

    // Query 2: Fetch items
    let querySql = `SELECT id, business_id, name, item_code, barcode, category, sub_category, hsn_code, unit,
              item_type, sale_price, purchase_price, tax_rate, cess_rate,
              discount, discount_type, sale_tax_mode, purchase_tax_mode,
              opening_stock, current_stock, min_stock, at_price, as_of_date, location,
              is_batch_tracked, is_serial_tracked, description, is_active, image_url, image_id,
              created_at, updated_at
       FROM inventory_items
       WHERE ${whereClause}
       ORDER BY created_at DESC, name ASC`;
    let queryParams = [...params];

    if (!isAll) {
      querySql += " LIMIT ? OFFSET ?";
      queryParams.push(limit, offset);
    }

    const [rows] = await pool.query(querySql, queryParams);

    // Query 3: Fetch batches for these items from normalized item_batches table
    const itemIds = rows.map((r) => r.id);
    let batchesMap = new Map();
    if (itemIds.length > 0) {
      for (let i = 0; i < itemIds.length; i += 500) {
        const chunk = itemIds.slice(i, i + 500);
        const placeholders = chunk.map(() => "?").join(",");
        const [batchRows] = await pool.query(
          `SELECT id, item_id, batch_no, mfg_date, exp_date, opening_qty,
                  current_qty, sale_price, purchase_price, mrp
           FROM item_batches
           WHERE business_id = ? AND item_id IN (${placeholders})
           ORDER BY exp_date ASC, batch_no ASC`,
          [businessId, ...chunk]
        );

        for (const b of batchRows) {
          if (!batchesMap.has(b.item_id)) {
            batchesMap.set(b.item_id, []);
          }
          batchesMap.get(b.item_id).push({
            id: b.id,
            batchNo: b.batch_no,
            mfgDate: b.mfg_date,
            expDate: b.exp_date,
            openingQty: parseFloat(b.opening_qty) || 0,
            currentQty: parseFloat(b.current_qty) || 0,
            salePrice: parseFloat(b.sale_price) || 0,
            purchasePrice: parseFloat(b.purchase_price) || 0,
            mrp: parseFloat(b.mrp) || 0,
          });
        }
      }
    }

    const items = rows.map((row) => ({
      id: row.id,
      name: row.name,
      itemName: row.name,
      type: row.item_type || "product",
      itemType: row.item_type || "product",
      itemCode: row.item_code || "",
      barcode: row.barcode || row.item_code || "",
      category: row.category || "General",
      subCategory: row.sub_category || "",
      hsnCode: row.hsn_code || "",
      hsn: row.hsn_code || "",
      hsn_code: row.hsn_code || "",
      unit: row.unit || "PCS",
      isActive: row.is_active !== 0,
      salePrice: parseFloat(row.sale_price) || 0,
      price: parseFloat(row.sale_price) || 0,
      purchasePrice: parseFloat(row.purchase_price) || 0,
      taxRate: parseFloat(row.tax_rate) || 0,
      cessRate: parseFloat(row.cess_rate) || 0,
      discount: row.discount != null && Number(row.discount) !== 0 ? String(parseFloat(row.discount)) : "",
      discountType: row.discount_type || "Percentage",
      saleTaxMode: row.sale_tax_mode || "Without Tax",
      purchaseTaxMode: row.purchase_tax_mode || "Without Tax",
      openingStock: parseFloat(row.opening_stock) || 0,
      openingQuantity: parseFloat(row.opening_stock) || 0,
      opening_stock: parseFloat(row.opening_stock) || 0,
      currentStock: parseFloat(row.current_stock) || 0,
      stock: parseFloat(row.current_stock) || 0,
      minStock: parseFloat(row.min_stock) || 0,
      minimumStock: parseFloat(row.min_stock) || 0,
      min_stock: parseFloat(row.min_stock) || 0,
      atPrice: row.at_price != null && Number(row.at_price) !== 0 ? String(parseFloat(row.at_price)) : "",
      asOfDate: formatDateOnly(row.as_of_date),
      location: row.location || "",
      isBatchTracked: Boolean(row.is_batch_tracked),
      isSerialTracked: Boolean(row.is_serial_tracked),
      description: row.description || "",
      imageUrl: row.image_url || "",
      image: row.image_url || "",
      imageId: row.image_id || null,
      batches: batchesMap.get(row.id) || [],
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));

    return res.json({
      success: true,
      data: items,
      pagination: {
        page: isAll ? 1 : page,
        limit: isAll ? total : limit,
        total,
        totalPages: isAll ? 1 : (Math.ceil(total / limit) || 1),
        hasMore: isAll ? false : (offset + rows.length < total),
      },
    });
  } catch (err) {
    console.error("[Items GET Error]", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to fetch items." });
  }
});

/**
 * GET /api/items/:id
 * Fetches single item by ID with its normalized batch rows
 */
router.get("/:id", async (req, res) => {
  try {
    const businessId = businessIdFromRequest(req);
    const itemId = req.params.id;

    const [rows] = await pool.query(
      `SELECT * FROM inventory_items WHERE business_id = ? AND id = ? LIMIT 1`,
      [businessId, itemId]
    );

    if (!rows.length) {
      return res.status(404).json({ success: false, message: "Item not found." });
    }

    const row = rows[0];

    // Fetch batches from normalized child table
    const [batchRows] = await pool.query(
      `SELECT id, item_id, batch_no, mfg_date, exp_date, opening_qty,
              current_qty, sale_price, purchase_price, mrp
       FROM item_batches
       WHERE business_id = ? AND item_id = ?
       ORDER BY exp_date ASC`,
      [businessId, itemId]
    );

    const batches = batchRows.map((b) => ({
      id: b.id,
      batchNo: b.batch_no,
      mfgDate: b.mfg_date,
      expDate: b.exp_date,
      openingQty: parseFloat(b.opening_qty) || 0,
      currentQty: parseFloat(b.current_qty) || 0,
      salePrice: parseFloat(b.sale_price) || 0,
      purchasePrice: parseFloat(b.purchase_price) || 0,
      mrp: parseFloat(b.mrp) || 0,
    }));

    return res.json({
      success: true,
      data: {
        id: row.id,
        name: row.name,
        itemName: row.name,
        itemCode: row.item_code || "",
        barcode: row.barcode || row.item_code || "",
        category: row.category || "General",
        subCategory: row.sub_category || "",
        hsnCode: row.hsn_code || "",
        hsn: row.hsn_code || "",
        hsn_code: row.hsn_code || "",
        unit: row.unit || "PCS",
        itemType: row.item_type || "product",
        salePrice: parseFloat(row.sale_price) || 0,
        price: parseFloat(row.sale_price) || 0,
        purchasePrice: parseFloat(row.purchase_price) || 0,
        taxRate: parseFloat(row.tax_rate) || 0,
        cessRate: parseFloat(row.cess_rate) || 0,
        discount: row.discount != null && Number(row.discount) !== 0 ? String(parseFloat(row.discount)) : "",
        discountType: row.discount_type || "Percentage",
        saleTaxMode: row.sale_tax_mode || "Without Tax",
        purchaseTaxMode: row.purchase_tax_mode || "Without Tax",
        openingStock: parseFloat(row.opening_stock) || 0,
        openingQuantity: parseFloat(row.opening_stock) || 0,
        opening_stock: parseFloat(row.opening_stock) || 0,
        currentStock: parseFloat(row.current_stock) || 0,
        stock: parseFloat(row.current_stock) || 0,
        minStock: parseFloat(row.min_stock) || 0,
        minimumStock: parseFloat(row.min_stock) || 0,
        min_stock: parseFloat(row.min_stock) || 0,
        atPrice: row.at_price != null && Number(row.at_price) !== 0 ? String(parseFloat(row.at_price)) : "",
        asOfDate: formatDateOnly(row.as_of_date),
        location: row.location || "",
        isBatchTracked: Boolean(row.is_batch_tracked),
        isSerialTracked: Boolean(row.is_serial_tracked),
        isActive: row.is_active !== 0,
        description: row.description || "",
        imageUrl: row.image_url || "",
        image: row.image_url || "",
        imageId: row.image_id || null,
        batches,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

const bulkUpdateFields = {
  itemName: { column: "name", kind: "text", maxLength: 255 },
  hsn: { column: "hsn_code", kind: "nullableText", maxLength: 20 },
  category: { column: "category", kind: "category", maxLength: 100 },
  subCategory: { column: "sub_category", kind: "nullableText", maxLength: 100 },
  itemCode: { column: "item_code", kind: "nullableText", maxLength: 100 },
  barcode: { column: "barcode", kind: "nullableText", maxLength: 100 },
  itemType: { column: "item_type", kind: "itemType" },
  unit: { column: "unit", kind: "requiredText", maxLength: 50 },
  salePrice: { column: "sale_price", kind: "decimal" },
  saleTaxMode: { column: "sale_tax_mode", kind: "taxMode" },
  purchasePrice: { column: "purchase_price", kind: "decimal" },
  purchaseTaxMode: { column: "purchase_tax_mode", kind: "taxMode" },
  discount: { column: "discount", kind: "decimal" },
  discountType: { column: "discount_type", kind: "discountType" },
  taxRate: { column: "tax_rate", kind: "taxRate" },
  openingQuantity: { column: "opening_stock", kind: "openingQuantity" },
  atPrice: { column: "at_price", kind: "decimal" },
  asOfDate: { column: "as_of_date", kind: "date" },
  location: { column: "location", kind: "nullableText", maxLength: 255 },
  minimumStock: { column: "min_stock", kind: "decimal" },
  description: { column: "description", kind: "description" },
  isActive: { column: "is_active", kind: "active" },
};

function normalizeBulkUpdateValue(field, value) {
  const spec = bulkUpdateFields[field];
  if (!spec) throw Object.assign(new Error("Choose a supported item field."), { status: 400 });
  if (value === null || value === undefined || (typeof value !== "string" && typeof value !== "number")) {
    throw Object.assign(new Error("A valid new value is required."), { status: 400 });
  }

  const raw = String(value).trim();
  if (spec.kind === "text" || spec.kind === "requiredText") {
    if (!raw) throw Object.assign(new Error("This field cannot be blank."), { status: 400 });
    if (raw.length > spec.maxLength) throw Object.assign(new Error(`Value must be ${spec.maxLength} characters or fewer.`), { status: 400 });
    return raw;
  }
  if (spec.kind === "nullableText") {
    if (raw.length > spec.maxLength) throw Object.assign(new Error(`Value must be ${spec.maxLength} characters or fewer.`), { status: 400 });
    return raw || null;
  }
  if (spec.kind === "category") {
    if (raw.length > spec.maxLength) throw Object.assign(new Error(`Value must be ${spec.maxLength} characters or fewer.`), { status: 400 });
    return raw || "General";
  }
  if (spec.kind === "taxMode") {
    if (raw !== "With Tax" && raw !== "Without Tax") {
      throw Object.assign(new Error("Tax mode must be With Tax or Without Tax."), { status: 400 });
    }
    return raw;
  }
  if (spec.kind === "discountType") {
    if (raw !== "Percentage" && raw !== "Flat Amount") {
      throw Object.assign(new Error("Discount type must be Percentage or Flat Amount."), { status: 400 });
    }
    return raw;
  }
  if (spec.kind === "itemType") {
    if (raw !== "product" && raw !== "service") {
      throw Object.assign(new Error("Item Type must be Product or Service."), { status: 400 });
    }
    return raw;
  }
  if (spec.kind === "active") {
    if (raw !== "Active" && raw !== "Inactive") {
      throw Object.assign(new Error("Active Status must be Active or Inactive."), { status: 400 });
    }
    return raw === "Active" ? 1 : 0;
  }
  if (spec.kind === "description") {
    if (Buffer.byteLength(raw, "utf8") > 65535) {
      throw Object.assign(new Error("Description is too long for the database field."), { status: 400 });
    }
    return raw || null;
  }
  if (spec.kind === "date") {
    if (!raw) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(`${raw}T00:00:00Z`)) || new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) !== raw) {
      throw Object.assign(new Error("Date must be a valid YYYY-MM-DD date."), { status: 400 });
    }
    return raw;
  }
  if (spec.kind === "taxRate") {
    const acceptedRates = new Map([
      ["None", 0], ["Exempt", 0], ["GST 0%", 0], ["IGST 0%", 0],
      ["GST 5%", 5], ["IGST 5%", 5], ["GST 12%", 12], ["IGST 12%", 12],
      ["GST 18%", 18], ["IGST 18%", 18], ["GST 28%", 28], ["IGST 28%", 28],
      ["GST 40%", 40], ["IGST 40%", 40],
    ]);
    if (!acceptedRates.has(raw)) throw Object.assign(new Error("Choose a supported tax rate."), { status: 400 });
    return acceptedRates.get(raw);
  }

  if (spec.kind === "decimal" || spec.kind === "openingQuantity") {
    if (!raw) return 0;
    if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) {
      throw Object.assign(new Error("Enter a non-negative number with at most two decimal places."), { status: 400 });
    }
    const number = Number(raw);
    if (!Number.isFinite(number) || number > 9999999999.99) {
      throw Object.assign(new Error("Number is outside the supported range."), { status: 400 });
    }
    return number;
  }
  throw Object.assign(new Error("This field is not supported for bulk updates."), { status: 400 });
}

/**
 * POST /api/items/bulk-update
 * Atomically updates a supported field on existing items owned by the authenticated business.
 */
router.post("/bulk-update", async (req, res) => {
  if (!req.user?.businessId) {
    return res.status(401).json({ success: false, message: "Authentication is required for bulk item updates." });
  }

  let conn;
  try {
    const businessId = businessIdFromRequest(req);
    const { itemIds, field, value } = req.body || {};
    if (!Array.isArray(itemIds) || itemIds.length < 1 || itemIds.length > 5000) {
      throw Object.assign(new Error("Select between 1 and 5000 existing items."), { status: 400 });
    }
    if (itemIds.some((id) => typeof id !== "string" || !id.trim() || id.length > 64)) {
      throw Object.assign(new Error("Every item ID must be a non-empty ID of 64 characters or fewer."), { status: 400 });
    }
    const normalizedIds = itemIds.map((id) => id.trim());
    if (new Set(normalizedIds.map((id) => id.toLowerCase())).size !== normalizedIds.length) {
      throw Object.assign(new Error("Duplicate item IDs are not allowed."), { status: 400 });
    }
    const fieldSpec = bulkUpdateFields[field];
    const normalizedValue = normalizeBulkUpdateValue(field, value);
    if (field === "itemName" && normalizedIds.length > 1) {
      throw Object.assign(new Error("Item Name can only be bulk changed for one item at a time."), { status: 400 });
    }
    if ((field === "itemCode" || field === "barcode") && normalizedValue && normalizedIds.length > 1) {
      const label = field === "itemCode" ? "Item Code" : "Barcode";
      throw Object.assign(new Error(`The same ${label} cannot be assigned to multiple items.`), { status: 400 });
    }

    await ensureExtraItemColumns();
    conn = await pool.getConnection();
    await conn.beginTransaction();

    const placeholders = normalizedIds.map(() => "?").join(",");
    const [items] = await conn.query(
      `SELECT id, is_batch_tracked, is_serial_tracked, opening_stock, current_stock
       FROM inventory_items
       WHERE business_id = ? AND id IN (${placeholders})
       FOR UPDATE`,
      [businessId, ...normalizedIds]
    );
    if (items.length !== normalizedIds.length) {
      throw Object.assign(new Error("One or more selected items were not found for this business. No items were changed."), { status: 404 });
    }

    if ((field === "itemName" || field === "itemCode" || field === "barcode") && normalizedValue) {
      const uniqueColumn = field === "itemName" ? "name" : field === "itemCode" ? "item_code" : "barcode";
      const [conflicts] = await conn.query(
        `SELECT id FROM inventory_items
         WHERE business_id = ? AND LOWER(TRIM(${uniqueColumn})) = LOWER(?)
           AND id NOT IN (${placeholders})
         LIMIT 1 FOR UPDATE`,
        [businessId, normalizedValue, ...normalizedIds]
      );
      if (conflicts.length) {
        const label = field === "itemName" ? "Item Name" : field === "itemCode" ? "Item Code" : "Barcode";
        throw Object.assign(new Error(`An item with this ${label} already exists for this business.`), { status: 409 });
      }
    }

    if (field === "openingQuantity") {
      const [batchRows] = await conn.query(
        `SELECT item_id FROM item_batches
         WHERE business_id = ? AND item_id IN (${placeholders})
         FOR UPDATE`,
        [businessId, ...normalizedIds]
      );
      const hasTrackedStock = items.some((item) => Boolean(item.is_batch_tracked) || Boolean(item.is_serial_tracked)) || batchRows.length > 0;
      if (hasTrackedStock) {
        throw Object.assign(new Error("Opening quantity cannot be bulk changed for batch or serial tracked items. Update their stock details individually."), { status: 400 });
      }
    }

    const setClause = field === "openingQuantity"
      ? "current_stock = current_stock + (? - opening_stock), opening_stock = ?, updated_at = CURRENT_TIMESTAMP"
      : `${fieldSpec.column} = ?, updated_at = CURRENT_TIMESTAMP`;
    const updateValues = field === "openingQuantity"
      ? [normalizedValue, normalizedValue]
      : [normalizedValue];
    await conn.query(
      `UPDATE inventory_items SET ${setClause}
       WHERE business_id = ? AND id IN (${placeholders})`,
      [...updateValues, businessId, ...normalizedIds]
    );

    await conn.commit();
    return res.json({
      success: true,
      data: { updatedCount: normalizedIds.length, itemIds: normalizedIds },
      message: `${normalizedIds.length} item update(s) committed successfully.`,
    });
  } catch (error) {
    if (conn) {
      try { await conn.rollback(); } catch { /* Preserve the operation error. */ }
    }
    return res.status(error.status || 500).json({
      success: false,
      message: error.message || "Bulk item update failed. No items were changed.",
    });
  } finally {
    conn?.release();
  }
});

/**
 * POST /api/items
 * Atomically saves an item and its batch rows in pure SQL columns
 */
const saveItemHandler = async (req, res) => {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();

    const businessId = businessIdFromRequest(req);
    const body = req.body || {};

    const id = req.params?.id || body.id || `item_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const name = (body.name || body.itemName || "").trim();
    if (!name) {
      await conn.rollback();
      return res.status(400).json({ success: false, message: "Item name is required." });
    }

    const itemCode = (body.itemCode || body.item_code || body.code || "").trim() || null;
    const barcode = (body.barcode || body.barCode || body.itemBarcode || itemCode || "").trim() || null;
    const category = body.category || "General";
    const subCategory = (body.subCategory || body.sub_category || "").trim() || null;
    const hsnCode = (body.hsnCode || body.hsn_code || body.hsn || body.sac || "").toString().trim() || null;
    const unit = body.unit || "PCS";
    const itemType = body.itemType || body.type || "product";
    const salePrice = parseFloat(body.salePrice ?? body.sale_price ?? body.price ?? 0) || 0;
    const purchasePrice = parseFloat(body.purchasePrice ?? body.purchase_price ?? 0) || 0;
    const taxRate = parseRateNumber(body.taxRate ?? body.tax_rate ?? body.gst ?? 0);
    const cessRate = parseRateNumber(body.cessRate ?? body.cess_rate ?? 0);
    const discount = parseFloat(body.discount ?? body.discountValue ?? 0) || 0;
    const discountType = body.discountType || "Percentage";
    const saleTaxMode = body.saleTaxMode || "Without Tax";
    const purchaseTaxMode = body.purchaseTaxMode || "Without Tax";
    const atPrice = parseFloat(body.atPrice ?? body.at_price ?? 0) || 0;
    const rawAsOfDate = (body.asOfDate || body.as_of_date || "").toString().trim().slice(0, 10);
    const asOfDate = /^\d{4}-\d{2}-\d{2}$/.test(rawAsOfDate) ? rawAsOfDate : null;
    const location = (body.location || "").toString().trim() || null;
    const rawOpeningStock = body.openingStock ?? body.opening_stock ?? body.openingQuantity ?? body.opening_quantity ?? body.initialOpeningQuantity ?? null;
    const hasCurrentStock = body.currentStock !== undefined || body.current_stock !== undefined || body.stock !== undefined;
    const rawMinStock = body.minStock ?? body.min_stock ?? body.minimumStock ?? body.minimum_stock ?? body.minQuantity ?? body.min_quantity ?? null;
    const minStock = rawMinStock !== null ? (parseFloat(rawMinStock) || 0) : 0;
    const isBatchTracked = body.isBatchTracked || body.is_batch_tracked ? 1 : 0;
    const isSerialTracked = body.isSerialTracked || body.is_serial_tracked ? 1 : 0;
    const description = body.description || null;
    const isActive = body.isActive !== undefined ? (body.isActive ? 1 : 0) : (body.is_active !== undefined ? (body.is_active ? 1 : 0) : 1);

    // Image handling & Base64 auto-persistence
    let imageId = body.imageId || body.image_id || null;
    let imageUrl = body.imageUrl || body.image_url || body.image || null;

    if (typeof imageUrl === "string" && imageUrl.startsWith("data:image/")) {
      const persisted = await persistBase64ItemImage(imageUrl, businessId, id);
      if (persisted) {
        imageId = persisted.imageId;
        imageUrl = persisted.imageUrl;
      }
    } else if (typeof body.image === "string" && body.image.startsWith("data:image/")) {
      const persisted = await persistBase64ItemImage(body.image, businessId, id);
      if (persisted) {
        imageId = persisted.imageId;
        imageUrl = persisted.imageUrl;
      }
    }

    if (imageId && (!imageUrl || imageUrl.startsWith("data:image/"))) {
      imageUrl = `/api/items/images/${imageId}`;
    }

    // Check for previous image cleanup and existing stock values if this is an update
    const [existingItemRows] = await conn.query(
      `SELECT image_id, image_url, opening_stock, current_stock FROM inventory_items WHERE business_id = ? AND id = ?`,
      [businessId, id]
    );
    const existingItem = existingItemRows[0] || null;
    const existingImageId = existingItem?.image_id || null;

    const openingStock = rawOpeningStock !== null
      ? (parseFloat(rawOpeningStock) || 0)
      : (existingItem ? (parseFloat(existingItem.opening_stock) || 0) : 0);

    let currentStock;
    if (hasCurrentStock) {
      currentStock = parseFloat(body.currentStock ?? body.current_stock ?? body.stock) || 0;
    } else if (existingItem) {
      const prevOpening = parseFloat(existingItem.opening_stock) || 0;
      const prevCurrent = parseFloat(existingItem.current_stock) || 0;
      currentStock = rawOpeningStock !== null ? prevCurrent + (openingStock - prevOpening) : prevCurrent;
    } else {
      currentStock = openingStock;
    }

    let oldImageToCleanup = null;
    if (existingImageId && existingImageId !== imageId) {
      const [otherShares] = await conn.query(
        `SELECT COUNT(*) AS count FROM inventory_items WHERE business_id = ? AND image_id = ? AND id != ?`,
        [businessId, existingImageId, id]
      );
      if ((otherShares[0]?.count || 0) === 0) {
        oldImageToCleanup = existingImageId;
      }
    }

    await ensureExtraItemColumns();
    // 1. Upsert Item Header (Pure columns)
    await conn.query(
      `INSERT INTO inventory_items (
        id, business_id, name, item_code, barcode, category, sub_category, hsn_code, unit,
        item_type, sale_price, purchase_price, tax_rate, cess_rate,
        discount, discount_type, sale_tax_mode, purchase_tax_mode,
        opening_stock, current_stock, min_stock, at_price, as_of_date, location,
        is_batch_tracked, is_serial_tracked, description, is_active, image_url, image_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        name = VALUES(name),
        item_code = VALUES(item_code),
        barcode = VALUES(barcode),
        category = VALUES(category),
        sub_category = VALUES(sub_category),
        hsn_code = VALUES(hsn_code),
        unit = VALUES(unit),
        item_type = VALUES(item_type),
        sale_price = VALUES(sale_price),
        purchase_price = VALUES(purchase_price),
        tax_rate = VALUES(tax_rate),
        cess_rate = VALUES(cess_rate),
        discount = VALUES(discount),
        discount_type = VALUES(discount_type),
        sale_tax_mode = VALUES(sale_tax_mode),
        purchase_tax_mode = VALUES(purchase_tax_mode),
        opening_stock = VALUES(opening_stock),
        current_stock = VALUES(current_stock),
        min_stock = VALUES(min_stock),
        at_price = VALUES(at_price),
        as_of_date = VALUES(as_of_date),
        location = VALUES(location),
        is_batch_tracked = VALUES(is_batch_tracked),
        is_serial_tracked = VALUES(is_serial_tracked),
        description = VALUES(description),
        is_active = VALUES(is_active),
        image_url = VALUES(image_url),
        image_id = VALUES(image_id),
        updated_at = CURRENT_TIMESTAMP`,
      [
        id, businessId, name, itemCode, barcode, category, subCategory, hsnCode, unit,
        itemType, salePrice, purchasePrice, taxRate, cessRate,
        discount, discountType, saleTaxMode, purchaseTaxMode,
        openingStock, currentStock, minStock, atPrice, asOfDate, location,
        isBatchTracked, isSerialTracked, description, isActive, imageUrl, imageId
      ]
    );

    // 2. Normalize and insert batches into item_batches (pure rows & columns)
    if (Array.isArray(body.batches) && body.batches.length > 0) {
      // Clear existing batches for this item
      await conn.query(`DELETE FROM item_batches WHERE business_id = ? AND item_id = ?`, [businessId, id]);

      for (const batch of body.batches) {
        const batchNo = String(batch.batchNo || batch.batch_no || "").trim();
        if (!batchNo) continue;

        const batchId = batch.id || `batch_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
        const mfgDate = batch.mfgDate || batch.mfg_date || null;
        const expDate = batch.expDate || batch.exp_date || null;
        const openingQty = parseFloat(batch.openingQty ?? batch.opening_qty ?? batch.quantity ?? 0) || 0;
        const currentQty = parseFloat(batch.currentQty ?? batch.current_qty ?? openingQty) || 0;
        const bSalePrice = parseFloat(batch.salePrice ?? batch.sale_price ?? salePrice) || 0;
        const bPurchasePrice = parseFloat(batch.purchasePrice ?? batch.purchase_price ?? purchasePrice) || 0;
        const mrp = parseFloat(batch.mrp ?? 0) || 0;

        await conn.query(
          `INSERT INTO item_batches (
            id, item_id, business_id, batch_no, mfg_date, exp_date,
            opening_qty, current_qty, sale_price, purchase_price, mrp
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            batchId, id, businessId, batchNo, mfgDate, expDate,
            openingQty, currentQty, bSalePrice, bPurchasePrice, mrp
          ]
        );
      }
    }

    await conn.commit();

    if (oldImageToCleanup) {
      try {
        const oldFile = await getFileMetadataById(oldImageToCleanup, businessId);
        if (oldFile) {
          await storageService.deleteFile(oldFile.storage_key, businessId).catch(() => {});
          await deleteFileMetadata(oldImageToCleanup, businessId).catch(() => {});
        }
      } catch (cleanupErr) {
        console.warn(`[ItemsRouter] Failed to cleanup replaced item image ${oldImageToCleanup}:`, cleanupErr.message);
      }
    }

    return res.json({
      success: true,
      message: "Item saved successfully in pure relational rows and columns.",
      data: {
        id,
        name,
        itemName: name,
        itemCode,
        category,
        subCategory: subCategory || "",
        hsnCode,
        hsn: hsnCode,
        hsn_code: hsnCode,
        unit,
        type: itemType,
        itemType,
        isActive: Boolean(isActive),
        salePrice,
        purchasePrice,
        taxRate,
        cessRate,
        discount: discount ? String(discount) : "",
        discountType,
        saleTaxMode,
        purchaseTaxMode,
        openingStock,
        openingQuantity: openingStock,
        opening_stock: openingStock,
        currentStock,
        stock: currentStock,
        current_stock: currentStock,
        minStock,
        minimumStock: minStock,
        min_stock: minStock,
        atPrice: atPrice ? String(atPrice) : "",
        asOfDate: asOfDate || "",
        location: location || "",
        isBatchTracked: Boolean(isBatchTracked),
        description: description || "",
        imageUrl: imageUrl || "",
        image: imageUrl || "",
        imageId: imageId || null,
      },
    });
  } catch (err) {
    await conn.rollback();
    console.error("[Items POST Error]", err);
    return res.status(500).json({ success: false, message: err.message });
  } finally {
    conn.release();
  }
};

router.post("/", saveItemHandler);
router.put("/:id", saveItemHandler);

async function getReferencedItemIds(conn, businessId) {
  const referenced = new Set();
  const tables = [
    "transaction_items",
    "inventory_adjustments",
    "purchase_job_work_items",
    "online_store_order_items",
  ];
  for (const table of tables) {
    try {
      const [rows] = await conn.query(
        `SELECT DISTINCT item_id FROM ${table} WHERE business_id = ? AND item_id IS NOT NULL AND item_id != ''`,
        [businessId]
      );
      for (const r of rows) {
        if (r.item_id) referenced.add(String(r.item_id));
      }
    } catch {}
  }
  return referenced;
}

/**
 * GET /api/items/unused/preview
 * Counts items that have zero references in transactions/adjustments/orders.
 */
router.get("/unused/preview", async (req, res) => {
  try {
    const businessId = businessIdFromRequest(req);
    const [allItems] = await pool.query(
      `SELECT id FROM inventory_items WHERE business_id = ?`,
      [businessId]
    );
    const referenced = await getReferencedItemIds(pool, businessId);
    const unusedIds = allItems.map((r) => String(r.id)).filter((id) => !referenced.has(id));
    return res.json({
      success: true,
      data: {
        totalItems: allItems.length,
        unusedCount: unusedIds.length,
        protectedCount: allItems.length - unusedIds.length,
        unusedIds,
      },
    });
  } catch (err) {
    console.error("[Items Unused Preview Error]", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to preview unused items." });
  }
});

/**
 * DELETE /api/items/unused
 * Deletes only items that have zero references in historical records.
 */
router.delete("/unused", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const businessId = businessIdFromRequest(req);
    const [allItems] = await conn.query(
      `SELECT id, image_id FROM inventory_items WHERE business_id = ?`,
      [businessId]
    );
    const referenced = await getReferencedItemIds(conn, businessId);
    const toDelete = allItems.filter((r) => !referenced.has(String(r.id)));
    const deletedIds = toDelete.map((r) => r.id);
    const protectedCount = allItems.length - deletedIds.length;

    if (deletedIds.length === 0) {
      return res.json({
        success: true,
        data: { deletedCount: 0, protectedCount, deletedIds: [] },
        message: "No unused items to delete. All items are referenced in historical records.",
      });
    }

    await conn.beginTransaction();
    for (let i = 0; i < deletedIds.length; i += 500) {
      const chunk = deletedIds.slice(i, i + 500);
      const placeholders = chunk.map(() => "?").join(",");
      await conn.query(
        `DELETE FROM item_batches WHERE business_id = ? AND item_id IN (${placeholders})`,
        [businessId, ...chunk]
      );
      await conn.query(
        `DELETE FROM inventory_items WHERE business_id = ? AND id IN (${placeholders})`,
        [businessId, ...chunk]
      );
    }
    await conn.commit();

    const imageIdsToCheck = [...new Set(toDelete.map((r) => r.image_id).filter(Boolean))];
    for (const imageId of imageIdsToCheck) {
      try {
        const [shares] = await pool.query(
          `SELECT COUNT(*) AS count FROM inventory_items WHERE business_id = ? AND image_id = ?`,
          [businessId, imageId]
        );
        if ((shares[0]?.count || 0) === 0) {
          const fileMeta = await getFileMetadataById(imageId, businessId);
          if (fileMeta) {
            await storageService.deleteFile(fileMeta.storage_key, businessId).catch(() => {});
            await deleteFileMetadata(imageId, businessId).catch(() => {});
          }
        }
      } catch {}
    }

    return res.json({
      success: true,
      data: {
        deletedCount: deletedIds.length,
        protectedCount,
        deletedIds,
      },
      message: `Deleted ${deletedIds.length} unused item(s). ${protectedCount} item(s) with historical records were preserved.`,
    });
  } catch (err) {
    await conn.rollback();
    console.error("[Items Unused Delete Error]", err);
    return res.status(500).json({ success: false, message: err.message || "Failed to delete unused items." });
  } finally {
    conn.release();
  }
});

/**
 * DELETE /api/items/:id
 * Removes an inventory item and all its related batch rows if unreferenced.
 * If historical transactions or adjustments reference the item, deletion is blocked
 * with a 409 Conflict status and an option to deactivate the item instead.
 */
router.delete("/:id", async (req, res) => {
  const conn = await pool.getConnection();
  try {
    const businessId = businessIdFromRequest(req);
    const itemId = req.params.id;

    // 1. Verify item exists and belongs to this business
    const [existing] = await conn.query(
      `SELECT id, name, is_active, image_id FROM inventory_items WHERE business_id = ? AND id = ?`,
      [businessId, itemId]
    );
    if (!existing || existing.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Item not found in the current business context."
      });
    }

    const itemName = existing[0].name;
    const itemImageId = existing[0].image_id;

    // 2. Check for historical transaction and inventory references
    const [txRows] = await conn.query(
      `SELECT COUNT(*) AS count FROM transaction_items WHERE business_id = ? AND item_id = ?`,
      [businessId, itemId]
    );
    const txCount = txRows[0]?.count || 0;

    const [adjRows] = await conn.query(
      `SELECT COUNT(*) AS count FROM inventory_adjustments WHERE business_id = ? AND item_id = ?`,
      [businessId, itemId]
    );
    const adjCount = adjRows[0]?.count || 0;

    let jobWorkCount = 0;
    try {
      const [jwRows] = await conn.query(
        `SELECT COUNT(*) AS count FROM purchase_job_work_items WHERE business_id = ? AND item_id = ?`,
        [businessId, itemId]
      );
      jobWorkCount = jwRows[0]?.count || 0;
    } catch {}

    let storeOrderCount = 0;
    try {
      const [soRows] = await conn.query(
        `SELECT COUNT(*) AS count FROM online_store_order_items WHERE business_id = ? AND item_id = ?`,
        [businessId, itemId]
      );
      storeOrderCount = soRows[0]?.count || 0;
    } catch {}

    const totalReferences = txCount + adjCount + jobWorkCount + storeOrderCount;

    if (totalReferences > 0) {
      // Check if client requested deactivation instead of physical deletion
      if (req.query.deactivate === "true") {
        await conn.query(
          `UPDATE inventory_items SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE business_id = ? AND id = ?`,
          [businessId, itemId]
        );
        return res.json({
          success: true,
          action: "deactivated",
          message: `Item "${itemName}" is referenced in historical records and has been deactivated instead of deleted.`
        });
      }

      return res.status(409).json({
        success: false,
        code: "ITEM_REFERENCED",
        canDeactivate: true,
        references: {
          transactions: txCount,
          adjustments: adjCount,
          jobWorks: jobWorkCount,
          storeOrders: storeOrderCount,
          total: totalReferences
        },
        message: `Cannot delete "${itemName}" because it is referenced in ${totalReferences} historical business record(s). Historical invoices and adjustments must be preserved. You can mark this item inactive instead.`
      });
    }

    // 3. No references exist: Proceed with physical deletion in a transaction
    await conn.beginTransaction();

    await conn.query(`DELETE FROM item_batches WHERE business_id = ? AND item_id = ?`, [businessId, itemId]);
    await conn.query(`DELETE FROM inventory_items WHERE business_id = ? AND id = ?`, [businessId, itemId]);

    await conn.commit();

    if (itemImageId) {
      try {
        const [shares] = await pool.query(
          `SELECT COUNT(*) AS count FROM inventory_items WHERE business_id = ? AND image_id = ?`,
          [businessId, itemImageId]
        );
        if ((shares[0]?.count || 0) === 0) {
          const fileMeta = await getFileMetadataById(itemImageId, businessId);
          if (fileMeta) {
            await storageService.deleteFile(fileMeta.storage_key, businessId).catch(() => {});
            await deleteFileMetadata(itemImageId, businessId).catch(() => {});
          }
        }
      } catch (cleanupErr) {
        console.warn(`[ItemsRouter] Failed to cleanup deleted item image ${itemImageId}:`, cleanupErr.message);
      }
    }

    return res.json({
      success: true,
      action: "deleted",
      message: `Item "${itemName}" permanently deleted.`
    });
  } catch (err) {
    await conn.rollback();
    return res.status(500).json({ success: false, message: err.message });
  } finally {
    conn.release();
  }
});

/**
 * PATCH /api/items/:id/deactivate
 * Marks an item as inactive
 */
router.patch("/:id/deactivate", async (req, res) => {
  try {
    const businessId = businessIdFromRequest(req);
    const itemId = req.params.id;
    const [result] = await pool.query(
      `UPDATE inventory_items SET is_active = 0, updated_at = CURRENT_TIMESTAMP WHERE business_id = ? AND id = ?`,
      [businessId, itemId]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Item not found in current business context." });
    }
    return res.json({ success: true, message: "Item deactivated successfully." });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * PATCH /api/items/:id/reactivate
 * Marks an item as active
 */
router.patch("/:id/reactivate", async (req, res) => {
  try {
    const businessId = businessIdFromRequest(req);
    const itemId = req.params.id;
    const [result] = await pool.query(
      `UPDATE inventory_items SET is_active = 1, updated_at = CURRENT_TIMESTAMP WHERE business_id = ? AND id = ?`,
      [businessId, itemId]
    );
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: "Item not found in current business context." });
    }
    return res.json({ success: true, message: "Item reactivated successfully." });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

export default router;
