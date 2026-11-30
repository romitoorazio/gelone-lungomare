import fs from "node:fs";
const file = new URL("../api/cron-sync-calendars.js", import.meta.url);
let source = fs.readFileSync(file,"utf8");
const manual = 'const shouldSend = String(req.query?.send || "") === "1";';
const guarded = 'const shouldSend = authorizedByAdmin && String(req.query?.send || "") === "1";';
if(source.includes(manual))source=source.replace(manual,guarded);
if(!source.includes(guarded))throw Error("Missing admin-only reminder authorization");
const start=source.indexOf("    let arrivalReminderResult = null;");
const end=source.indexOf('    return json(res, 200, {',start);
if(start<0||end<0)throw Error("Automatic reminder block missing");
source=source.slice(0,start)+
'    const arrivalReminderResult = {ok:true,sent:false,message:"Invio esclusivamente manuale."};\n'+
'    const checkoutReminderResult = {ok:true,sent:false,message:"Invio esclusivamente manuale."};\n\n'+source.slice(end);
if(source.includes("await sendSyncFailureEmail(req, failureEntry)"))throw Error("Unexpected automatic sync email");
fs.writeFileSync(file,source,"utf8");
console.log("PMS: scheduled jobs cannot send email; manual summary requires admin authentication.");
