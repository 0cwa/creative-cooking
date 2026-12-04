// Recovery evidence is not admission. The existing selected authority must separately
// accept an actual recovery-device transition before releasing household keys or votes.
import {domain} from '../authority/validator.mjs';
import {verifyPublicParent} from '../pairing/household-recipient-proof.mjs';
import {guardianWrappingFingerprint} from './recovery.mjs';
const e=new TextEncoder(),hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const bytes=(purpose,x)=>e.encode(JSON.stringify(['creative-cooking/recovery-readmission/v1',purpose,canonical(x)]));
const exact=(x,k)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===k.length&&k.every(y=>Object.hasOwn(x,y));
const id=x=>typeof x==='string'&&x.length>0&&e.encode(x).length<=256;
const unhex=(s,n)=>{if(typeof s!=='string'||!new RegExp(`^[0-9a-f]{${n*2}}$`).test(s))throw Error('INVALID_PROOF');return Uint8Array.from(s.match(/../g),x=>parseInt(x,16))};
const hash=(s,purpose,x)=>hex(s.crypto_generichash(32,bytes(purpose,x)));
function check(c){if(!exact(c,['version','householdId','owner','checkpoint','policyHash','deviceId','signingKey','wrappingKey','continuityKey','recoveryGeneration','nonce'])||c.version!==1||![c.householdId,c.owner,c.checkpoint,c.policyHash,c.deviceId].every(id)||!Number.isSafeInteger(c.recoveryGeneration)||c.recoveryGeneration<0||![c.signingKey,c.wrappingKey,c.continuityKey,c.nonce].every(x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)))throw Error('INVALID_CLAIM')}
export function continuityPublicKey(sodium,credential){const seed=unhex(credential,32);let pair;try{pair=sodium.crypto_sign_seed_keypair(seed);return hex(pair.publicKey)}finally{seed.fill(0);pair?.privateKey.fill(0)}}
export const continuityBindingBytes=binding=>bytes('continuity-binding',binding);
export const continuityBindingHash=(sodium,binding)=>hash(sodium,'continuity-binding-hash',binding);
export function recoveryClaimBytes(claim){check(claim);return bytes('claim',claim)}
export function recoveryConfirmationBytes(claimHash,tokenCommitment,adultId,deviceId){return bytes('confirmation',{claimHash,tokenCommitment,adultId,deviceId})}
export function recoveryPossessionBytes(claimHash,token){return bytes('possession',{claimHash,token})}
/** The verifier durably pins tokenCommitment to the sealed challenge it issues. */
export function issueRecoveryChallenge(sodium,claim){check(claim);const token=sodium.randombytes_buf(32);if(!(token instanceof Uint8Array)||token.length!==32)throw Error('RNG_UNAVAILABLE');try{const claimHash=hash(sodium,'claim-hash',claim),value=hex(token),sealed=sodium.crypto_box_seal(bytes('challenge',{claimHash,token:value}),unhex(claim.wrappingKey,32));return {sealed:hex(sealed),tokenCommitment:hash(sodium,'challenge-token',{claimHash,token:value})}}finally{token.fill(0)}}
/** Persist the independently issued ciphertext before it is sent to the recovered device. */
export async function persistRecoveryChallenge(sodium,recoveryRun,claim){claim=structuredClone(claim);check(claim);const claimHash=hash(sodium,'claim-hash',claim),key=JSON.stringify(['recovery-readmission-challenge',claim.householdId,claimHash]),existing=await recoveryRun(false,tx=>tx.get(key));if(existing){if(!exact(existing,['claimHash','tokenCommitment','sealed'])||existing.claimHash!==claimHash)throw Error('CONFLICT');return existing}const created={claimHash,...issueRecoveryChallenge(sodium,claim)};return recoveryRun(true,async tx=>{const prior=await tx.get(key);if(prior){if(!exact(prior,['claimHash','tokenCommitment','sealed'])||prior.claimHash!==claimHash)throw Error('CONFLICT');return prior}await tx.put(key,created);return created})}
/** The fresh device opens the verifier challenge with its new wrapping private key. */
export function answerRecoveryChallenge(sodium,claim,sealed,wrappingPublic,wrappingSecret,signingSecret){check(claim);if(hex(wrappingPublic)!==claim.wrappingKey||(!(signingSecret instanceof Uint8Array)||signingSecret.length!==64||hex(signingSecret.slice(32))!==claim.signingKey))throw Error('INVALID_KEY');let clear;try{if(typeof sealed!=='string'||sealed.length%2||!/^[0-9a-f]+$/.test(sealed)||sealed.length>16384)throw Error();clear=sodium.crypto_box_seal_open(Uint8Array.from(sealed.match(/../g),x=>parseInt(x,16)),wrappingPublic,wrappingSecret);const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(clear)),claimHash=hash(sodium,'claim-hash',claim);if(!Array.isArray(value)||value.length!==3||value[0]!=='creative-cooking/recovery-readmission/v1'||value[1]!=='challenge'||!exact(value[2],['claimHash','token'])||value[2].claimHash!==claimHash||typeof value[2].token!=='string'||!/^[0-9a-f]{64}$/.test(value[2].token))throw Error();return {token:value[2].token,signature:hex(sodium.crypto_sign_detached(recoveryPossessionBytes(claimHash,value[2].token),signingSecret))}}catch{throw Error('INVALID_PROOF')}finally{clear?.fill(0)}}
/** Proofs are checked against a pinned continuity key and the currently selected authority.
 * The challenge commitment is read from local verifier-issued durable state. */
