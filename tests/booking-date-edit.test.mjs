import test from "node:test";
import assert from "node:assert/strict";
import { canEditBookingDates, rescheduleBooking } from "../src/booking-date-edit.mjs";

const booking = { id: "b1", unitId: "lunarossa2", status: "blocked", source: "manual", checkIn: "2027-08-01", checkOut: "2027-08-04", guestName: "Guest" };
const own = { bookingId: "b1", status: "blocked" };
const foreign = { bookingId: "b2", status: "confirmed_direct" };
const nights = ["2027-08-01", "2027-08-02", "2027-08-03", "2027-08-04"];
function fixture({ locks = {}, current = booking, oldNights = nights.slice(0,3), newNights = nights.slice(1) } = {}) {
  const records = { booking: current, ...locks };
  const writes = [];
  const tx = {
    async get(ref) {
      assert.equal(writes.length, 0, "all reads must precede writes");
      return { exists: () => Object.hasOwn(records, ref), data: () => records[ref] };
    },
    update(ref, data) { writes.push(["update", ref, data]); },
    delete(ref) { writes.push(["delete", ref]); },
    set(ref, data, options) { writes.push(["set", ref, data, options]); },
  };
  const run = () => rescheduleBooking({ tx, bookingRef: "booking", nightRef: d => d,
    booking, unitId: booking.unitId, oldNights, newNights,
    bookingUpdate: { checkIn: newNights[0], checkOut: "2027-08-05", guestName: "Guest" },
    formatDate: d => d, serverTimestamp: () => "timestamp" });
  return { run, writes };
}

test("manual blocks are editable, imported blocks and cancelled records are not", () => {
  assert.equal(canEditBookingDates(booking), true);
  assert.equal(canEditBookingDates({ ...booking, source: "booking_ical" }), false);
  assert.equal(canEditBookingDates({ ...booking, externalKey: "external" }), false);
  assert.equal(canEditBookingDates({ ...booking, status: "cancelled" }), false);
  assert.equal(canEditBookingDates({ ...booking, status: "confirmed_direct" }), true);
});

test("reschedule releases only removed owned nights, retains block status and creates new locks", async () => {
  const f = fixture({ locks: Object.fromEntries(nights.slice(0,3).map(d => [d, own])) });
  await f.run();
  assert.deepEqual(f.writes.filter(w => w[0] === "delete"), [["delete", nights[0]]]);
  assert.equal(f.writes[0][0], "update");
  const sets = f.writes.filter(w => w[0] === "set");
  assert.deepEqual(sets.map(w => w[1]), nights.slice(1));
  assert.ok(sets.every(w => w[2].status === "blocked" && w[2].bookingId === "b1"));
  assert.equal(sets[0][2].createdAt, undefined);
  assert.equal(sets[2][2].createdAt, "timestamp");
});

test("conflict on an added or retained night aborts without writes", async () => {
  for (const date of [nights[1], nights[3]]) {
    const f = fixture({ locks: { [date]: foreign } });
    await assert.rejects(f.run(), /già occupate/);
    assert.deepEqual(f.writes, []);
  }
});

test("a released night belonging to another booking is not deleted", async () => {
  const f = fixture({ locks: { [nights[0]]: foreign } });
  await f.run();
  assert.equal(f.writes.some(w => w[0] === "delete"), false);
});

test("a concurrent booking date change aborts before writes", async () => {
  const f = fixture({ current: { ...booking, checkIn: "2027-08-02" } });
  await assert.rejects(f.run(), /modificata nel frattempo/);
  assert.deepEqual(f.writes, []);
});
