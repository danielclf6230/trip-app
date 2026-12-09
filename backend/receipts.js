import express from "express";
import multer from "multer";
import { z } from "zod";
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { signPhotoUrl, tripStorage } from "./photos.js";

const formats = new Map([
  ["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"],
  ["image/gif", "gif"], ["application/pdf", "pdf"],
]);
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1, fields: 1, fieldSize: 2048 },
  fileFilter(_request, file, done) {
    if (!formats.has(file.mimetype)) {
      return done(new Error("Choose a JPEG, PNG, WebP, GIF or PDF receipt."));
    }
    done(null, true);
  },
}).single("receipt");

const receiptId = z.string().uuid();
const receiptFields = z.object({
  title: z.string().trim().min(1).max(120),
  amount: z.number().finite().min(0).max(100000000),
  currency: z.string().regex(/^[A-Z]{3}$/),
  payerId: z.number().int().positive().optional(),
});
const receiptUpload = receiptFields.extend({ id: receiptId });

export function storedReceipts(tripData) {
  const data = typeof tripData === "string" ? JSON.parse(tripData) : tripData;
  return Array.isArray(data?.receipts) ? data.receipts : [];
}

async function payerDetails(connection, tripId, userId) {
  const [members] = await connection.execute(
    "SELECT u.name FROM trip_tools_members m JOIN trip_users u ON u.id = m.user_id WHERE m.trip_id = ? AND m.user_id = ?",
    [tripId, userId],
  );
  return members[0]?.name;
}

async function lockedTrip(connection, tripId, userId) {
  const [rows] = await connection.execute(
    "SELECT t.trip_data, m.role FROM trip_tools_trips t JOIN trip_tools_members m ON m.trip_id = t.id WHERE t.id = ? AND m.user_id = ? FOR UPDATE",
    [tripId, userId],
  );
  return rows[0];
}

async function writeReceipts(connection, tripId, receipts) {
  await connection.execute(
    "UPDATE trip_tools_trips SET trip_data = JSON_SET(trip_data, '$.receipts', CAST(? AS JSON)) WHERE id = ?",
    [JSON.stringify(receipts), tripId],
  );
}

async function receiptForClient(receipt, storage) {
  const { key, ...entry } = receipt;
  const url = storage ? await signPhotoUrl(storage.s3, storage.bucket, key) : null;
  return { ...entry, url };
}

