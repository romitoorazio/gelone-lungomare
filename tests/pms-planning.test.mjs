import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { planningRange, planningCell, nextCalendarDay } from "../src/pms-planning.mjs";
const b={id:"b1",unitId:"u1",checkIn:"2027-08-13",checkOut:"2027-09-08",status:"confirmed_direct"};
const n={id:"u1_2027-08-13",unitId:"u1",date:"2027-08-13",bookingId:"b1",status:"confirmed_direct"};
const base={bookings:[b],locks:[n],unitId:"u1",date:"2027-08-13",defaultUnitId:"u1",ready:true};
test("month grid contains complete weeks and month end",()=>{
 assert.deepEqual(planningRange("2027-02"),{start:"2027-02-01",end:"2027-03-01"});
 assert.deepEqual(planningRange("2027-08"),{start:"2027-07-26",end:"2027-09-06"});
 assert.equal(nextCalendarDay("2028-02-29"),"2028-03-01");
});
test("checkout is exclusive; no phantom occupancy",()=>{
 assert.equal(planningCell({...base,date:"2027-09-08"}).kind,"free");
 assert.equal(planningCell(base).kind,"booking");
 assert.equal(planningCell({...base,date:"2027-08-12"}).kind,"free");
 assert.equal(planningCell({...base,unitId:"u2"}).kind,"free");
});
test("missing locks, orphan locks, overlaps and foreign locks are never free",()=>{
 for(const patch of [{locks:[]},{bookings:[]},{locks:[{...n,bookingId:"foreign"}]},{bookings:[b,{...b,id:"b2"}]},{locks:[n,{...n,id:"legacy"}]}]){
   assert.equal(planningCell({...base,...patch}).kind,"conflict");
 }
});
test("unknown data and terminal bookings are distinct",()=>{
 assert.equal(planningCell({...base,ready:false}).kind,"unknown");
 assert.equal(planningCell({...base,bookings:[{...b,status:"cancelled"}],locks:[]}).kind,"free");
 assert.equal(planningCell({...base,bookings:[{...b,status:"cancelled"}]}).kind,"conflict");
});
test("planning actions only prefill forms and retain transaction checks",()=>{
 const src=fs.readFileSync(new URL("../src/Admin.jsx",import.meta.url),"utf8");
 const action=src.slice(src.indexOf("function preparePlanningAction"),src.indexOf("const availabilityCalendar"));
 assert.match(action,/setNewBooking/);
 assert.match(action,/setBlockForm/);
 assert.match(action,/plannerBookingsVerified/);
 assert.doesNotMatch(action,/await |runTransaction|updateDoc|setDoc|addDoc/);
 assert.match(src,/id="planner-booking-detail"/);
 assert.match(src,/plannerLocks\.ready/);
});

test("desktop has all-unit quick actions and direct free-cell booking",()=>{
 const src=fs.readFileSync(new URL("../src/Admin.jsx",import.meta.url),"utf8");
 const quick=src.slice(src.indexOf('id="planner-quick-actions"'),src.indexOf('className="pms-planning-desktop'));
 assert.match(quick,/availabilityCalendar.selectedRows.map/);
 assert.match(quick,/row.unit.name/);
 assert.match(quick,/preparePlanningAction\(row.unit,availabilityCalendar.selectedDate,"new"\)/);
 assert.match(quick,/row.kind === "free" && row.unit.active !== false/);
 assert.doesNotMatch(quick,/md:hidden/);
 assert.match(src,/cell.kind === "free" && cell.unit.active !== false\) preparePlanningAction\(cell.unit,row.date,"new"\)/);
 assert.match(src,/preparePlanningAction\(cell.unit,row.date,"block"\)/);
 assert.match(src,/minWidth: 105 \+ availabilityCalendar.units.length \* 140/);
});
