import {authorityBytes,snapshotId,verifyAuthority} from '../authority/chain.mjs';
import {domain,removedDevice,validParent} from '../authority/validator.mjs';
import {MAX_AUTHORITY_HISTORY} from '../contracts/pairing.ts';
import sodium from 'libsodium-wrappers';
import {verifyRecoveryProof} from './recovery-proof.mjs';
import {assertFreshRecoveryWrappingKey,recoveryBindingOnAncestry} from '../recovery/readmission.mjs';
import {verifyDraftRotationGrant} from './draft-rotation-grant.mjs';
import {verifyDocuments,requirePublicRecipeHistory} from '../projection/current-document-set.mjs';

const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const same=(a,b)=>hex(authorityBytes(a))===hex(authorityBytes(b));

async function parentContext({record,pin,provider,recovery}) {
 let state;
 try { state=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(record.authorityState)); } catch { throw Error('INVALID_AUTHORITY'); }
 if (!same(record.authorityState,authorityBytes(state)) || record.scope?.kind!=='household' || record.scope.id!==state.root?.householdId ||
  record.acceptedParent!==state.activeHead || record.authorizationSnapshot!==await snapshotId(provider,state) || !Number.isSafeInteger(record.revision) || record.revision<0) throw Error('INVALID_AUTHORITY');
 const verified=await verifyAuthority(state,pin,provider,{publicRotation:recovery});
 return {...verified,parent:verified.nodes.get(state.activeHead)};
}

export function rotationDocumentSetChild(parent,item,head) {
 const subject=item.event.subject;
 const child=structuredClone(parent);
 child.head=head;
 child.devices=child.devices.map(d=>removedDevice(item.event,d)?{...d,active:false}:d);
 if(item.event.kind==='recoverDevice'){
  child.devices.push({adultId:subject.owner,deviceId:subject.deviceId,signingKeyRef:subject.signingKeyRef,active:true});
 }
 child.epochId=subject.newEpochId; child.generation=subject.newGeneration;
 child.runtime.documentId=subject.documentId;
 child.runtime.authorPeers=Object.fromEntries(subject.devices.map(d=>[d.deviceId,d.peerId]));
 child.runtime.acceptedRecipients=subject.devices.map(d=>d.deviceId);
 if(!validParent(child))throw Error('INVALID_SUCCESSOR');
 return child;
}

export async function verifyRecoverySetProof({parent,nodes,state,wrappingHistory,provider,item,recoveryProof,requireQuorum=true}) {
 const {event,approvals}=item;
 await sodium.ready;
 const sender=event.subject.devices.find(d=>d.deviceId===event.authorDeviceId);
 if(event.kind!=='recoverDevice'||sender?.signingKeyRef!==recoveryProof?.senderSigningKey||
    sender?.wrappingKeyRef!==recoveryProof?.senderWrappingKey)throw Error('INVALID_RECOVERY_PROOF');
 await verifyRecoveryProof({sodium,parent,nodes,event,proof:recoveryProof,provider,requireQuorum});
 assertFreshRecoveryWrappingKey(sodium,wrappingHistory,parent.head,event.subject.wrappingKeyRef);
 const votes=rows=>rows.map(({adultId,deviceId})=>[adultId,deviceId]);
 if(!same(votes(approvals),votes(recoveryProof.confirmations))||
    !await recoveryBindingOnAncestry(provider,state.events,parent.head,recoveryProof.binding.checkpoint))throw Error('INVALID_RECOVERY_PROOF');
}

async function expected(options,publicOnly=false,publicReplay=false) {
 const {record,pin,provider,item,grant,manifest,recipientBindings,recoveryProof,documents,LoroDoc}=options;
 const recovery=item?.event?.kind==='recoverDevice';
 const context=await parentContext({record,pin,provider,recovery});
 if(context.state.events.length>=MAX_AUTHORITY_HISTORY||context.state.selections.length>=MAX_AUTHORITY_HISTORY)throw Error('AUTHORITY_HISTORY_FULL');
 const args={...context,pin,provider,item,grant,manifest,recipientBindings,recoveryProof,documents,LoroDoc};
 const checked=await verifyDraftRotationGrant({...args,requireQuorum:true,publicReplay});
 if(recovery)await verifyRecoverySetProof(args);
 if(!publicOnly)await verifyDocuments(args);
 const {parent,state,nodes}=context;
 if(item.event.authorDeviceId!==options.deviceId || !grant.recipients.includes(options.deviceId) || nodes.has(checked.eventHash)) throw Error('INVALID_SUCCESSOR');
 const child=rotationDocumentSetChild(parent,item,checked.eventHash);
 const event=structuredClone({...item,rotation:{grant,manifest,recipientBindings,...(recovery?{recoveryProof}:{})}});
 return {state,parent,child,event,head:checked.eventHash};
}

async function verifySuccessor(options,publicOnly=false) {
 options={...options,...structuredClone({record:options.record,item:options.item,grant:options.grant,manifest:options.manifest,recipientBindings:options.recipientBindings,recoveryProof:options.recoveryProof,documents:options.documents,candidate:options.candidate})};
 const {record,pin,provider,candidate}=options, e=await expected(options,publicOnly);
 const state=structuredClone(e.state), selection=candidate?.state?.selections?.at(-1);
 const body={from:e.parent.head,to:e.head,deviceId:options.deviceId,index:state.selections.length};
 if(!selection || !same(Object.keys(selection).sort(),['deviceId','from','index','signature','to']) ||
  !same({...selection,signature:undefined},{...body,signature:undefined}) || !/^[0-9a-f]{128}$/.test(selection.signature)) throw Error('INVALID_SELECTION');
 const signer=e.parent.devices.find(d=>d.active && d.deviceId===body.deviceId);
 if(!signer || !await provider.verify(signer.signingKeyRef,domain('select-head',{root:pin,householdId:e.parent.householdId,...body}),Uint8Array.from(selection.signature.match(/../g),x=>parseInt(x,16)))) throw Error('INVALID_SELECTION');
 state.events.push(e.event); state.selections.push(selection); state.activeHead=e.head;
 const next={scope:record.scope,revision:record.revision+1,acceptedParent:e.head,authorizationSnapshot:await snapshotId(provider,state),authorityState:authorityBytes(state)};
 if(!same(candidate,{state,record:next,child:e.child})) throw Error('INVALID_SUCCESSOR');
 return {state,record:next,child:e.child};
}

