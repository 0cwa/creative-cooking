import {verifyPublicParent} from '../pairing/household-recipient-proof.mjs';
import {reopenDraftRotationSponsor} from './release-draft-rotation.mjs';
import {verifyRetainedDraftRotationRecipient} from './reopen-draft-rotation.mjs';

/** Resolve the local receipt without exposing its ciphertext or wrapping key. */
export async function resolveDraftRotationReceipt({role,deviceId,...options}) {
 if(role==='sponsor')return reopenDraftRotationSponsor({...options,deviceId});
 if(role!=='recipient')throw Error('INVALID_RECIPIENT');
 const {storage,scope,operationId,pin,provider}=options;
 const saved=await storage.readDraftRotationRecipient(scope.id,operationId);
 if(!saved.ok||!saved.value||saved.value.recipientDeviceId!==deviceId)throw Error('INVALID_RECEIPT');
 const parentStore={readPairingAuthority:async()=>({ok:true,value:saved.value.expected})};
 const selected=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(saved.value.next.authorityState)).events.at(-1);
 const recovery=selected?.rotation?.manifest?.version===8;
 const {state,nodes}=await verifyPublicParent(parentStore,scope,pin,provider,{publicRotation:recovery});
 const recipient=nodes.get(state.activeHead)?.devices.find(device=>device.active&&device.deviceId===deviceId);
 const subject=selected?.event?.subject;
 const adultId=recipient?.adultId??(recovery&&subject?.deviceId===deviceId?subject.owner:null);
 if(!adultId)throw Error('INVALID_RECIPIENT');
 return verifyRetainedDraftRotationRecipient({...options,recipientDeviceId:deviceId,recipientAdultId:adultId});
}
