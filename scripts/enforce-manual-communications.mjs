import fs from "node:fs";
const file = new URL("../api/cron-sync-calendars.js", import.meta.url);
let source = fs.readFileSync(file,"utf8");
const manual = 'const shouldSend = String(req.query?.send || "") === "1";';
const guarded = 'const shouldSend = String(req.query?.send || "") === "1" && (authorizedByAdmin || (authorizedByCron && (await readEmailPolicy(getFirebaseAdminDb()).catch(()=>({}))).staffDailySummary === true));';
if(source.includes(manual))source=source.replace(manual,guarded);
if(!source.includes(guarded))throw Error("Missing authorized reminder policy");
source = 'import { readEmailPolicy } from "./_emailPolicy.mjs";\n'+source;
source=source.replace('const forceSend = String(req.query?.force || "") === "1";','const forceSend = authorizedByAdmin && String(req.query?.force || "") === "1";');
const start=source.indexOf("    let arrivalReminderResult = null;");
const end=source.indexOf('    return json(res, 200, {',start);
if(start<0||end<0)throw Error("Automatic reminder block missing");
source=source.slice(0,start)+
'    const arrivalReminderResult = {ok:true,sent:false,message:"Invio esclusivamente manuale."};\n'+
'    const checkoutReminderResult = {ok:true,sent:false,message:"Invio esclusivamente manuale."};\n\n'+source.slice(end);
if(source.includes("await sendSyncFailureEmail(req, failureEntry)"))throw Error("Unexpected automatic sync email");
fs.writeFileSync(file,source,"utf8");
console.log("PMS: scheduled summary requires owner policy and verified cron secret; manual summary requires admin authentication.");