export async function verifyDraftRotationSuccessor(options) {
 return verifySuccessor(options);
}

function checkPublicDraftHistory(state,manifest) {
 // Historical own-device and rotation evidence are not supported in public draft parent proofs.
 // Verified adult invitations follow the existing public-export rules via requirePublicRecipeHistory.
 if(state.events?.some(e=>e.ownDevice || e.rotation)) throw Error('UNSUPPORTED_PUBLIC_HISTORY');
 requirePublicRecipeHistory(state,new Set(manifest?.entries?.map(e=>e.recipeId).filter(id=>id!==null)));
}

/** Verify a public rotation against independently confirmed historical and selected heads.
 * This does not install authority, validate content, or grant access to keys. */
export async function verifyPublicDraftRotationParent({proof,confirmedRootPin,confirmedParentHead,confirmedSelectedHead,provider,allowRecipientHistory=false}) {
 const p=structuredClone(proof);
 if(!p || !same(Object.keys(p).sort(),['item','grant','manifest','parentState','recipientBindings','scope','selectedState','version'].sort()) ||
  p.version!==1 || !p.scope || !same(Object.keys(p.scope).sort(),['id','kind']) || p.scope.kind!=='household' || p.scope.id!==p.parentState?.root?.householdId ||
  typeof confirmedRootPin!=='string' || typeof confirmedParentHead!=='string' || typeof confirmedSelectedHead!=='string' ||
  p.parentState?.activeHead!==confirmedParentHead || p.selectedState?.activeHead!==confirmedSelectedHead) throw Error('INVALID_PUBLIC_PARENT');
 checkPublicDraftHistory(p.parentState,p.manifest);
 const record={scope:p.scope,revision:0,acceptedParent:confirmedParentHead,authorizationSnapshot:await snapshotId(provider,p.parentState),authorityState:authorityBytes(p.parentState)};
 const options={record,pin:confirmedRootPin,provider,item:p.item,grant:p.grant,manifest:p.manifest,recipientBindings:p.recipientBindings,deviceId:p.item?.event?.authorDeviceId};
 const selection=p.selectedState.selections?.at(-1);
 // A surviving recipient may have retained a different signed selection prefix.
 // The quorum-signed manifest still binds the publisher's source snapshot.
 const recipientHistory=allowRecipientHistory&&selection?.deviceId!==options.deviceId;
 const e=await expected(options,true,recipientHistory);
 const body={from:e.parent.head,to:e.head,deviceId:selection?.deviceId,index:e.state.selections.length};
 const signer=e.parent.devices.find(d=>d.active&&d.deviceId===body.deviceId);
 if(!signer||!e.child.runtime.acceptedRecipients.includes(body.deviceId)||
    !same(Object.keys(selection).sort(),['deviceId','from','index','signature','to'])||!same({...selection,signature:undefined},body)||
    !/^[0-9a-f]{128}$/.test(selection.signature)||
    !await provider.verify(signer.signingKeyRef,domain('select-head',{root:confirmedRootPin,householdId:e.parent.householdId,...body}),Uint8Array.from(selection.signature.match(/../g),part=>parseInt(part,16))))throw Error('INVALID_SELECTION');
 const state={...e.state,events:[...e.state.events,e.event],selections:[...e.state.selections,selection],activeHead:e.head};
 if(e.head!==confirmedSelectedHead||!same(state,p.selectedState))throw Error('INVALID_SUCCESSOR');
 const next={scope:p.scope,revision:1,acceptedParent:e.head,authorizationSnapshot:await snapshotId(provider,state),authorityState:authorityBytes(state)};
 return {state,record:next,child:e.child};
}

export async function authorDraftRotationSuccessor(options) {
 options={...options,...structuredClone({record:options.record,item:options.item,grant:options.grant,manifest:options.manifest,recipientBindings:options.recipientBindings,recoveryProof:options.recoveryProof,documents:options.documents})};
 const e=await expected(options), {record,pin,provider,deviceId,signingKey}=options;
 const body={from:e.parent.head,to:e.head,deviceId,index:e.state.selections.length};
 const signature=hex(await provider.sign(signingKey,domain('select-head',{root:pin,householdId:e.parent.householdId,...body})));
 const state=structuredClone(e.state); state.events.push(e.event); state.selections.push({...body,signature}); state.activeHead=e.head;
 const candidate={state,record:{scope:record.scope,revision:record.revision+1,acceptedParent:e.head,authorizationSnapshot:await snapshotId(provider,state),authorityState:authorityBytes(state)},child:e.child};
 return verifyDraftRotationSuccessor({...options,candidate});
}

/** Reconstruct the candidate from the retained authority record, then verify it. */
export async function verifyRetainedDraftRotationSuccessor(options) {
 const e=await expected(options);
 let state;
 try { state=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(options.next.authorityState)); }
 catch { throw Error('INVALID_AUTHORITY'); }
 return verifyDraftRotationSuccessor({...options,candidate:{state,record:options.next,child:e.child}});
}
