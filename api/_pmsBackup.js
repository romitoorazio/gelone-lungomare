import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { getStorage } from "firebase-admin/storage";
import { Timestamp, GeoPoint, DocumentReference } from "firebase-admin/firestore";

export const BACKUP_COLLECTIONS = [
  "settings", "privateSettings", "units", "bookings", "nights", "adminLogs",
  "maintenanceLogs", "paymentLinks", "stripeEvents", "bookingRateLimits",
];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Typed encoding: preserve Firestore timestamps, bytes and references without flattening maps.
export function encodeValue(value) {
  if (value === null || ["string", "boolean"].includes(typeof value)) return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : { t: "number", v: String(value) };
  if (value instanceof Timestamp) return { t: "timestamp", s: value.seconds, n: value.nanoseconds };
  if (value instanceof Date) return { t: "date", v: value.toISOString() };
  if (value instanceof GeoPoint) return { t: "geopoint", lat: value.latitude, lng: value.longitude };
  if (value instanceof DocumentReference) return { t: "reference", v: value.path };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { t: "bytes", v: Buffer.from(value).toString("base64") };
  if (Array.isArray(value)) return { t: "array", v: value.map(encodeValue) };
  if (value && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    return { t: "map", v: Object.entries(value).map(([k, v]) => [k, encodeValue(v)]) };
  }
  throw new Error("Unsupported Firestore value; backup aborted rather than silently losing data.");
}

export function decodeValue(value, db) {
  if (value === null || typeof value !== "object") return value;
  switch (value.t) {
    case "number": return Number(value.v);
    case "timestamp": return new Timestamp(value.s, value.n);
    case "date": return new Date(value.v);
    case "geopoint": return new GeoPoint(value.lat, value.lng);
    case "reference": return db.doc(value.v);
    case "bytes": return Buffer.from(value.v, "base64");
    case "array": return value.v.map((v) => decodeValue(v, db));
    case "map": return Object.fromEntries(value.v.map(([k, v]) => [k, decodeValue(v, db)]));
    default: throw new Error("Unknown backup value type");
  }
}

export function packBackup(snapshot) {
  const payload = JSON.stringify(snapshot);
  return gzipSync(JSON.stringify({ sha256: hash(payload), payload }));
}

export function verifyBackup(bytes) {
  const envelope = JSON.parse(gunzipSync(bytes).toString("utf8"));
  if (hash(envelope.payload) !== envelope.sha256) throw new Error("Backup checksum mismatch");
  const payload = JSON.parse(envelope.payload);
  if (payload.schema !== "gelone-pms-backup-v1" || !Array.isArray(payload.collections)) throw new Error("Unknown backup schema");
  const names = payload.collections.map((c) => c.name);
  if (new Set(names).size !== names.length || BACKUP_COLLECTIONS.some((name) => !names.includes(name))) throw new Error("Incomplete collection manifest");
  for (const collection of payload.collections) {
    if (!BACKUP_COLLECTIONS.includes(collection.name) || !Array.isArray(collection.docs) ||
      collection.docs.length !== collection.count ||
      new Set(collection.docs.map((doc) => doc.id)).size !== collection.count ||
      collection.docs.some((doc) => typeof doc.id !== "string" || !doc.id || doc.id.includes("/") || doc.data?.t !== "map")) {
      throw new Error("Invalid collection manifest: " + collection.name);
    }
  }
  return payload;
}

export async function getPrivateBackupBucket(bucketName = process.env.PMS_BACKUP_BUCKET) {
  if (!bucketName) return null;
  const bucket = getStorage().bucket(bucketName);
  const [metadata] = await bucket.getMetadata();
  if (metadata.iamConfiguration?.publicAccessPrevention !== "enforced" ||
      metadata.iamConfiguration?.uniformBucketLevelAccess?.enabled !== true) {
    throw new Error("Backup bucket security configuration is not valid");
  }
  return bucket;
}

export async function inspectDailyBackup(db, { now = new Date(), bucketName = process.env.PMS_BACKUP_BUCKET } = {}) {
  const bucket = await getPrivateBackupBucket(bucketName);
  if (!bucket) return { ok: false, state: "not_configured" };
  const day = now.toISOString().slice(0, 10);
  const file = bucket.file("gelone-pms/daily/" + day + ".json.gz");
  const [exists] = await file.exists();
  if (!exists) return { ok: false, state: "missing", day };
  const [bytes] = await file.download();
  const [fileMetadata] = await file.getMetadata();
  if (fileMetadata.metadata?.sha256 !== hash(bytes)) throw new Error("Stored backup digest mismatch");
  const snapshot = verifyBackup(bytes);
  // Decode every value before reporting verified; no production writes.
  for (const collection of snapshot.collections) {
    for (const doc of collection.docs) decodeValue(doc.data, db);
  }
  return { ok: true, state: "verified", day, createdAt: snapshot.createdAt, verified: true,
    collections: snapshot.collections.length, documents: snapshot.collections.reduce((sum, c) => sum + c.count, 0) };
}

export async function createDailyBackup(db, { now = new Date(), bucketName = process.env.PMS_BACKUP_BUCKET } = {}) {
  const bucket = await getPrivateBackupBucket(bucketName);
  if (!bucket) return { ok: false, skipped: true, reason: "PMS_BACKUP_BUCKET not configured" };
  const day = now.toISOString().slice(0, 10);
  const file = bucket.file("gelone-pms/daily/" + day + ".json.gz");
  const [exists] = await file.exists();
  if (!exists) {
    const collections = await db.runTransaction(async (tx) => {
      const result = [];
      for (const name of BACKUP_COLLECTIONS) {
        const snapshot = await tx.get(db.collection(name));
        result.push({ name, count: snapshot.size, docs: snapshot.docs.map((doc) => ({ id: doc.id, data: encodeValue(doc.data()) })) });
      }
      return result;
    }, { readOnly: true });
    const bytes = packBackup({ schema: "gelone-pms-backup-v1", createdAt: now.toISOString(), collections });
    try {
      await file.save(bytes, { resumable: false, contentType: "application/gzip",
        metadata: { cacheControl: "private, no-store", metadata: { sha256: hash(bytes) } },
        preconditionOpts: { ifGenerationMatch: 0 } });
    } catch (error) {
      if (Number(error?.code) !== 412) throw error;
    }
  }
  return inspectDailyBackup(db, { now, bucketName });
}
