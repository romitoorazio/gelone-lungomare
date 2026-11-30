export function canConfirmManualBlock(booking) {
  return booking?.status === "blocked" && ["manual", "manual_block"].includes(booking?.source) && !booking?.externalKey;
}

export async function confirmManualBlock({tx, bookingRef, nightRef, booking, unitId, nights, guests, auditRef, actor, serverTimestamp}) {
  const snapshot = await tx.get(bookingRef);
  if (!snapshot.exists()) throw new Error("Blocco non trovato.");
  const current = snapshot.data();
  if (!canConfirmManualBlock(current) || current.checkIn !== booking.checkIn ||
      current.checkOut !== booking.checkOut || (current.unitId || unitId) !== unitId ||
      current.guestName !== booking.guestName || current.totalPrice !== booking.totalPrice ||
      current.depositAmount !== booking.depositAmount || current.paymentStatus !== booking.paymentStatus) {
    throw new Error("Il blocco è cambiato: ricarica i dettagli.");
  }
  if (!String(current.guestName || "").trim() || String(current.guestName).trim().toLowerCase() === "blocco manuale") {
    throw new Error("Inserisci il nome dell'ospite e salva i dettagli prima di confermare.");
  }
  if (!Number.isSafeInteger(guests) || guests < 1 || guests > 100) throw new Error("Numero ospiti non valido.");
  if (!nights.length || new Set(nights).size !== nights.length) throw new Error("Intervallo date non valido.");
  const entries = await Promise.all(nights.map(async date => {
    const ref = nightRef(date);
    return {ref, date, snapshot: await tx.get(ref)};
  }));
  if (entries.some(({snapshot}) => !snapshot.exists() || snapshot.data()?.bookingId !== booking.id)) {
    throw new Error("Una o più notti non appartengono al blocco: controlla il calendario. Nessuna modifica salvata.");
  }
  tx.update(bookingRef, {
    status: "confirmed_direct", source: "manual", guests,
    welcomateStatus: current.welcomateStatus === "not_needed" || !current.welcomateStatus ? "to_send" : current.welcomateStatus,
    confirmedAt: serverTimestamp(), confirmedBy: actor, updatedAt: serverTimestamp(),
  });
  for (const {ref} of entries) tx.update(ref, {status:"confirmed_direct", source:"manual", updatedAt:serverTimestamp()});
  tx.set(auditRef, {type:"admin_activity", action:"manual_block_confirmed", bookingId:booking.id,
    unitId, previousStatus:"blocked", status:"confirmed_direct", adminEmail:actor, createdAt:serverTimestamp()});
}
