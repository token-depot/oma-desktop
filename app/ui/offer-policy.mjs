import {OFFER_PROFILE} from './offer-request.mjs';
import {walletWhitelistGateForSend} from './engine/oma-core.mjs';

export function offerWhitelist(request,whitelist,now=Date.now()){
 if(request.profile==='oma-krc20-direct-offer-v1'){
  const to=request.stage==='direct_buy'?request.terms.maker:request.terms.recipient;
  const gate=walletWhitelistGateForSend({active:{network:request.network,whitelist},to,nowMs:now});if(!gate.ok)throw Error(gate.error);return;
 }
 if(request.profile!==OFFER_PROFILE||request.stage==='offer_cancel')return;
 const to=request.stage==='offer_buy'?request.terms.maker:'';
 const gate=walletWhitelistGateForSend({active:{network:request.network,whitelist},to,nowMs:now});
 if(!gate.ok)throw Error(request.stage==='offer_buy'?gate.error:'An open offer cannot restrict its buyer to your active recipient whitelist. Use a named-recipient flow.');
}
