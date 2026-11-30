import test from "node:test";
import assert from "node:assert/strict";
import { canConfirmManualBlock, confirmManualBlock } from "../src/confirm-manual-block.mjs";
const booking={id:"b1",unitId:"lunarossa2",status:"blocked",source:"manual",checkIn:"2027-08-01",checkOut:"2027-08-03",guestName:"Ospite test",totalPrice:200,depositAmount:50,paymentStatus:"unpaid",welcomateStatus:"not_needed"};
function fixture({current=booking,nightOwner="b1",missing=false,guests=2}={}) {
 const writes=[];
 const tx={get:async ref=>ref==="booking"?{exists:()=>true,data:()=>current}:{exists:()=>!missing,data:()=>({bookingId:nightOwner})},
 update:(ref,data)=>writes.push({op:"update",ref,data}),set:(ref,data)=>writes.push({op:"set",ref,data})};
 return {writes,run:()=>confirmManualBlock({tx,bookingRef:"booking",nightRef:x=>x,booking,unitId:"lunarossa2",nights:["2027-08-01","2027-08-02"],guests,auditRef:"audit",actor:"admin",serverTimestamp:()=>42})};
}
test("manual block confirmation preserves dates, amounts and payment; updates all owned locks",async()=>{
 const f=fixture();await f.run();
 assert.equal(f.writes.length,4);
 assert.equal(f.writes[0].data.status,"confirmed_direct");
 assert.equal(f.writes[0].data.welcomateStatus,"to_send");
 for(const key of ["paymentStatus","totalPrice","checkIn","checkOut","depositAmount"])assert.ok(!(key in f.writes[0].data));
 assert.ok(f.writes.slice(1,3).every(x=>x.op==="update"&&x.data.status==="confirmed_direct"));
 assert.equal(f.writes[3].data.action,"manual_block_confirmed");
});
test("foreign or missing locks prevent all writes",async()=>{
 for(const args of [{nightOwner:"other"},{missing:true}]){const f=fixture(args);await assert.rejects(f.run());assert.deepEqual(f.writes,[]);}
});
test("only manual blocks without external key may be converted",()=>{
 assert.ok(canConfirmManualBlock(booking));
 for(const patch of [{externalKey:"ical"},{source:"booking"},{status:"confirmed_direct"}])assert.equal(canConfirmManualBlock({...booking,...patch}),false);
});
test("stale details, invalid guest count, placeholder name prevent conversion",async()=>{
 for(const args of [{current:{...booking,guestName:"changed"}},{current:{...booking,status:"cancelled"}},{guests:0}]){const f=fixture(args);await assert.rejects(f.run());assert.deepEqual(f.writes,[]);}
});