export function receiptRouter(pool, getTripAccess) {
  const router = express.Router();
  router.use(async (req, res, next) => {
    const tripId = Number(req.query.tripId);
    if (!Number.isSafeInteger(tripId) || tripId < 1) return res.status(400).json({ error: "Choose a valid trip." });
    const access = await getTripAccess(req.user.id, tripId);
    if (!access) return res.status(403).json({ error: "You cannot access this trip." });
    req.tripId = tripId;
    req.tripAccess = access;
    res.set("Cache-Control", "no-store");
    next();
  });

  router.get("/", async (req, res) => {
    const receipts = storedReceipts(req.tripAccess.trip_data);
    const storage = receipts.length && req.query.attachments !== "0" ? tripStorage() : null;
    try {
      res.json({
        receipts: await Promise.all(receipts.map((receipt) => receiptForClient(receipt, storage))),
        canManage: req.tripAccess.role === "owner",
      });
    } finally {
      storage?.s3.destroy();
    }
  });

  router.post("/", (req, res, next) => {
    upload(req, res, (error) => {
      if (error) return res.status(400).json({
        error: error.code === "LIMIT_FILE_SIZE" ? "Receipts must be 10 MB or smaller." : error.message,
      });
      next();
    });
  }, async (req, res) => {
    let fields;
    try {
      fields = receiptUpload.safeParse(JSON.parse(req.body.details));
    } catch {
      return res.status(400).json({ error: "Enter the receipt details." });
    }
    if (!req.file || !fields.success) return res.status(400).json({ error: "Choose a receipt and enter a valid amount and currency." });
    const storage = tripStorage();
    if (!storage) return res.status(503).json({ error: "Receipt storage is not configured." });
    let connection;
    let key;
    let committing = false;
    try {
      connection = await pool.getConnection();
      await connection.beginTransaction();
      const trip = await lockedTrip(connection, req.tripId, req.user.id);
      if (!trip) return res.status(403).json({ error: "You cannot access this trip." });
      const receipts = storedReceipts(trip.trip_data);
      const prior = receipts.find((entry) => entry.id === fields.data.id);
      if (prior) {
        if (prior.uploadedBy !== req.user.id) return res.status(409).json({ error: "That receipt ID is already in use." });
        return res.json({ receipt: await receiptForClient(prior, storage) });
      }
      if (receipts.length >= 500) return res.status(400).json({ error: "This trip has reached 500 receipts." });
      const payerId = fields.data.payerId ?? req.user.id;
      const payerName = await payerDetails(connection, req.tripId, payerId);
      if (!payerName) return res.status(400).json({ error: "Choose someone who is part of the trip." });
      const { mimetype, buffer } = req.file;
      key = "trip-tools/" + req.tripId + "/receipts/" + fields.data.id + "." + formats.get(mimetype);
      await storage.s3.send(new PutObjectCommand({
        Bucket: storage.bucket, Key: key, Body: buffer, ContentType: mimetype,
        CacheControl: "private, no-store",
      }));
      const receipt = {
        ...fields.data, payerId, payerName, key, contentType: mimetype,
        uploadedBy: req.user.id, createdAt: new Date().toISOString(),
      };
      const result = await receiptForClient(receipt, storage);
      await writeReceipts(connection, req.tripId, [...receipts, receipt]);
      committing = true;
      await connection.commit();
      res.status(201).json({ receipt: result });
    } catch (error) {
      if (key && !committing) {
        await storage.s3.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: key })).catch(console.error);
      }
      throw error;
    } finally {
      if (connection) {
        await connection.rollback().catch(console.error);
        connection.release();
      }
      storage.s3.destroy();
    }
  });

  async function changeReceipt(req, res, remove) {
    const id = receiptId.safeParse(req.params.id);
    const fields = remove ? null : receiptFields.safeParse(req.body);
    if (!id.success || (!remove && !fields.success)) return res.status(400).json({ error: "Choose valid receipt details." });
    const connection = await pool.getConnection();
    let removed;
    try {
      await connection.beginTransaction();
      const trip = await lockedTrip(connection, req.tripId, req.user.id);
      if (!trip) return res.status(403).json({ error: "You cannot access this trip." });
      const receipts = storedReceipts(trip.trip_data);
      const entry = receipts.find((receipt) => receipt.id === id.data);
      if (!entry) return res.status(404).json({ error: "Receipt not found." });
      if (entry.uploadedBy !== req.user.id && trip.role !== "owner") {
        return res.status(403).json({ error: "Only the uploader or trip owner can change this receipt." });
      }
      if (remove) {
        await writeReceipts(connection, req.tripId, receipts.filter((receipt) => receipt !== entry));
        await connection.commit();
        removed = entry;
      } else {
        const payerId = fields.data.payerId ?? entry.payerId;
        const payerName = payerId === entry.payerId ? entry.payerName : await payerDetails(connection, req.tripId, payerId);
        if (!payerName) return res.status(400).json({ error: "Choose someone who is part of the trip." });
        const updated = { ...entry, ...fields.data, payerId, payerName };
        await writeReceipts(connection, req.tripId, receipts.map((receipt) => receipt === entry ? updated : receipt));
        await connection.commit();
        return res.json({ receipt: await receiptForClient(updated, null) });
      }
    } finally {
      await connection.rollback().catch(console.error);
      connection.release();
    }
    if (removed) {
      const storage = tripStorage();
      try {
        if (storage) await storage.s3.send(new DeleteObjectCommand({ Bucket: storage.bucket, Key: removed.key }));
      } catch (error) {
        console.error("Receipt attachment cleanup failed:", error);
      } finally {
        storage?.s3.destroy();
      }
    }
    res.json({ ok: true });
  }

  router.patch("/:id", (req, res) => changeReceipt(req, res, false));
  router.delete("/:id", (req, res) => changeReceipt(req, res, true));
  return router;
}
