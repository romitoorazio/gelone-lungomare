import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {syncUnitIds,legacySettingsAllowed,validateCalendarEnvelope,syncUnitBatch,channelAuthorized,channelAutomatic,readUnitSyncSettings} from "../api/_syncSafety.mjs";
test("registry includes all units including private/draft, never duplicates",()=>{
 assert.deepEqual(syncUnitIds([{id:"lunarossa1"},{id:"colombo2",active:false}]),["lunarossa1","colombo2"]);
 assert.throws(()=>syncUnitIds([{id:"colombo2"},{id:"colombo2"}]));
 assert.throws(()=>syncUnitIds([{name:"Missing"}]));
 assert.throws(()=>syncUnitIds(null));
 assert.deepEqual(syncUnitIds([]),["lunarossa1"]);
 assert.equal(legacySettingsAllowed("colombo2"),false);
 assert.equal(legacySettingsAllowed("lunarossa1"),true);
});
test("reject HTML and truncated ICS; accept empty complete calendar",()=>{
 for(const data of ["<html>error</html>","BEGIN:VCALENDAR\nBEGIN:VEVENT\nEND:VCALENDAR","BEGIN:VCALENDAR\nEND:VEVENT\nEND:VCALENDAR"])assert.throws(()=>validateCalendarEnvelope(data));
 assert.doesNotThrow(()=>validateCalendarEnvelope("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n"));
});
test("isolated batch continues after failure and caps concurrency",async()=>{
 let active=0,peak=0;
 const results=await syncUnitBatch(["a","b","c","d","e","f"],async id=>{
  active++;peak=Math.max(peak,active);await Promise.resolve();active--;
  if(id==="b")throw Error("feed failure");return {ok:true};
 },3);
 assert.equal(results.length,6);assert.equal(results[1].ok,false);assert.equal(results[5].ok,true);assert.ok(peak<=3);
});
test("cron and sync wire safety helpers and avoid single-unit hardcoding",()=>{
 const cron=fs.readFileSync(new URL("../api/cron-sync-calendars.js",import.meta.url),"utf8");
 const sync=fs.readFileSync(new URL("../api/sync-calendars.js",import.meta.url),"utf8");
 assert.match(cron,/syncUnitBatch\(ids/);
 assert.doesNotMatch(cron,/body: \{ unitId: "lunarossa1" \}/);
 assert.match(sync,/validateCalendarEnvelope\(icsText\)/);
 assert.match(sync,/readUnitSyncSettings\(adminDb,unitId,DEFAULT_UNIT_ID\)/);
 assert.match(sync,/action:"unit_calendar_sync_result"/);
 assert.match(sync,/totals.failedSources\+\+/);
 assert.match(sync,/cancelled: 0/);
});

test("legacy Gelone Booking is preserved; every other channel requires explicit opt-in",()=>{
 assert.equal(channelAuthorized({},"lunarossa1","booking"),true);
 assert.equal(channelAutomatic({},"lunarossa1","booking"),true);
 assert.equal(channelAuthorized({},"lunarossa1","airbnb"),false);
 assert.equal(channelAuthorized({bookingIcalUrl:"https://example.test/ical"},"colombo2","booking"),false);
 assert.equal(channelAutomatic({bookingIcalAuthorized:true},"colombo2","booking"),false);
 assert.equal(channelAutomatic({bookingIcalAuthorized:true,bookingIcalAutomatic:true},"colombo2","booking"),true);
 assert.equal(channelAutomatic({bookingIcalAuthorized:false,bookingIcalAutomatic:true},"lunarossa1","booking"),false);
});
test("private settings lookup cannot fall back to another apartment",async()=>{
 const reads=[];
 const db={collection:()=>({doc:id=>({get:async()=>{reads.push(id);return {exists:id==="pms",data:()=>({bookingIcalUrl:"private"})}}})})};
 assert.deepEqual(await readUnitSyncSettings(db,"colombo2"),{});
 assert.deepEqual(reads,["colombo2"]);
 assert.equal((await readUnitSyncSettings(db,"lunarossa1")).bookingIcalUrl,"private");
});
test("automatic emails respect explicit policy and scheduled summary guard",()=>{
 const read=p=>fs.readFileSync(new URL("../"+p,import.meta.url),"utf8");
 assert.match(read("api/create-booking.js"),/permittedEmail\(adminDb,"staffNewBooking"/);
 assert.match(read("api/create-booking.js"),/permittedEmail\(adminDb,"guestRequest"/);
 assert.match(read("api/stripe-webhook.js"),/permittedEmail\(adminDb,"guestPayment"/);
 assert.match(read("api/send-confirmation-email.js"),/permittedEmail\(adminDb,"guestConfirmation"/);
 assert.match(read("api/send-cancellation-email.js"),/permittedEmail\(getFirebaseAdminDb\(\),"guestCancellation"/);
 assert.doesNotMatch(read("api/cron-sync-calendars.js"),/await sendSyncFailureEmail\(req, failureEntry\)/);
 assert.doesNotMatch(read("scripts/unify-booking-emails.mjs"),/notifyInternal: true/);
 assert.match(read("scripts/enforce-manual-communications.mjs"),/authorizedByCron && .*staffDailySummary/);
 assert.match(read("package.json"),/enforce-manual-communications.mjs && vite build/);
 const cron=read("api/cron-sync-calendars.js");
 if(cron.includes('const shouldSend =')){
   assert.match(cron,/authorizedByAdmin \|\| \(authorizedByCron && .*staffDailySummary/);
   assert.doesNotMatch(cron,/await runScheduledArrivalReminders\(\{ source: "automatic_after_calendar_sync"/);
 }
 assert.equal(JSON.parse(read("vercel.json")).crons.filter(x=>x.path.includes("arrival-reminders")).length,1);
});
test("iCal exports use authorization and unauthorized channels are never served empty calendars",()=>{
 const exp=fs.readFileSync(new URL("../api/_icalExport.js",import.meta.url),"utf8");
 assert.match(exp,/channelAuthorized\(settings,unit.id,target/);
 assert.match(exp,/res.status\(403\).send/);
});
