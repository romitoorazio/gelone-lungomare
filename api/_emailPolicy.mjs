export const EMAIL_POLICY_DEFAULTS=Object.freeze({
  staffNewBooking:true, guestRequest:true, guestConfirmation:true, guestPayment:true, staffDailySummary:true,
  guestCancellation:false
});
export const EMAIL_POLICY_DOC="email-policy";
export function normalizeEmailPolicy(raw={}){
 return Object.fromEntries(Object.entries(EMAIL_POLICY_DEFAULTS).map(([key,fallback])=>[key,typeof raw?.[key]==="boolean"?raw[key]:fallback]));
}
export async function readEmailPolicy(db){
 const snap=await db.collection("privateSettings").doc(EMAIL_POLICY_DOC).get();
 return normalizeEmailPolicy(snap.exists?snap.data():{});
}
export async function permittedEmail(db,key,send){
 try {
  if(!(await readEmailPolicy(db))[key])return {sent:false,reason:"Invio automatico disabilitato dal gestore."};
  return await send();
 }catch {
  return {sent:false,reason:"Invio non riuscito o autorizzazione non verificabile."};
 }
}
