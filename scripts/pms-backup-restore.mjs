import fs from "node:fs/promises";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { verifyBackup, decodeValue } from "../api/_pmsBackup.js";

const [filename, mode = "--verify"] = process.argv.slice(2);
if (!filename || !["--verify", "--restore-emulator"].includes(mode)) throw new Error("Usage: node scripts/pms-backup-restore.mjs <file.json.gz> [--verify|--restore-emulator]");
const snapshot = verifyBackup(await fs.readFile(filename));
const counts = snapshot.collections.map(({ name, count }) => ({ name, count }));
console.log(JSON.stringify({ verified: true, createdAt: snapshot.createdAt, counts }, null, 2));
if (mode === "--verify") process.exit(0);

// Deliberately impossible to write to production through this script.
if (!/^(localhost|127\.0\.0\.1):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || "")) {
  throw new Error("A local Firestore emulator is required.");
}
initializeApp({ projectId: "demo-gelone-restore" });
const db = getFirestore();
const existing = await db.listCollections();
for (const collection of existing) {
  if (!(await collection.limit(1).get()).empty) throw new Error("Restore emulator must be empty.");
}
for (const collection of snapshot.collections) {
  for (let i = 0; i < collection.docs.length; i += 200) {
    const batch = db.batch();
    for (const doc of collection.docs.slice(i, i + 200)) {
      batch.create(db.collection(collection.name).doc(doc.id), decodeValue(doc.data, db));
    }
    await batch.commit();
  }
  const check = await db.collection(collection.name).count().get();
  if (check.data().count !== collection.count) throw new Error("Restored count mismatch: " + collection.name);
}
console.log("Restore to isolated emulator completed and document counts verified.");
