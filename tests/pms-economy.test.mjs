import test from "node:test";
import assert from "node:assert/strict";
import { parseEuroCents, buildReconciliation, calculateBookingEconomy, summarizeEconomy } from "../src/pms-economy.mjs";
const booking = { id:"b1", unitId:"lunarossa1", status:"confirmed_direct", checkIn:"2026-12-01", checkOut:"2026-12-03", totalPrice:200, depositAmount:50, paymentStatus:"deposit_paid", cleaningCost:25 };
const input = { received:"120,00", refunded:"10", commission:"12.50", maintenance:"5", other:"2", reference:"ricevuta 123" };
const reconciled = () => ({ ...booking, economyReconciliation: buildReconciliation(booking,input) });
test("integer cents and strict validation", () => {
  assert.equal(parseEuroCents("12,34"),1234);
  for(const x of ["","-2","1.234","abc","1e2","1,000.00"]) assert.throws(()=>parseEuroCents(x));
  assert.throws(()=>buildReconciliation(booking,{...input,refunded:"121"}));
  assert.throws(()=>buildReconciliation(booking,{...input,reference:""}));
});
test("net receipt, remaining balance, costs and margin do not double count deposit",()=>{
  const row=calculateBookingEconomy(reconciled());
  assert.equal(row.received,11000);
  assert.equal(row.due,9000);
  assert.equal(row.recordedCosts,4450);
  assert.equal(row.margin,6550);
  assert.equal(row.estimatedPaid,0);
});
test("historical status is not proof of receipt",()=>{
  const row=calculateBookingEconomy({...booking,paymentStatus:"paid"});
  assert.equal(row.state,"unverified");
  assert.equal(row.received,null);
  assert.equal(row.due,null);
  assert.equal(row.estimatedPaid,20000);
});
test("changes to booking or payment invalidate reconciled totals",()=>{
  for(const patch of [{paymentAmount:150},{paymentStatus:"paid"},{totalPrice:300},{cleaningCost:45},{status:"cancelled"},{unitId:"lunarossa2"},{paymentUpdatedAt:{seconds:10,nanoseconds:1}},{paymentReviewRequired:true}]){
    const row=calculateBookingEconomy({...reconciled(),...patch});
    assert.equal(row.state,"stale");
    assert.equal(row.received,null);
  }
});
test("cancelled bookings retain explicitly reconciled receipts but no balance",()=>{
  const b={...booking,status:"cancelled"};
  const row=calculateBookingEconomy({...b,economyReconciliation:buildReconciliation(b,input)});
  assert.equal(row.revenue,0);
  assert.equal(row.received,11000);
  assert.equal(row.due,null);
});
test("summary identifies incomplete costs and excludes unverified cash",()=>{
  const b={...booking,cleaningCost:undefined};
  const rows=[calculateBookingEconomy({...b,economyReconciliation:buildReconciliation(b,input)}),calculateBookingEconomy(booking)];
  const x=summarizeEconomy(rows);
  assert.equal(x.received,11000);
  assert.equal(x.verified,1);
  assert.equal(x.unverified,1);
  assert.equal(x.missingCleaning,1);
  assert.equal(x.estimatedPaid,5000);
});
