// Reconciliation is deliberately separate from booking/payment workflow.
export function parseEuroCents(raw) {
  const value = String(raw ?? "").trim().replace(",", ".");
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) throw new Error("Importo non valido: usa al massimo due decimali.");
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
function cents(value) {
  try { return parseEuroCents(value); } catch { return 0; }
}
function stamp(value) {
  if (!value) return null;
  if (typeof value.seconds === "number") return [value.seconds, value.nanoseconds || 0];
  return String(value);
}
export function paymentFingerprint(b = {}) {
  return JSON.stringify([b.paymentStatus || "", b.totalPrice ?? null, b.depositAmount ?? null,
    b.paymentAmount ?? null, b.manualPaymentAmount ?? null, b.manualPaymentReference || "",
    b.manualPaymentMethod || "", b.stripeCheckoutSessionId || "", b.stripePaymentIntentId || "",
    stamp(b.paymentUpdatedAt), stamp(b.manualPaymentUpdatedAt), stamp(b.paidAt),
    Boolean(b.paymentReviewRequired), b.paymentReviewAmount ?? null, b.paymentReviewSessionId || ""]);
}
export function reconciliationFingerprint(b = {}) {
  return JSON.stringify([paymentFingerprint(b), b.status || "", b.unitId || "", b.checkIn || "", b.checkOut || "", b.cleaningCost ?? null]);
}
export function buildReconciliation(b, input) {
  const receivedCents = parseEuroCents(input.received);
  const refundedCents = parseEuroCents(input.refunded);
  const commissionCents = parseEuroCents(input.commission);
  const maintenanceCents = parseEuroCents(input.maintenance);
  const otherCents = parseEuroCents(input.other);
  if (refundedCents > receivedCents) throw new Error("I rimborsi non possono superare gli incassi lordi registrati.");
  const reference = String(input.reference || "").trim();
  if (reference.length < 3 || reference.length > 300) throw new Error("Inserisci un riferimento contabile (3–300 caratteri).");
  return { version: 1, receivedCents, refundedCents, commissionCents, maintenanceCents, otherCents,
    reference, fingerprint: reconciliationFingerprint(b) };
}
const confirmed = new Set(["confirmed_direct","booking","airbnb","imported_ical"]);
const terminal = new Set(["cancelled","canceled","deleted","rejected","declined","available","blocked"]);
export function calculateBookingEconomy(b) {
  const status = String(b.status || "").toLowerCase();
  const total = cents(b.totalPrice);
  const r = b.economyReconciliation;
  const valid = r?.version === 1 && r.fingerprint === reconciliationFingerprint(b) &&
    ["receivedCents","refundedCents","commissionCents","maintenanceCents","otherCents"].every(k => Number.isSafeInteger(r[k]) && r[k] >= 0) &&
    r.refundedCents <= r.receivedCents;
  const state = valid ? "verified" : r ? "stale" : "unverified";
  const active = !terminal.has(status);
  const received = valid ? r.receivedCents - r.refundedCents : null;
  const cleaningKnown = b.cleaningCost !== null && b.cleaningCost !== undefined && String(b.cleaningCost).trim() !== "";
  const cleaning = cleaningKnown ? cents(b.cleaningCost) : null;
  const recordedCosts = valid ? r.commissionCents + r.maintenanceCents + r.otherCents + (cleaning || 0) : null;
  const estimatedPaid = b.paymentStatus === "paid" ? total : b.paymentStatus === "deposit_paid" ? cents(b.depositAmount) : 0;
  return { id: b.id, state, active, revenue: confirmed.has(status) ? total : 0,
    received, recordedCosts, cleaningKnown, commission: valid ? r.commissionCents : null,
    refunds: valid ? r.refundedCents : null, cleaning, maintenance: valid ? r.maintenanceCents : null,
    other: valid ? r.otherCents : null,
    due: valid && active ? Math.max(total - received, 0) : null,
    estimatedPaid: valid ? 0 : estimatedPaid,
    margin: valid ? received - recordedCosts : null };
}
export function summarizeEconomy(rows) {
  const result = { revenue:0, received:0, refunds:0, due:0, recordedCosts:0, margin:0, estimatedPaid:0,
    commission:0, cleaning:0, maintenance:0, other:0, verified:0, unverified:0, missingCleaning:0 };
  for (const row of rows) {
    result.revenue += row.revenue;
    result.estimatedPaid += row.estimatedPaid;
    if (row.state !== "verified") { result.unverified++; continue; }
    result.verified++;
    if (!row.cleaningKnown) result.missingCleaning++;
    for (const key of ["received","refunds","due","recordedCosts","margin","commission","cleaning","maintenance","other"]) result[key] += row[key] ?? 0;
  }
  return result;
}
