import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Timestamp, GeoPoint } from "firebase-admin/firestore";
import { BACKUP_COLLECTIONS, encodeValue, decodeValue, packBackup, verifyBackup } from "../api/_pmsBackup.js";
import { gzipSync } from "node:zlib";

const source = (name) => fs.readFileSync(new URL("../" + name, import.meta.url), "utf8");
const snapshot = { schema: "gelone-pms-backup-v1", createdAt: "2026-11-29T00:00:00.000Z",
  collections: BACKUP_COLLECTIONS.map(name => ({ name, count: 0, docs: [] })) };

test("backup round-trip preserves timestamps, nested maps, bytes and arrays", () => {
  const original = { timestamp: new Timestamp(100, 20), point: new GeoPoint(12, 14), bytes: Buffer.from([1,2,3]), array: [null, 3, "abc"], nested: { t: "map", v: "literal" } };
  const restored = decodeValue(encodeValue(original), {});
  assert.equal(restored.timestamp.seconds, 100);
  assert.equal(restored.timestamp.nanoseconds, 20);
  assert.equal(restored.point.longitude, 14);
  assert.deepEqual(restored.bytes, original.bytes);
  assert.deepEqual(restored.array, original.array);
  assert.deepEqual(restored.nested, original.nested);
});
test("backup checksum and required collection manifest are validated", () => {
  assert.deepEqual(verifyBackup(packBackup(snapshot)), snapshot);
  assert.throws(() => verifyBackup(gzipSync(JSON.stringify({ sha256: "bad", payload: JSON.stringify(snapshot) }))), /checksum/);
  assert.throws(() => verifyBackup(packBackup({ ...snapshot, collections: [] })), /manifest/);
});
test("restore is emulator only, public feeds do not disclose guest names", () => {
  assert.match(source("scripts/pms-backup-restore.mjs"), /FIRESTORE_EMULATOR_HOST/);
  assert.match(source("scripts/pms-backup-restore.mjs"), /demo-gelone-restore/);
  assert.match(source("api/_icalExport.js"), /const includeGuestDetails = false/);
  assert.match(source("firestore.rules"), /match \/nights\/\{nightId\} \{[\s\S]*?allow read: if isAdmin\(\);/);
});
test("manual booking, block and confirmation use transactions, without precommitting bookings", () => {
  const admin = source("src/Admin.jsx");
  for (const name of ["createBooking", "createBlock", "confirmBooking"]) {
    const start = admin.indexOf("  async function " + name + "(");
    const body = admin.slice(start, admin.indexOf("\n  async function ", start+5));
    assert.match(body, /runTransaction\(db/);
    assert.doesNotMatch(body, /await addDoc\(collection\(db, "bookings"\)/);
  }
});
test("iCal import and Stripe payment conflict checks precede changes", () => {
  assert.match(source("api/sync-calendars.js"), /const outcome = await adminDb.runTransaction/);
  assert.match(source("api/stripe-webhook.js"), /payment_requires_review/);
  assert.doesNotMatch(source("src/booking-date-edit.mjs"), /guestName:/);
});
