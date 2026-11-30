// Appearance only: the account's purchase ledger decides eligibility on the server.
export const SKINS=Object.freeze(['classic_teal','pink','pink_black','gold','gold_black','blue','blue_black','green','green_black','red','red_black','yellow','yellow_black','cyan','cyan_black','orange','orange_black']);
export function cleanAppearance(value,now=Date.now()){
 if(!value||Object.getPrototypeOf(value)!==Object.prototype||Object.keys(value).sort().join(',')!=='checkedAt,skinId,status,validUntil,version'||value.version!==1||!SKINS.includes(value.skinId)||!['active','grace','expired'].includes(value.status)||!Number.isSafeInteger(value.checkedAt)||value.checkedAt<0||value.checkedAt>now+300000||!Number.isSafeInteger(value.validUntil)||value.validUntil<0)throw Error('Invalid account appearance.');
 if(value.status==='expired'?(value.skinId!=='classic_teal'||value.validUntil!==0):value.validUntil<=value.checkedAt)throw Error('Invalid appearance entitlement.');
 return {...value};
}
export function effectiveAppearance(value,now=Date.now()){
 const a=cleanAppearance(value,now);return a.status!=='expired'&&a.validUntil<=now?{...a,skinId:'classic_teal',status:'expired',validUntil:0}:a;
}
