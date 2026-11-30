const inactive = new Set(["cancelled","canceled","deleted","available","rejected","declined"]);
export function activeCalendarRecord(record) {
  return !!record && !inactive.has(String(record.status || "").toLowerCase());
}
export function nextCalendarDay(date) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate()+1);
  return d.toISOString().slice(0,10);
}
export function planningRange(month) {
  const first = new Date(month+"-01T00:00:00Z");
  const last = new Date(first);
  last.setUTCMonth(last.getUTCMonth()+1);
  last.setUTCDate(0);
  first.setUTCDate(first.getUTCDate()-((first.getUTCDay()+6)%7));
  last.setUTCDate(last.getUTCDate()+(7-(last.getUTCDay()||7)));
  const start = first.toISOString().slice(0,10);
  return {start,end:nextCalendarDay(last.toISOString().slice(0,10))};
}
export function planningCell({bookings,locks,unitId,date,defaultUnitId,ready}) {
  const matches = bookings.filter(b => activeCalendarRecord(b) &&
    (b.unitId || defaultUnitId) === unitId && b.checkIn <= date && date < b.checkOut);
  const related = locks.filter(n => n.id === unitId+"_"+date || (n.unitId===unitId && n.date===date));
  const live = related.filter(activeCalendarRecord);
  const booking = matches.length === 1 ? matches[0] : null;
  if (!ready) return {kind:"unknown",booking:null,matches};
  if (matches.length > 1 || related.length > 1) return {kind:"conflict",booking:null,matches};
  if (booking) {
    if (live.length !== 1 || live[0].bookingId !== booking.id ||
        (live[0].unitId && live[0].unitId !== unitId) ||
        (live[0].date && live[0].date !== date)) return {kind:"conflict",booking,matches};
    return {kind:"booking",booking,matches};
  }
  if (live.length) return {kind:"conflict",booking:null,matches};
  return {kind:"free",booking:null,matches};
}
