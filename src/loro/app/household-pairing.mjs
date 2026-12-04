import {householdOwnDevice} from './household-own-device.mjs';
import {householdReadmission} from './household-readmission.mjs';
import {householdAdultRemoval} from './household-adult-removal.mjs';
import {householdDraftRotation} from './household-draft-rotation.mjs';
import {householdRevocation} from './household-revocation.mjs';
import {prepareExistingCeremony,verifyExistingCeremony} from './household-existing-ceremony.mjs';
import {reviewHouseholdGrant,approveHouseholdGrant,collectHouseholdGrantApproval} from './household-grant-review.mjs';
import {verifyHouseholdOffer} from './household-offer.mjs';
import {prepareHouseholdCeremony} from './household-ceremony.mjs';
import {householdTransfer} from './household-transfer.mjs';
import {prepareHouseholdDelegation,acceptHouseholdDelegation} from './household-delegation.mjs';
import {prepareHouseholdGrant} from './household-grant.mjs';
import {prepareHouseholdInvite} from './household-invite.mjs';
import {exportHouseholdParent,acceptHouseholdParent} from './household-parent.mjs';
import {householdSession} from './household-session.ts';
import {reviewHouseholdInvite,approveHouseholdInvite,collectHouseholdInviteApproval} from './household-approval.mjs';
import {householdAdmissionRule,proposeHouseholdAdmissionRule,reviewHouseholdAdmissionRule,approveHouseholdAdmissionRule,retainHouseholdAdmissionRule} from './household-admission-rule.mjs';
import {checkoutPolicyHead} from '../authority/chain.mjs';

