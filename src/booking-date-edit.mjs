// Keep the booking and its public night locks consistent in a single transaction.
export function canEditBookingDates(booking) {
  const status = String(booking?.status || "").toLowerCase();
  if (["cancelled", "canceled", "deleted", "available", "rejected", "declined"].includes(status)) return false;
  return status !== "blocked" || (
    String(booking?.source || "").toLowerCase() === "manual" && !booking?.externalKey
  );
}

export async function rescheduleBooking({
  tx, bookingRef, nightRef, booking, unitId, oldNights, newNights,
  bookingUpdate, formatDate, serverTimestamp,
}) {
  const currentSnap = await tx.get(bookingRef);
  if (!currentSnap.exists()) throw new Error("Prenotazione già rimossa: ricarica la pagina.");
  const current = currentSnap.data();
  if (current.checkIn !== booking.checkIn || current.checkOut !== booking.checkOut ||
      (current.unitId || unitId) !== unitId || current.status !== booking.status ||
      current.source !== booking.source || !canEditBookingDates(current)) {
    throw new Error("La prenotazione è stata modificata nel frattempo: ricarica e riprova.");
  }

  const requested = new Set(newNights);
  const dates = [...new Set([...oldNights, ...newNights])];
  const entries = await Promise.all(dates.map(async (date) => {
    const ref = nightRef(date);
    const snap = await tx.get(ref);
    return { date, ref, snap, owned: snap.exists() && snap.data()?.bookingId === booking.id };
  }));
  const occupied = entries.filter(({ date, snap, owned }) => requested.has(date) && snap.exists() && !owned);
  if (occupied.length) {
    throw new Error("Non posso modificare: queste notti risultano già occupate: " +
      occupied.map(({ date }) => formatDate(date)).join(", "));
  }

  // Never delete retained nights or locks belonging to other bookings.
  tx.update(bookingRef, bookingUpdate);
  for (const { date, ref, snap, owned } of entries) {
    if (!requested.has(date)) {
      if (owned) tx.delete(ref);
      continue;
    }
    const fields = {
      unitId, date, bookingId: booking.id,
      status: current.status || "confirmed_direct",
      source: current.source || "manual",
      guestName: bookingUpdate.guestName || current.guestName || "Prenotazione",
      updatedAt: serverTimestamp(),
    };
    if (!snap.exists()) fields.createdAt = serverTimestamp();
    tx.set(ref, fields, { merge: true });
  }
}
