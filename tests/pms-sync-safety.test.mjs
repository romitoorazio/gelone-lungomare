import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {syncUnitIds,legacySettingsAllowed,validateCalendarEnvelope,syncUnitBatch} from "../api/_syncSafety.mjs";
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
 assert.match(sync,/legacySettingsAllowed\(unitId, DEFAULT_UNIT_ID\)/);
 assert.match(sync,/action:"unit_calendar_sync_result"/);
 assert.match(sync,/totals.failedSources\+\+/);
 assert.match(sync,/cancelled: 0/);
});
