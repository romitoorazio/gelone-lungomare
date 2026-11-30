import test from "node:test";
import assert from "node:assert/strict";
import {normalizeEmailPolicy,permittedEmail,EMAIL_POLICY_DOC} from "../api/_emailPolicy.mjs";
const db=(data,fail=false)=>({collection:name=>({doc:id=>({get:async()=>{assert.equal(name,"privateSettings");assert.equal(id,EMAIL_POLICY_DOC);if(fail)throw Error("offline");return {exists:!!data,data:()=>data};}})})});
test("approved default choices preserve five notifications and keep cancellation manual",()=>{
 const p=normalizeEmailPolicy();
 assert.deepEqual(p,{staffNewBooking:true,guestRequest:true,guestConfirmation:true,guestPayment:true,staffDailySummary:true,guestCancellation:false});
});
test("each switch is independent and persistent policy controls server sends",async()=>{
 let sent=0;const send=async()=>{sent++;return {sent:true};};
 assert.equal((await permittedEmail(db({staffNewBooking:false}),"staffNewBooking",send)).sent,false);
 assert.equal((await permittedEmail(db({staffNewBooking:false}),"guestRequest",send)).sent,true);
 assert.equal((await permittedEmail(db(null),"guestCancellation",send)).sent,false);
 assert.equal((await permittedEmail(db({guestCancellation:true}),"guestCancellation",send)).sent,true);
 assert.equal(sent,2);
});
test("policy read or delivery failure never throws after a saved booking",async()=>{
 assert.equal((await permittedEmail(db(null,true),"guestRequest",()=>{throw Error("should not send")})).sent,false);
 assert.equal((await permittedEmail(db(null),"guestRequest",()=>{throw Error("provider offline")})).sent,false);
});