/** Both apps use the current workspace identity and the same signed admission flow. */
export function householdPairing({
  name, sodium, storage, master, provider, store, scope, pin, deviceId, adultId,
  runtime, service, pins, keys, signing, wrapping, signingKey, wrappingPublicKey,
  selection, selectedHousehold, LoroDoc, prepareJoinedSequences, finalizeJoinedSequences, randomUUID = () => crypto.randomUUID(), withCurrent = use => use(), sha256 = undefined, continuity = /** @type {any} */ (undefined)
}) {
  const active = method => (...args) => {
    // Selection can queue behind a concurrent operation. Capture messages
    // before waiting so callers cannot mutate what is verified or signed.
    const input = structuredClone(args);
    return withCurrent(() => method(...input));
  };
  const legacy = method => active((...args)=>{
    if(runtime.authority?.installedSet)throw Error('UNSUPPORTED_VERSION');
    return method(...args);
  });
  const authority = {storage, scope, pin, provider};
  const member = {...authority, adultId, deviceId};
  const cooking = {...member, runtime, service};
  const ruleSource = {...member, runtime, selectedHousehold};
  const preparation = {...member, store, sodium, randomUUID};
  const identity = {version:1, adultId, deviceId, signingKey, wrappingKey:wrappingPublicKey};
  const withSecrets = fn => keys.use(signing.operationId, signing.identity, signingSecret =>
    keys.use(wrapping.operationId, wrapping.identity, wrappingSecret => fn({signingSecret, wrappingSecret})));
  const transfer = householdTransfer({
    ...authority, name, sodium, master, sessionStore:store, deviceId, runtime, service, keys:pins, LoroDoc,
    withSecrets, localKeys:keys, adultId, prepareJoinedSequences, finalizeJoinedSequences
  });
  const revocation=householdRevocation({...preparation,master,runtime,service,signingKey,wrappingPublicKey,withSecrets,LoroDoc,sha256});
  const adultRemoval=householdAdultRemoval({...member,sodium,runtime,service,signingKey,randomUUID,revocation,keys,withSecrets,LoroDoc});
  const draftRotation=householdDraftRotation({...member,sodium,runtime,signingKey,randomUUID,revocation,keys,withSecrets,LoroDoc});
  const readmission=continuity&&householdReadmission({...authority,sodium,runtime,rotation:revocation,withSecrets,
    deviceId,signingKey,wrappingPublicKey,pins,transfer,keys,service,LoroDoc,...continuity});
  const ownDevice=householdOwnDevice({name,sodium,storage,scope,pin,provider,store,pins,identity,runtime,service,keys,master,withSecrets,
    LoroDoc,prepareJoinedSequences,finalizeJoinedSequences,randomUUID});
  const installed = new Set();
  return {
    identity, selection, selectedHousehold,
    adultRemoval:Object.fromEntries(Object.entries(adultRemoval).map(([name,method])=>[name,active(method)])),
    draftRotation:{binding:active(draftRotation.binding),prepare:active(draftRotation.prepare),
      review:active(draftRotation.review),approve:active(draftRotation.approve),publish:active(draftRotation.publish),
      status:active(draftRotation.status),exportFile:active(draftRotation.exportFile),
      reviewFile:active(draftRotation.reviewFile),install:active(draftRotation.install)},
    ownDevice:Object.fromEntries(Object.entries(ownDevice).map(([key,value])=>[key,typeof value!=='function'?value:
      (runtime.authority?.installedSet?.paired&&['history','resume','publish','publishPreparedSet','recoverPreparedSet','installEstablished'].includes(key)||
       runtime.authority?.installedSet&&!runtime.authority.installedSet.paired&&['request','propose','inspect','confirm','accept','resume','history','prepareSet','publishPreparedSet','recoverPreparedSet','prepareEstablishedOffer','verifyEstablishedOffer','installEstablished'].includes(key))?active(value):legacy(value)])),
    readmission:readmission&&Object.fromEntries(Object.entries(readmission).map(([name,method])=>[name,active(method)])),
    revocation:Object.fromEntries(Object.entries(revocation).map(([name,method])=>[name,legacy((first,...args)=>{
      if((first?.proposal??first)?.item?.event?.kind==='recoverDevice')throw Error('INVALID_REVOCATION');
      return method(first,...args);
    })])),
    admissionRule: {
      status: active(() => householdAdmissionRule(member)),
      propose: active(input => proposeHouseholdAdmissionRule({...input, ...preparation, ...ruleSource})),
      review: active(item => reviewHouseholdAdmissionRule({...ruleSource, item})),
      approve: active(input => approveHouseholdAdmissionRule({...input, ...ruleSource})),
      retain: legacy(input => retainHouseholdAdmissionRule({...input, ...ruleSource})),
      checkout: legacy(async input => {
        await runtime.authorize();
        return checkoutPolicyHead({...input, ...member, LoroDoc});
      }),
    },
    transfer:{
      publish:active(transfer.publish),
      seal:active(transfer.seal),
      publishedFiles:active(transfer.publishedFiles),
      installExisting:active(transfer.installExisting),
      completedProof:active(transfer.completedProof),
      async install(input) {
        const result = await active(transfer.install)(input);
        for (const listener of [...installed]) {
          try { void Promise.resolve(listener()).catch(() => {}); }
          catch { /* A failed notification cannot undo an installed household. */ }
        }
        return result;
      }
    },
    onInstalled(listener) {
      installed.add(listener);
      return () => installed.delete(listener);
    },
    prepareExistingCeremony: active(input => prepareExistingCeremony({...input, ...preparation, wrappingPublicKey})),
    verifyExistingCeremony: active(input => verifyExistingCeremony({...input, ...member, sodium, wrappingPublicKey})),
    reviewGrant: active(input => reviewHouseholdGrant({...input, ...cooking})),
    approveGrant: active(input => approveHouseholdGrant({...input, ...cooking})),
    collectGrant: active(input => collectHouseholdGrantApproval({...input, ...cooking})),
    collectInvite: active(input => collectHouseholdInviteApproval({...input, ...member})),
    reviewInvite: active(item => reviewHouseholdInvite({...member, item})),
    approveInvite: active(input => approveHouseholdInvite({...input, ...member})),
    exportParent: active(() => exportHouseholdParent({...authority,runtime})),
    acceptParent: active(async input => {
      const args = structuredClone(input);
      const result = await acceptHouseholdParent({...args, storage, provider});
      await pins.save({version:1, scope:args.bundle.scope, pin:args.confirmedRootPin, head:args.confirmedSelectedHead});
      return result;
    }),
    acceptedParents: active(() => pins.list()),
    prepareDelegation: active(input => prepareHouseholdDelegation({...input, ...member})),
    acceptDelegation: active(input => acceptHouseholdDelegation({...input, ...authority})),
    prepareInvite: active(input => prepareHouseholdInvite({...input, ...preparation})),
    prepareGrant: active(input => prepareHouseholdGrant({...input, ...cooking, store, sodium, randomUUID})),
    prepareCeremony: active(input => prepareHouseholdCeremony({...input, ...preparation, wrappingPublicKey,LoroDoc})),
    verifyOffer: active(input => verifyHouseholdOffer({...input, storage, pins, provider, sodium, identity,LoroDoc})),
    session(input) {
      const session = householdSession({...input, sodium, store, keys, signing, wrapping});
      return Object.fromEntries(Object.entries(session).map(([key, method]) => [key, active(method)]));
    }

  };
}
