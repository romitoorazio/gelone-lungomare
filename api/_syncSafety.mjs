export function syncUnitIds(items, defaultId="lunarossa1") {
  if (!Array.isArray(items)) throw new Error("Registro alloggi non valido");
  if (!items.length) return [defaultId];
  const ids = items.map(u=>String(u?.id||"").trim()).filter(id=>/^[a-z0-9_-]{1,40}$/.test(id));
  if (ids.length!==items.length || new Set(ids).size!==ids.length) throw new Error("Registro alloggi con ID mancanti o duplicati");
  return ids;
}
export function legacySettingsAllowed(unitId, defaultId="lunarossa1") {
  return unitId === defaultId;
}
export function validateCalendarEnvelope(text) {
  const lines=String(text||"").trim().replace(/^\uFEFF/,"").split(/\r\n|\n|\r/).map(x=>x.trim().toUpperCase());
  if(lines[0]!=="BEGIN:VCALENDAR"||lines.at(-1)!=="END:VCALENDAR") throw new Error("Feed iCal non valido");
  let open=false;
  for(const line of lines){
    if(line==="BEGIN:VEVENT"){if(open)throw new Error("Evento iCal incompleto");open=true;}
    if(line==="END:VEVENT"){if(!open)throw new Error("Evento iCal incompleto");open=false;}
  }
  if(open)throw new Error("Evento iCal incompleto");
}
export async function syncUnitBatch(ids, run, concurrency=3) {
  const results=new Array(ids.length);
  let cursor=0;
  async function worker(){
    while(cursor<ids.length){
      const index=cursor++;
      const unitId=ids[index];
      try{results[index]={unitId,...await run(unitId)};}
      catch{results[index]={unitId,ok:false,statusCode:500,payload:null};}
    }
  }
  await Promise.all(Array.from({length:Math.min(concurrency,ids.length)},worker));
  return results;
}

/** Preserve the sole existing Booking connection; all other channels are opt-in. */
export function channelAuthorized(settings, unitId, channel, defaultId="lunarossa1") {
  if (!["booking","airbnb"].includes(channel)) return false;
  const value=settings?.[channel+"IcalAuthorized"];
  return typeof value==="boolean" ? value : unitId===defaultId && channel==="booking";
}
export function channelAutomatic(settings,unitId,channel,defaultId="lunarossa1") {
  if (!channelAuthorized(settings,unitId,channel,defaultId)) return false;
  const value=settings?.[channel+"IcalAutomatic"];
  return typeof value==="boolean" ? value : unitId===defaultId && channel==="booking";
}
export async function readUnitSyncSettings(adminDb,unitId,defaultId="lunarossa1"){
  if(unitId===defaultId){
    const legacy=await adminDb.collection("privateSettings").doc("pms").get();
    if(legacy.exists)return legacy.data();
  }
  const specific=await adminDb.collection("privateSettings").doc(unitId).get();
  return specific.exists?specific.data():{};
}