export async function verifyRecoveryClaim({sodium,storage,scope,pin,provider,claim,continuitySignature,deviceSignature,continuityBinding,continuityBindingSignature,continuityRegistry}){
 claim=structuredClone(claim);check(claim);if(scope?.kind!=='household'||scope.id!==claim.householdId)throw Error('INVALID_CONTEXT');const verified=await verifyPublicParent(storage,scope,pin,provider,{publicRotation:true}),authority={state:verified.state,activeHead:verified.state.activeHead,revision:verified.record.revision},parent=verified.nodes.get(authority.activeHead);if(!parent||claim.checkpoint!==authority.activeHead||claim.policyHash!==parent.policyHash||!parent.roster.includes(claim.owner)||parent.devices.some(x=>x.deviceId===claim.deviceId))throw Error('INVALID_CONTEXT');const registered=await continuityRegistry.current({sodium,storage,scope,pin,provider,owner:claim.owner});if(!registered)throw Error('CONTINUITY_NOT_REGISTERED');const binding=structuredClone(continuityBinding);if(!exact(binding,['version','householdId','owner','checkpoint','signerDevice','generation','continuityKey'])||binding.version!==1||binding.householdId!==scope.id||binding.owner!==claim.owner||binding.continuityKey!==claim.continuityKey||binding.generation!==claim.recoveryGeneration||!id(binding.checkpoint)||!id(binding.signerDevice)||!Number.isSafeInteger(binding.generation)||binding.generation<0||continuityBindingHash(sodium,binding)!==registered.bindingHash||JSON.stringify(canonical(binding))!==JSON.stringify(canonical(registered.binding))||continuityBindingSignature!==registered.bindingSignature)throw Error('INVALID_CONTEXT');const boundParent=verified.nodes.get(binding.checkpoint),boundSigner=boundParent?.devices.find(x=>x.active&&x.deviceId===binding.signerDevice&&x.adultId===binding.owner);if(!boundSigner||!await provider.verify(boundSigner.signingKeyRef,continuityBindingBytes(binding),unhex(continuityBindingSignature,64)))throw Error('INVALID_PROOF');const payload=recoveryClaimBytes(claim);if(!sodium.crypto_sign_verify_detached(unhex(continuitySignature,64),payload,unhex(binding.continuityKey,32))||!sodium.crypto_sign_verify_detached(unhex(deviceSignature,64),payload,unhex(claim.signingKey,32)))throw Error('INVALID_PROOF');
 if(!await recoveryBindingOnAncestry(provider,authority.state.events,claim.checkpoint,binding.checkpoint))throw Error('INVALID_CONTEXT');
 assertFreshRecoveryWrappingKey(sodium,verified.wrappingHistory,parent.head,claim.wrappingKey);
 return {authority,parent,nodes:verified.nodes,wrappingHistory:verified.wrappingHistory,registered,claimHash:recoveryClaimHash(sodium,claim)};
}
export function assertFreshRecoveryWrappingKey(sodium,history,head,wrappingKey,fingerprints=new Map()){
 const candidate=guardianWrappingFingerprint(sodium,unhex(wrappingKey,32));
 fingerprints.set(wrappingKey,candidate);
 for(let edge=history.get(head);edge;edge=history.get(edge.parent)){
  for(const prior of edge.keys){
   if(!fingerprints.has(prior)){
    let fingerprint=null;
    try{fingerprint=guardianWrappingFingerprint(sodium,unhex(prior,32));}
    catch{/* An unusable prior encoding has no decryption capability. */}
    fingerprints.set(prior,fingerprint);
   }
   if(fingerprints.get(prior)===candidate)throw Error('REUSED_WRAPPING_KEY');
  }
 }
}
export async function recoveryBindingOnAncestry(provider,events,head,checkpoint){
 const parents=new Map(await Promise.all(events.map(async ({event})=>[
  hex(await provider.hash(domain('event',event))),event.parentHead
 ])));
 while(head!==checkpoint&&parents.has(head))head=parents.get(head);
 return head===checkpoint;
}
export function verifyRecoveryPossession(sodium,claim,challenge,possession){
 const claimHash=recoveryClaimHash(sodium,claim);
 if(!exact(challenge,['claimHash','tokenCommitment','sealed'])||challenge.claimHash!==claimHash||typeof challenge.tokenCommitment!=='string'||!/^[0-9a-f]{64}$/.test(challenge.tokenCommitment))throw Error('INVALID_CONTEXT');if(!exact(possession,['token','signature'])||typeof possession.token!=='string'||!/^[0-9a-f]{64}$/.test(possession.token)||hash(sodium,'challenge-token',{claimHash,token:possession.token})!==challenge.tokenCommitment||!sodium.crypto_sign_verify_detached(unhex(possession.signature,64),recoveryPossessionBytes(claimHash,possession.token),unhex(claim.signingKey,32)))throw Error('INVALID_PROOF');
}
export async function checkRecoveryReadmission(input){
 const {sodium,storage,recoveryRun,scope,pin,provider}=input;
 const claim=structuredClone(input.claim),confirmations=structuredClone(input.confirmations),possession=structuredClone(input.possession);
 const {authority,parent,registered,claimHash}=await verifyRecoveryClaim({...input,claim});
 const trustedChallenge=await recoveryRun(false,tx=>tx.get(JSON.stringify(['recovery-readmission-challenge',scope.id,claimHash])));if(possession==null){
  if(!trustedChallenge)throw Error('INVALID_CONTEXT');
  return {status:'pending',reason:'POSSESSION_REQUIRED'};
 }
 verifyRecoveryPossession(sodium,claim,trustedChallenge,possession);if(!Array.isArray(confirmations)||confirmations.length>128)throw Error('INVALID_PROOF');const adults=new Set();for(const x of confirmations){if(!exact(x,['adultId','deviceId','signature']))throw Error('INVALID_PROOF');const signer=parent.devices.find(d=>d.active&&d.adultId===x.adultId&&d.deviceId===x.deviceId);if(!signer||!await provider.verify(signer.signingKeyRef,recoveryConfirmationBytes(claimHash,trustedChallenge.tokenCommitment,x.adultId,x.deviceId),unhex(x.signature,64)))throw Error('INVALID_PROOF');adults.add(x.adultId)}const n=parent.roster.length,policy=parent.policy,required=policy.kind==='fixed'?policy.fixedCount:policy.kind==='unanimous'?n:Math.max(1,n-1);const {record}=await verifyPublicParent(storage,scope,pin,provider,{publicRotation:true});if(record.revision!==authority.revision||record.acceptedParent!==authority.activeHead)throw Error('CONFLICT');if(adults.size<required)return {status:'pending',reason:'CONFIRMATION_REQUIRED',confirmations:adults.size,required};return {status:'pending',reason:'ADMISSION_TRANSITION_REQUIRED',confirmations:adults.size,required,bindingHash:registered.bindingHash,bindingGeneration:registered.binding.generation,authorityRevision:authority.revision,authorityHead:authority.activeHead};
}
export const recoveryClaimHash=(sodium,claim)=>hash(sodium,'claim-hash',claim);
