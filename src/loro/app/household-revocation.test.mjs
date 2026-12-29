import {decodeDraftRotationRelease} from '../pairing/draft-rotation-wire.mjs';
import {adultRemovalWorkspaceAccess} from './adult-removal-access.mjs';
import {encodeAdultRemovalRelease,decodeAdultRemovalRelease,adultRemovalReleaseSize,MAX_ADULT_REMOVAL_FILE} from '../pairing/adult-removal-wire.mjs';
import {readOnlyPairing} from './read-only-services.mjs';
import {householdPairing} from './household-pairing.mjs';
import {openWorkspaceHouseholdRuntime,resolveOriginalHousehold} from './workspace-household-runtime.mjs';
import {resolveAdultRemovalReceipt} from '../compromise/resolve-adult-removal.mjs';
import {reopenAdultRemovalRecipient} from '../compromise/reopen-adult-removal.mjs';
import {installAdultRemovalRelease} from '../compromise/install-adult-removal.mjs';
import {adultRemovalKeySlot} from '../compromise/publish-adult-removal-set.mjs';
import {withOpenedAdultRemovalRelease} from '../compromise/open-adult-removal.mjs';
import {releaseAdultRemoval} from '../compromise/release-adult-removal.mjs';
import {authorAdultRemovalSuccessor,verifyAdultRemovalSuccessor} from '../compromise/adult-removal-successor.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import sodium from 'libsodium-wrappers';
import {LoroDoc,decodeImportBlobMeta} from 'loro-crdt/nodejs';
import {openSQLiteStorage} from '../storage/sqlite.ts';
import {OfflineRuntime} from '../engine/runtime.mjs';
import {candidateCodec} from '../crypto/candidate.mjs';
import {resolveAdultRemovalRuntimeAuthority,authorityBytes,snapshotId,checkoutPolicyHead, initializeAuthority,policyId,readAuthority,resolveRuntimeAuthority,rootPin,verifyAuthority} from '../authority/chain.mjs';
import {domain} from '../authority/validator.mjs';
import {MAX_AUTHORITY_HISTORY} from '../contracts/pairing.ts';
import {approveHouseholdAdmissionRule, proposeHouseholdAdmissionRule, retainHouseholdAdmissionRule, reviewHouseholdAdmissionRule} from './household-admission-rule.mjs';
import {householdCompromise} from './household-compromise.mjs';
import {householdReadmission} from './household-readmission.mjs';
import {householdTransfer} from './household-transfer.mjs';
import {exportHouseholdParent,acceptHouseholdParent} from './household-parent.mjs';
import {continuityBindingBytes,continuityBindingHash,continuityPublicKey,recoveryClaimBytes,recoveryClaimHash} from '../recovery/readmission.mjs';
import {householdRevocation} from './household-revocation.mjs';
import {digest,verifySignature} from '../compromise/revocation.mjs';
import {publishAdultRemovalDocumentSet} from '../compromise/publish-adult-removal-set.mjs';
import {projectCooking} from '../domain/app-projection.mjs';
import {localProvider} from './local-provider.mjs';
import {commitCookingBatchWithPolicy,importCookingWithPolicy} from '../disclosure/cooking.mjs';
import {disclosureService} from '../disclosure/service.mjs';
import {prepareAdultRemovalDocumentSet,verifyAdultRemovalDocumentSet} from '../projection/current-document-set.mjs';
import {verifyPublicParent} from '../pairing/household-recipient-proof.mjs';
import {verifyAdultRemovalGrant} from '../compromise/adult-removal-grant.mjs';
import {sealAdultRemovalFile,withOpenedAdultRemovalFile} from '../pairing/adult-removal-file.mjs';
import {openDeviceCopy,sealDeviceCopy} from '../pairing/personal-copy.mjs';

await sodium.ready;
const scope={id:'rotation-home',kind:'household'};
const at='2026-01-01T00:00:00Z';
const pairedIds=['alpha','beta','gamma'];
const keyIdentity=(deviceId,epochId)=>({version:1,deviceId,epochId,scope,purpose:'data'});
const signerIdentity=deviceId=>({version:1,deviceId,epochId:'signer',scope:{id:deviceId,kind:'personal'},purpose:'device-signing'});
const wrapperIdentity=deviceId=>({...signerIdentity(deviceId),epochId:'wrapper',purpose:'device-wrapping'});
const rawKey=sodium.randombytes_buf(32);
const apply=(runtime,deviceSequence,kind,id,data,dependencyEffectIds=[])=>commitCookingBatchWithPolicy({
 runtime,service:runtime.disclosure,operationId:id,items:[{deviceSequence,
  command:{version:1,kind,commandId:id,effectId:id,data,dependencyEffectIds}}]
});
const withCurrent=use=>use(0);
const bind=state=>({
 transaction(fn){
  const records=new Map(state);
  const value=fn({get:k=>structuredClone(records.get(k)),put:(k,v)=>records.set(k,structuredClone(v))});
  for(const [k,v] of records)state.set(k,v);
  return value;
 }
});

async function withRotationFixture({owners,policy,guest},run){
 const base=join(homedir(),'agent-scratch','creative-cooking','routed-adult-removal');
 await mkdir(base,{recursive:true});
 const directory=await mkdtemp(join(base,'sqlite-'));
 const participants=[];
 try{
  for(const [deviceId,adultId] of Object.entries(guest?{...owners,[guest]:guest}:owners)){
   const path=join(directory,deviceId+'.sqlite'), states=new Map();
   let database,storage,secret;
   const master={
    async provision(){secret=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);},
    async wrap(_id,value,additionalData){
     const iv=crypto.getRandomValues(new Uint8Array(12));
     return new Uint8Array([...iv,...new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData},secret,value))]);
    },
    async unwrap(_id,value,additionalData){
     return new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:value.slice(0,12),additionalData},secret,value.slice(12)));
    }
   };
   const participant={deviceId,adultId,fault:null,close:()=>database?.close(),rows:()=>database.prepare('SELECT * FROM loro_records ORDER BY key').all()};
   participant.replaceRow=(key,value)=>database.prepare('UPDATE loro_records SET value=? WHERE key=?').run(value,key);
   participant.deleteRow=key=>database.prepare('DELETE FROM loro_records WHERE key=?').run(key);
   participant.insertRow=(key,value)=>database.prepare('INSERT INTO loro_records VALUES (?,?)').run(key,value);
   participants.push(participant);
   participant.open=()=>{
    database=new DatabaseSync(path);
    storage=openSQLiteStorage({executeSync(q,args=[]){
     const statement=database.prepare(q);
     return {rows:q.startsWith('SELECT')?statement.all(...args):(statement.run(...args),[])};
    }}, boundary=>participant.fault?.(boundary));
    participant.storage=storage;
   };
   participant.open();
   const keys=()=>storage.localKeys(master,sodium);
   await keys().provision('device-master');
   const signing={operationId:'signing',identity:signerIdentity(deviceId)};
   const wrapping={operationId:'wrapping',identity:wrapperIdentity(deviceId)};
   const signingKey=sodium.to_hex((await keys().generate(signing.operationId,signing.identity)).publicKey);
   const wrappingPublicKey=sodium.to_hex((await keys().generate(wrapping.operationId,wrapping.identity)).publicKey);
   const oldKey=await keys().preparePairedDataKey('initial-key',keyIdentity(deviceId,'old-epoch'),rawKey);
   // Initialize fixture keys through the same SQLite key transaction as runtime setup.
   const {installLocalKey}=await import('../storage/local-keys.ts');
   const {openSQLiteTransaction}=await import('../storage/sqlite.ts');
   const tx=openSQLiteTransaction({executeSync(q,args=[]){
    const statement=database.prepare(q);
    return {rows:q.startsWith('SELECT')?statement.all(...args):(statement.run(...args),[])};
   }});
   if(deviceId!==guest)await tx(true,runner=>installLocalKey(runner,oldKey.record,oldKey.catalog));
   participant.signingKey=signingKey;
   participant.keys=keys;
   participant.provider=localProvider(sodium,{
    use:(...args)=>keys().use(...args)
   },{signing:{...signing,publicKey:signingKey},content:(epoch,use)=>keys().useIdentity(keyIdentity(deviceId,epoch),use)});
   const withSecrets=use=>keys().use(signing.operationId,signing.identity,signingSecret=>
    keys().use(wrapping.operationId,wrapping.identity,wrappingSecret=>use({signingSecret,wrappingSecret})));
   participant.master=master;
   participant.signing=signing;
   participant.wrapping=wrapping;
   participant.withWrapping=use=>withSecrets(({wrappingSecret})=>use(wrappingSecret));
   participant.readmission=(pin,{confirmed,credential,generation=1,recoveryImport,personalScopeId,personalPin,
    prepareJoinedSequences=async()=>{},finalizeJoinedSequences=async()=>({sequences:{close(){}}})}={})=>{
    const {provider,runtime,service:rotation={}}=participant;
    const pins={list:async()=>confirmed?[confirmed]:[]};
    const transfer=householdTransfer({storage,scope,pin,provider,deviceId,master,sodium,LoroDoc,withSecrets,keys:pins,localKeys:keys(),adultId,
     prepareJoinedSequences,finalizeJoinedSequences});
    return householdReadmission({storage,scope,pin,provider,sodium,runtime,rotation,deviceId,signingKey,wrappingPublicKey,withSecrets,
     run:storage.recoveryTransaction,transfer,pins,keys:keys(),LoroDoc,personalScopeId,personalPin,
     recoveryImport:recoveryImport??{useContinuity:use=>use({owner:'gamma',generation},credential)}});
   };
   participant.configureRecovery=async (pin,mounted)=>{
    const {provider}=participant;
    const service=householdRevocation({storage,scope,pin,provider,sodium,master,runtime:mounted,deviceId,adultId,
     signingKey,wrappingPublicKey,store:bind(states),withSecrets,LoroDoc,randomUUID:()=>crypto.randomUUID()});
    Object.assign(participant,{runtime:mounted,service});
   };
   participant.configure=async pin=>{
    const provider=participant.provider;
    const auth=await resolveRuntimeAuthority(storage,scope,pin,provider,deviceId);
    const runtime=new OfflineRuntime({storage,LoroDoc,decodeImportBlobMeta,scope:auth.scope,codec:candidateCodec(provider),
     keyRef:auth.scope.epochId,authority:{rootPin:pin,provider,selectionIndex:auth.selectionIndex}});
    runtime.disclosure=disclosureService({storage,scope,rootPin:pin,provider,deviceId});
    participant.makePairing=mounted=>householdPairing({name:'fixture',sodium,storage,master,provider,store:bind(states),scope,pin,deviceId,adultId,
     runtime:mounted,service:runtime.disclosure,pins:{list:async()=>[]},keys:keys(),signing,wrapping,signingKey,wrappingPublicKey,
     selection:{},selectedHousehold:false,LoroDoc,randomUUID:()=>crypto.randomUUID(),withCurrent});
    participant.pairing=participant.makePairing(runtime);
    Object.assign(participant,{runtime,service:householdRevocation({
     storage,scope,pin,provider,sodium,master,runtime,deviceId,adultId,signingKey,wrappingPublicKey,store:bind(states),
     withSecrets,LoroDoc,randomUUID:()=>crypto.randomUUID()
    }),compromise:householdCompromise({runtime,withCurrent})});
   };
  }
  const roster=[...new Set(Object.values(owners))].sort(), devices=Object.keys(owners).sort();
  const root={householdId:scope.id,head:'',generation:1,epochId:'old-epoch',roster,policy,policyHash:await policyId(participants[0].provider,policy),
   devices:participants.filter(p=>p.deviceId!==guest).map(({deviceId,adultId,signingKey})=>({adultId,deviceId,signingKeyRef:signingKey,active:true})),
   runtime:{documentId:'old-cooking',authorPeers:Object.fromEntries(devices.map((id,index)=>[id,String(index+1)])),acceptedRecipients:devices}};
  const pin=root.head=await rootPin(participants[0].provider,root);
  for(const participant of participants.filter(p=>p.deviceId!==guest)){
   await initializeAuthority(participant.storage,root,pin,participant.provider);
   await participant.configure(pin);
  }
  await run(participants,root,pin);
 }finally{
  for(const p of participants)p.close();
  await rm(directory,{recursive:true,force:true});
 }
}

async function selectionHistoryAtLimit(participant,record,pin){
 const state=JSON.parse(new TextDecoder().decode(record.authorityState));
 while(state.selections.length<MAX_AUTHORITY_HISTORY){
  const choice={from:state.activeHead,to:state.activeHead,deviceId:participant.deviceId,index:state.selections.length};
  const signature=await participant.provider.sign(participant.signingKey,domain('select-head',{root:pin,householdId:scope.id,...choice}));
  state.selections.push({...choice,signature:sodium.to_hex(signature)});
 }
 return {...record,revision:record.revision+1,authorityState:authorityBytes(state),authorizationSnapshot:await snapshotId(participant.provider,state)};
}

test('SQLite revocation verifies source and votes, rolls back, reopens the bound key and preserves old evidence',async()=>{
 await withRotationFixture({
  owners:Object.fromEntries(pairedIds.map(id=>[id,id])),policy:{kind:'fixed',fixedCount:2}
 },async([a,b,c],root,pin)=>{
  // Beta has a locally accepted inactive sibling and a different selection
  // prefix. Installing the rotation must keep that branch and its old work.
  const member=p=>({storage:p.storage,scope,pin,provider:p.provider,deviceId:p.deviceId,adultId:p.deviceId});
  const sibling=await proposeHouseholdAdmissionRule({...member(b),store:bind(new Map()),runtime:b.runtime,
   policy:{kind:'unanimous',fixedCount:null},expectedHead:pin,explicit:true,randomUUID:()=>crypto.randomUUID()});
  const {eventHash:siblingHead}=await reviewHouseholdAdmissionRule({...member(b),item:sibling});
  const vote=(p,item)=>approveHouseholdAdmissionRule({...member(p),item,confirmedEventHash:siblingHead,explicit:true});
  const signedSibling=await vote(b,(await vote(a,sibling)).item);
  await retainHouseholdAdmissionRule({...member(b),item:signedSibling.item,confirmedEventHash:siblingHead,explicit:true});
  const checkout=async targetHead=>{
   const current=await readAuthority(b.storage,scope,pin,b.provider);
   await checkoutPolicyHead({...member(b),LoroDoc,expectedHead:current.activeHead,expectedRevision:current.revision,targetHead,explicit:true});
   await b.configure(pin);
  };
  await checkout(siblingHead);
  await apply(b.runtime,1,'pantry-create','sibling-edit',{itemId:'s',name:'Sibling cardamom',preference:3,author:'beta',at});
  await checkout(pin);
  const siblingDocument=JSON.stringify(['document',scope.id,`policy-${siblingHead}`]);
  const siblingBefore=b.rows().find(row=>row.key===siblingDocument);
  assert.ok(siblingBefore);
  await apply(a.runtime,1,'shopping-list-create','market',{listId:'l',cycleId:'cycle',name:'Market',at});
  const item=await apply(a.runtime,2,'shopping-item-create','carrot',{listId:'l',cycleId:'cycle',itemId:'item',name:'Carrots',checked:false,
   recipeId:null,ingredientId:null,displayQuantity:'2.5',displayUnit:'kg',author:'alpha',at},['market']);
  assert.equal(item.outcome.state,'saved');
  const late=await apply(c.runtime,1,'pantry-create','suspect',{itemId:'p',name:'Late thyme',preference:3,author:'gamma',at});
  assert.equal(late.outcome.state,'saved');
  const oldObject=(await c.storage.listOutboundObjects(scope.id)).value[0];
  const {confirmation}=await a.compromise.open();
  const saveDraft=async()=>{
   const report=await a.compromise.prepare(confirmation,'gamma');
   const id=await a.compromise.sign(report,{kind:'checkpoint'});
   const view=await a.compromise.inspect(confirmation,id);
   await a.compromise.saveCleanDraft(view,view.rows.filter(v=>v.effectId!=='later').map(v=>v.effectId));
   return id;
  };
  let reviewId=await saveDraft();
  const remaining=await b.service.binding(), excluded=await c.service.binding();
  await assert.rejects(a.service.prepare({reviewId,bindings:[remaining,excluded],explicit:true}),/INVALID_RECIPIENT/);
  const prepare=()=>a.service.prepare({reviewId,bindings:[remaining],explicit:true});
  const approve=(participant,{proposal,confirmation})=>participant.service.approve({proposal:structuredClone(proposal),confirmed:confirmation,explicit:true});
  const confirm=({proposal,confirmation})=>({proposal,confirmed:confirmation,explicit:true});
  const firstVote=await approve(a,await prepare());
  await assert.rejects(a.service.publish(confirm(firstVote)),/QUORUM_REQUIRED/);
  await assert.rejects(approve(a,firstVote),/APPROVAL_UNAVAILABLE/);
  const stale=await approve(b,firstVote);
  await apply(a.runtime,3,'shopping-list-create','later',{listId:'later',cycleId:'later-cycle',name:'Later list in original only',at});
  const advancedSource=a.rows();
  await assert.rejects(a.service.publish(confirm(stale)),/SOURCE_CHANGED/);
  await assert.rejects(prepare(),/SOURCE_CHANGED/);
  assert.deepEqual(a.rows(),advancedSource);
  reviewId=await saveDraft();

  const approved=await approve(b,await approve(a,await prepare()));
  const {newEpochId, documentId}=approved.proposal.item.event.subject;
  const publication=approved.proposal.item.event.proposalId;
  const normalPublish=a.storage.publishProjection.bind(a.storage);
  const recordKey=JSON.stringify(['compromise-frozen-original',scope.id,reviewId]);
  const savedOriginal=a.rows().find(row=>row.key===recordKey);
  a.storage.publishProjection=async (...args)=>{
   const changed=JSON.parse(savedOriginal.value);
   changed.checkpoint.__storageBytes.push(99);
   a.replaceRow(recordKey,JSON.stringify(changed));
   return normalPublish(...args);
  };
  const beforeGuard=a.rows();
  await assert.rejects(a.service.publish(confirm(approved)),/CONFLICT/);
  a.replaceRow(recordKey,savedOriginal.value);
  assert.deepEqual(a.rows(),beforeGuard);
  a.storage.publishProjection=normalPublish;
  const beforeA=a.rows(), beforeB=b.rows();
  a.fault=()=>{
   if(a.rows().some(row=>JSON.parse(row.key)[0]==='projection-publication'))throw Error('injected publisher fault');
  };
  await assert.rejects(a.service.publish(confirm(approved)),/IO/);
  a.close();
  a.fault=null;
  a.open();
  await a.configure(pin);
  assert.deepEqual(a.rows(),beforeA);
  assert.equal((await a.service.publish(confirm(approved))).acceptedHead,approved.eventHash);
  const advanced=a.rows();
  assert.equal((await a.service.publish(confirm(approved))).replayed,true);
  assert.deepEqual(a.rows(),advanced);
  const file=await a.service.seal({operationId:publication,recipientDevice:'beta'});
  assert.deepEqual(await a.service.seal({operationId:publication,recipientDevice:'beta'}),file);
  await assert.rejects(a.service.seal({operationId:publication,recipientDevice:'gamma'}),/INVALID_RECIPIENT/);

  const beforeC=c.rows();
  await c.service.retain(confirm(approved));
  assert.equal((await c.service.status()).head,pin);
  assert.equal((await c.service.status()).branches[0].selected,false);
  await assert.rejects(c.service.install({...confirm(approved),bytes:file}),/INVALID_FILE/);
  assert.deepEqual(c.rows(),beforeC);
  await assert.rejects(c.keys().useIdentity(keyIdentity('gamma',newEpochId),()=>{}),/NOT_FOUND/);
  b.fault=()=>{
   if(b.rows().some(row=>JSON.parse(row.key)[0]==='recipient-admission'))throw Error('injected recipient fault');
  };
  const install=()=>b.service.install({...confirm(approved),bytes:file});
  await assert.rejects(install(),/IO/);
  b.close();
  b.fault=null;
  b.open();
  await b.configure(pin);
  assert.deepEqual(b.rows(),beforeB);
  assert.equal((await install()).acceptedHead,approved.eventHash);
  assert.equal((await b.service.status()).reopen,approved.eventHash);
  const installed=b.rows();
  assert.equal((await install()).replayed,true);
  const rollingFile=await b.keys().use('wrapping',wrapperIdentity('beta'),async secret=>{
   const publicKey=sodium.crypto_scalarmult_base(secret);
   const plain=sodium.crypto_box_seal_open(file,publicKey,secret);
   try{
    const transport=JSON.parse(new TextDecoder().decode(plain));
    const selection=transport.publication.selection;
    const {from,to,deviceId}=selection, index=selection.index+1;
    selection.index=index;
    selection.signature=sodium.to_hex(await a.provider.sign(a.signingKey,
     domain('select-head',{root:pin,householdId:scope.id,from,to,deviceId,index})));
    return sodium.crypto_box_seal(new TextEncoder().encode(JSON.stringify(transport)),publicKey);
   }finally{plain.fill(0);}
  });
  await assert.rejects(b.service.install({...confirm(approved),bytes:rollingFile}),/CONFLICT/);
  assert.deepEqual(b.rows(),installed);

  for(const p of [a,b]){
   p.close();p.open();
   await p.configure(pin);
   assert.equal(p.runtime.scope.documentId,documentId);
   assert.equal(p.runtime.scope.epochId,newEpochId);
   assert.equal(p.runtime.scope.acceptedAuthors.includes('gamma'),false);
   assert.deepEqual(projectCooking((await p.runtime.document()).doc).shopping.items.map(({name,displayQuantity,displayUnit})=>
    ({name,displayQuantity,displayUnit})),[{name:'Carrots',displayQuantity:'2.5',displayUnit:'kg'}]);
   assert.deepEqual((await readAuthority(p.storage,scope,pin,p.provider)).state.events.at(-1).rotation.grant.recipients,['alpha','beta']);
  }
  assert.deepEqual(b.rows().find(row=>row.key===siblingDocument),siblingBefore);
  assert.deepEqual((await b.service.inspectBranch(siblingHead)).pantry,['Sibling cardamom']);
  assert.ok((await readAuthority(b.storage,scope,pin,b.provider)).heads.includes(siblingHead));
  const keyA=await a.keys().useIdentity(keyIdentity('alpha',newEpochId),secret=>new Uint8Array(secret));
  const keyB=await b.keys().useIdentity(keyIdentity('beta',newEpochId),secret=>new Uint8Array(secret));
  assert.deepEqual(keyA,keyB);
  assert.notDeepEqual(keyA,rawKey);
  keyA.fill(0);keyB.fill(0);
  const held=await a.service.holdLateEvidence(oldObject.bytes);
  assert.equal((await a.service.holdLateEvidence(oldObject.bytes)).replayed,true);
  assert.equal((await a.service.inspectLate(held.objectId)).command.data.name,'Late thyme');
  const afterHold=a.rows();
  const attempted=await a.runtime.recoverInbox();
  assert.ok(attempted.find(result=>result.itemId===held.objectId)?.error);
  assert.deepEqual(a.rows(),afterHold);
  assert.equal(projectCooking((await a.runtime.document()).doc).pantry.length,0);
  const oldA=(await a.storage.reopenDocument(scope.id,root.runtime.documentId)).value;
  const doc=new LoroDoc();doc.import(oldA.bytes);
  assert.ok(projectCooking(doc).shopping.lists.some(({name})=>name==='Later list in original only'));

  // The frozen parent rule still applies on the next rotation. Only the last
  // eligible recipient receives the newly generated key, with no remote packet.
  const followup=await a.compromise.open();
  const nextReport=await a.compromise.prepare(followup.confirmation,'beta');
  const nextReview=await a.compromise.sign(nextReport,{kind:'checkpoint'});
  await a.compromise.saveCleanDraft(await a.compromise.inspect(followup.confirmation,nextReview),[]);
  const next=await approve(b,await approve(a,await a.service.prepare({reviewId:nextReview,bindings:[],explicit:true})));
  assert.deepEqual(next.proposal.grant.recipients,['alpha']);
  assert.deepEqual(next.proposal.grant.packageRefs,[]);
  const nextResult=await a.service.publish(confirm(next));
  assert.equal(nextResult.acceptedHead,next.eventHash);
  await a.configure(pin);
  assert.deepEqual(a.runtime.scope.acceptedAuthors,['alpha']);
  assert.equal((await a.service.status()).published.recipients.length,0);
  assert.equal(projectCooking((await a.runtime.document()).doc).shopping.items[0].displayQuantity,'2.5');
  await assert.rejects(c.keys().useIdentity(keyIdentity('gamma',a.runtime.scope.epochId),()=>{}),/NOT_FOUND/);
  await assert.rejects(b.keys().useIdentity(keyIdentity('beta',a.runtime.scope.epochId),()=>{}),/NOT_FOUND/);

 });
});

const confirm=({proposal,confirmation})=>({proposal,confirmed:confirmation,explicit:true});
const approve=(participant,reviewed)=>participant.service.approve(structuredClone(confirm(reviewed)));
const reopen=async(participant,pin)=>{
 participant.close();
 participant.open();
 await participant.configure(pin);
};
const houseState=async(participant,pin)=>{
 const current=await readAuthority(participant.storage,scope,pin,participant.provider);
 return (await verifyAuthority(current.state,pin,participant.provider)).nodes.get(current.activeHead);
};

test('recipe-set removal controls are available only for supported workspaces',()=>{
 assert.equal(adultRemovalWorkspaceAccess({readOnly:false,installedSet:null}),'mutable');
 assert.equal(adultRemovalWorkspaceAccess({readOnly:false,installedSet:{operationId:'installed-v5'}}),'mutable');
 assert.equal(adultRemovalWorkspaceAccess({readOnly:false,installedSet:{paired:{}}}),null);
 assert.equal(adultRemovalWorkspaceAccess({readOnly:true,adultRemoval:{role:'recipient'}}),null);
 assert.equal(adultRemovalWorkspaceAccess({readOnly:true,adultRemoval:{role:'sponsor'}}),'sponsor');
 assert.equal(adultRemovalWorkspaceAccess({readOnly:true}),null);
});

test('adult removal facade publishes, releases and installs one confirmed complete set',async()=>{
 await withRotationFixture({owners:{a:'alpha',b:'beta',b2:'beta',c:'gamma'},policy:{kind:'fixed',fixedCount:2}},async([a,b,b2],_root,pin)=>{
  await apply(a.runtime,1,'pantry-create','facade-pantry',{itemId:'leek',name:'Leek',preference:3,author:a.deviceId,at});
  const recipe=await a.runtime.forRecipe('facade-soup');recipe.disclosure=a.runtime.disclosure;
  await apply(recipe,2,'recipe-create','facade-recipe',{recipe:{id:'facade-soup',title:'Soup',portions:2,ingredients:[],steps:[],stepIds:[]},author:a.deviceId,at});
  const binding=await b.pairing.adultRemoval.binding(),status=await a.pairing.adultRemoval.status();
  assert.equal(status.head,a.runtime.scope.branchHead);assert(status.targets.some(target=>target.adultId==='gamma'));
  const draft=await a.pairing.adultRemoval.prepare({targetAdultId:'gamma',bindings:[binding,await b2.pairing.adultRemoval.binding()],explicit:true});
  const first=await a.pairing.adultRemoval.approve({proposal:draft.proposal,confirmed:draft.confirmation,explicit:true});
  const localRecord=(await b.storage.readPairingAuthority(scope)).value;
  const localHistory=JSON.parse(new TextDecoder().decode(localRecord.authorityState));
  const localChoice={from:localHistory.activeHead,to:localHistory.activeHead,deviceId:b.deviceId,index:localHistory.selections.length};
  localChoice.signature=sodium.to_hex(await b.provider.sign(b.signingKey,domain('select-head',{root:pin,householdId:scope.id,...localChoice})));
  localHistory.selections.push(localChoice);
  const alternate={...localRecord,revision:localRecord.revision+1,authorizationSnapshot:await snapshotId(b.provider,localHistory),authorityState:authorityBytes(localHistory)};
  assert.equal((await b.storage.compareAndSwapPairingAuthority({expectedRevision:localRecord.revision,record:alternate})).ok,true);
  await b.configure(pin);
  const reviewedParent=await b.pairing.adultRemoval.review({proposal:first.proposal,publisherParent:draft.publisherParent});
  assert.equal(reviewedParent.confirmation,first.confirmation);
  const wrongParent=structuredClone(draft.publisherParent);wrongParent.authorizationSnapshot='0'.repeat(64);
  await assert.rejects(()=>b.pairing.adultRemoval.review({proposal:first.proposal,publisherParent:wrongParent}));
  const approved=await b.pairing.adultRemoval.approve({proposal:first.proposal,publisherParent:draft.publisherParent,confirmed:first.confirmation,explicit:true});
  let recipientReview=await b.pairing.adultRemoval.review({proposal:approved.proposal,publisherParent:draft.publisherParent});
  assert.equal(recipientReview.complete,true);
  await assert.rejects(()=>a.pairing.adultRemoval.publish({proposal:approved.proposal,confirmed:'wrong',explicit:true}),/REVIEW_CHANGED/);
  const commit=a.storage.commitAdultRemovalPublication.bind(a.storage);
  a.storage.commitAdultRemovalPublication=async(...args)=>{const result=await commit(...args);assert.equal(result.ok,true);throw Error('response lost');};
  let published;
  try{published=await a.pairing.adultRemoval.publish({proposal:approved.proposal,confirmed:approved.confirmation,explicit:true});}
  finally{a.storage.commitAdultRemovalPublication=commit;}
  assert.deepEqual(published,{head:approved.eventHash,operationId:approved.proposal.item.event.proposalId});
  assert.deepEqual(await a.pairing.adultRemoval.publish({proposal:approved.proposal,confirmed:approved.confirmation,explicit:true}),published);
  const changed=structuredClone(approved.proposal);changed.grant.signatures[0].signature='0'.repeat(128);
  await assert.rejects(()=>a.pairing.adultRemoval.publish({proposal:changed,confirmed:approved.confirmation,explicit:true}));
  const release=await a.pairing.adultRemoval.exportFile({operationId:published.operationId,recipientDeviceId:b.deviceId});
  recipientReview=await b.pairing.adultRemoval.reviewFile({release});
  assert.equal(recipientReview.sourceRevision,alternate.revision);
  await assert.rejects(()=>b2.pairing.adultRemoval.reviewFile({release}),/INVALID_RECIPIENT/);
  const fullRecipient=await selectionHistoryAtLimit(b,alternate,pin);
  await assert.rejects(()=>withOpenedAdultRemovalRelease({scope,pin,provider:b.provider,sodium,LoroDoc,release,
   storage:{readPairingAuthority:async()=>({ok:true,value:fullRecipient})},recipientDeviceId:b.deviceId,
   confirmedHead:recipientReview.eventHash,confirmedGrantHash:recipientReview.grantHash,expectedRevision:fullRecipient.revision},
  ()=>assert.fail('An exhausted history cannot yield an installation')),/AUTHORITY_HISTORY_FULL/);
  const wrongPublisher=structuredClone(release.publisherRecord);wrongPublisher.authorizationSnapshot='0'.repeat(64);
  await assert.rejects(()=>b.pairing.adultRemoval.review({proposal:release.proposal,publisherRecord:wrongPublisher}));
  const frame=encodeAdultRemovalRelease(release),decoded=decodeAdultRemovalRelease(frame);
  assert.throws(()=>decodeDraftRotationRelease(frame));
  const disguised=frame.slice();disguised[2]=0x44;assert.throws(()=>decodeDraftRotationRelease(disguised));
  assert.deepEqual(decoded,release);assert.equal(adultRemovalReleaseSize(release),frame.length);
  const sourceRows=a.rows(),receiverRows=b.rows();
  const lengthView=new DataView(frame.buffer,frame.byteOffset,frame.byteLength),headerLength=lengthView.getUint32(5,false);
  const header=new TextDecoder().decode(frame.subarray(21,21+headerLength));
  const replaceHeader=headerBytes=>{
   const out=new Uint8Array(frame.length-headerLength+headerBytes.length),view=new DataView(out.buffer);
   out.set(frame.subarray(0,21));view.setUint32(5,headerBytes.length,false);out.set(headerBytes,21);out.set(frame.subarray(21+headerLength),21+headerBytes.length);return out;
  };
  const duplicate=new TextEncoder().encode('{"revision":0,'+header.slice(1));
  const invalidUtf8=frame.slice();invalidUtf8[21]=255;
  const wrongMagic=frame.slice();wrongMagic[0]^=1;
  const wrongVersion=frame.slice();wrongVersion[4]++;
  const wrongLength=frame.slice();new DataView(wrongLength.buffer).setUint32(9,0xffffffff,false);
  const trailing=new Uint8Array(frame.length+1);trailing.set(frame);
  const malformedProof=frame.slice();malformedProof[21+headerLength+lengthView.getUint32(9,false)]=255;
  for(const input of [new Uint8Array(),wrongMagic,wrongVersion,wrongLength,trailing,invalidUtf8,malformedProof,replaceHeader(duplicate),frame.subarray(0,frame.length-1),new Uint8Array(MAX_ADULT_REMOVAL_FILE+1)])assert.throws(()=>decodeAdultRemovalRelease(input));
  const extra={...release,unexpected:true};assert.throws(()=>encodeAdultRemovalRelease(extra));
  const mismatch=structuredClone(release);mismatch.proposal.item.event.proposalId='other';assert.throws(()=>encodeAdultRemovalRelease(mismatch));
  const duplicateProof=structuredClone(release),proofText=new TextDecoder().decode(duplicateProof.proof);
  duplicateProof.proof=new TextEncoder().encode(proofText.replace('{"body":','{"body":null,"body":'));
  assert.throws(()=>encodeAdultRemovalRelease(duplicateProof));
  const duplicateState=structuredClone(release),stateText=new TextDecoder().decode(duplicateState.publisherRecord.authorityState);
  duplicateState.publisherRecord.authorityState=new TextEncoder().encode('{"activeHead":"wrong",'+stateText.slice(1));
  assert.throws(()=>encodeAdultRemovalRelease(duplicateState));
  const wrongScope=structuredClone(release);wrongScope.publisherRecord.scope.id='wrong';assert.throws(()=>encodeAdultRemovalRelease(wrongScope));
  const forged=structuredClone(release),unsigned=JSON.parse(new TextDecoder().decode(forged.proof))[2];
  unsigned.signature='0'.repeat(128);forged.proof=domain('adult-removal-publication-v1',unsigned);
  const structurallyDecoded=decodeAdultRemovalRelease(encodeAdultRemovalRelease(forged));
  await assert.rejects(()=>b.pairing.adultRemoval.install({release:structurallyDecoded,confirmed:recipientReview.confirmation,sourceRevision:recipientReview.sourceRevision,explicit:true}));

  const overflow=structuredClone(release),wireState=JSON.parse(new TextDecoder().decode(overflow.publisherRecord.authorityState));
  wireState.padding='x'.repeat(1024*1024-overflow.publisherRecord.authorityState.length-100);
  overflow.publisherRecord.authorityState=authorityBytes(wireState);
  const proofBody=JSON.parse(new TextDecoder().decode(overflow.proof))[2];
  proofBody.body.documents.push({padding:'x'.repeat(8*1024*1024-overflow.proof.length-100)});
  overflow.proof=domain('adult-removal-publication-v1',proofBody);overflow.bytes=new Uint8Array(7*1024*1024);
  assert.throws(()=>adultRemovalReleaseSize(overflow),/TOO_LARGE/);
  assert.deepEqual(a.rows(),sourceRows);assert.deepEqual(b.rows(),receiverRows);

  await assert.rejects(()=>a.pairing.adultRemoval.exportFile({operationId:published.operationId,recipientDeviceId:'c'}));
  await assert.rejects(()=>b.pairing.adultRemoval.install({release,confirmed:'wrong',sourceRevision:recipientReview.sourceRevision,explicit:true}),/REVIEW_CHANGED/);
  await assert.rejects(()=>b.pairing.adultRemoval.install({release,confirmed:recipientReview.confirmation,sourceRevision:recipientReview.sourceRevision+1,explicit:true}),/REVIEW_CHANGED/);
  const install={release:decoded,confirmed:recipientReview.confirmation,sourceRevision:recipientReview.sourceRevision,explicit:true};
  assert.deepEqual(await b.pairing.adultRemoval.install(install),{head:published.head});
  const rows=b.rows();assert.deepEqual(await b.pairing.adultRemoval.install(install),{head:published.head});assert.deepEqual(b.rows(),rows);
  const bad=structuredClone(release);bad.bytes[0]^=1;
  await assert.rejects(()=>b.pairing.adultRemoval.install({...install,release:bad}));assert.deepEqual(b.rows(),rows);
  a.close();a.open();
  const discovered=await resolveOriginalHousehold({storage:a.storage,scope,pin,provider:a.provider,deviceId:a.deviceId,sodium,LoroDoc,paired:{keys:a.keys()}});
  const mounted=await openWorkspaceHouseholdRuntime({storage:a.storage,resolved:discovered.resolved,adultRemoval:discovered.adultRemoval,pin,provider:a.provider,sodium,keys:a.keys(),signing:{operationId:'signing',identity:signerIdentity(a.deviceId),publicKey:a.signingKey},LoroDoc,decodeImportBlobMeta});
  const readonly=readOnlyPairing(a.makePairing(mounted),discovered.adultRemoval);
  const readonlyRows=a.rows();
  assert.equal((await readonly.adultRemoval.status()).head,published.head);
  assert.deepEqual(await readonly.adultRemoval.exportFile({operationId:published.operationId,recipientDeviceId:b.deviceId}),release);
  await assert.rejects(()=>readonly.adultRemoval.exportFile({operationId:'wrong',recipientDeviceId:b.deviceId}));
  await assert.rejects(()=>readonly.adultRemoval.publish({proposal:approved.proposal,confirmed:approved.confirmation,explicit:true}),/READ_ONLY_WORKSPACE/);
  await assert.rejects(()=>readonly.revocation.status(),/READ_ONLY_WORKSPACE/);
  const blocked=readOnlyPairing(a.makePairing(mounted),{role:'recipient'});
  await assert.rejects(()=>blocked.adultRemoval.status(),/READ_ONLY_WORKSPACE/);
  await assert.rejects(()=>blocked.adultRemoval.exportFile({operationId:published.operationId,recipientDeviceId:b.deviceId}),/READ_ONLY_WORKSPACE/);
  assert.deepEqual(a.rows(),readonlyRows);
 });
});

test('adult removal complete-set proposal binds its signed head and projected documents',async()=>{
 await withRotationFixture({owners:{a:'alpha',b:'beta',c:'gamma',tablet:'gamma'},policy:{kind:'fixed',fixedCount:2}},async([a,b],root,pin)=>{
  const ordinary=await resolveOriginalHousehold({storage:a.storage,scope,pin,provider:a.provider,deviceId:a.deviceId,sodium,LoroDoc,paired:{keys:a.keys()}});
  assert.equal(ordinary.resolved.scope.branchHead,root.head);assert.equal(ordinary.adultRemoval,undefined);
  const recipe=await a.runtime.forRecipe('soup');
  recipe.disclosure=a.runtime.disclosure;
  await apply(recipe,1,'recipe-create','soup-create',{recipe:{id:'soup',title:'Soup',portions:2,ingredients:[],steps:[],stepIds:[]},author:a.deviceId,at});
  const originalRows=a.rows(),publicDraft=await a.pairing.adultRemoval.prepare({targetAdultId:'gamma',bindings:[await b.service.binding()],explicit:true});
  assert.equal(publicDraft.complete,false);assert.equal(publicDraft.excludedAdultId,'gamma');
  assert.deepEqual(publicDraft.excludedDevices.sort(),['c','tablet']);
  assert(!JSON.stringify(publicDraft.proposal).includes('Soup'));
  assert(!JSON.stringify(publicDraft.proposal).includes('snapshot\"'));
  const reviewed=await b.pairing.adultRemoval.review({proposal:publicDraft.proposal});
  assert.equal(reviewed.confirmation,publicDraft.confirmation);
  await assert.rejects(()=>a.pairing.adultRemoval.approve({proposal:publicDraft.proposal,confirmed:'wrong',explicit:true}),/REVIEW_CHANGED/);
  const approvedA=await a.pairing.adultRemoval.approve({proposal:publicDraft.proposal,confirmed:publicDraft.confirmation,explicit:true});
  await assert.rejects(()=>a.pairing.adultRemoval.approve({proposal:approvedA.proposal,confirmed:approvedA.confirmation,explicit:true}),/ALREADY_APPROVED/);
  const approvedB=await b.pairing.adultRemoval.approve({proposal:approvedA.proposal,confirmed:approvedA.confirmation,explicit:true});
  assert.equal(approvedB.complete,true);assert.equal(approvedB.approvals,2);
  const parentProof=await verifyPublicParent(a.storage,scope,pin,a.provider);
  assert.equal((await verifyAdultRemovalGrant({provider:a.provider,pin,parent:parentProof.nodes.get(parentProof.state.activeHead),nodes:parentProof.nodes,state:parentProof.state,...approvedB.proposal})).complete,true);
  assert.deepEqual(a.rows(),originalRows);
  const authorityRow=originalRows.find(row=>row.key===JSON.stringify(['pairing-authority','household',scope.id]));
  const originalSign=a.provider.sign;let changedDuringVote=false;
  a.provider.sign=async(...args)=>{
   const signed=await originalSign(...args);
   if(!changedDuringVote){const changed=JSON.parse(authorityRow.value);changed.revision++;a.replaceRow(authorityRow.key,JSON.stringify(changed));changedDuringVote=true;}
   return signed;
  };
  try{await assert.rejects(()=>a.pairing.adultRemoval.approve({proposal:publicDraft.proposal,confirmed:publicDraft.confirmation,explicit:true}),/STALE_AUTHORITY/);}
  finally{a.provider.sign=originalSign;a.replaceRow(authorityRow.key,authorityRow.value);}
  assert.deepEqual(a.rows(),originalRows);
  for(const restricted of [{adultRemoval:{}},{activatedPolicy:{}},{returnedPolicy:{}},{installedSet:{paired:{}}}]){
   const prior=a.runtime.authority;a.runtime.authority={...prior,...restricted};
   try{await assert.rejects(()=>a.pairing.adultRemoval.review({proposal:publicDraft.proposal}),/UNSUPPORTED_VERSION/);}
   finally{a.runtime.authority=prior;}
  }
  const draft=await a.service.prepare({targetAdultId:'gamma',bindings:[await b.service.binding()],explicit:true});
  let allocation=0;
  const prepared=await prepareAdultRemovalDocumentSet({runtime:a.runtime,service:a.runtime.disclosure,item:draft.proposal.item,
   allocateSeed:()=>({seedId:`11111111-1111-4111-8111-${String(++allocation).padStart(12,'0')}`,peerId:String(900+allocation)})});
  assert.deepEqual(prepared.manifest.entries.map(entry=>entry.recipeId),[null,'soup']);
  const {state,nodes}=await verifyPublicParent(a.storage,scope,pin,a.provider);
  const options={pin,parent:nodes.get(state.activeHead),nodes,state,provider:a.provider,item:draft.proposal.item,
   manifest:prepared.manifest,documents:prepared.documents,LoroDoc};
  assert.equal((await verifyAdultRemovalDocumentSet(options)).eventHash,prepared.eventHash);
  const badHead=structuredClone(options.manifest); badHead.removalEventHash='0'.repeat(64);
  await assert.rejects(()=>verifyAdultRemovalDocumentSet({...options,manifest:badHead}),/INVALID_DOCUMENT_SET/);
  const badEvent=structuredClone(options.item); badEvent.event.proposalId='different-proposal';
  await assert.rejects(()=>verifyAdultRemovalDocumentSet({...options,item:badEvent}),/INVALID_PROOF/);
  const oldFormat=structuredClone(options.manifest); oldFormat.version=5;
  await assert.rejects(()=>verifyAdultRemovalDocumentSet({...options,manifest:oldFormat}),/INVALID_DOCUMENT_SET/);
  const missing=structuredClone(options.manifest); missing.entries.pop();
  await assert.rejects(()=>verifyAdultRemovalDocumentSet({...options,manifest:missing}),/INVALID_DOCUMENT_SET/);
  const swapped=structuredClone(options.manifest); swapped.entries.reverse();
  await assert.rejects(()=>verifyAdultRemovalDocumentSet({...options,manifest:swapped}),/INVALID_DOCUMENT_SET/);
  const altered=structuredClone(options.documents); altered[1].seed.snapshot[0]^=1;
  await assert.rejects(()=>verifyAdultRemovalDocumentSet({...options,documents:altered}),/INVALID_DOCUMENT_SET/);
  const subject=options.item.event.subject;
  assert.deepEqual(subject.devices.map(device=>device.deviceId),['a','b']);
  const grant={version:3,householdId:root.householdId,parentHead:root.head,eventHash:prepared.eventHash,
   newEpochId:subject.newEpochId,newGeneration:subject.newGeneration,documentId:subject.documentId,
   manifestHash:prepared.manifestHash,recipients:['a','b'],packageRefs:['package-a','package-b'],
   contentClasses:['pantry','recipe','shopping'],disclosure:'current-state-only',signatures:[]};
  const publicOptions={pin,parent:options.parent,nodes,state,provider:a.provider,item:structuredClone(options.item),
   manifest:prepared.manifest,grant,recipientBindings:draft.proposal.recipientBindings};
  assert.equal((await verifyAdultRemovalGrant({...publicOptions,requireQuorum:false})).complete,false);
  await assert.rejects(()=>verifyAdultRemovalGrant(publicOptions),/QUORUM_REQUIRED/);
  const body=Object.fromEntries(Object.entries(grant).filter(([key])=>key!=='signatures'));
  for(const participant of [a,b]){
   const voter={adultId:participant.adultId,deviceId:participant.deviceId};
   const approval={version:1,householdId:root.householdId,eventHash:prepared.eventHash,parentHead:root.head,
    policyHash:root.policyHash,generation:root.generation,epochId:root.epochId,...voter};
   const sign=async(purpose,value)=>sodium.to_hex(await participant.provider.sign(participant.signingKey,domain(purpose,value)));
   publicOptions.item.approvals.push({...approval,signature:await sign('approval-signature',approval)});
   grant.signatures.push({...voter,signature:await sign('adult-removal-set-grant-vote-v3',{grant:body,...voter})});
  }
  assert.equal((await verifyAdultRemovalGrant(publicOptions)).complete,true);
  const record=(await a.storage.readPairingAuthority(scope)).value, original=structuredClone(record);
  const successorOptions={...publicOptions,record,documents:prepared.documents,LoroDoc,deviceId:'a',signingKey:a.signingKey};
  const fullSponsor=await selectionHistoryAtLimit(a,record,pin);
  await assert.rejects(()=>authorAdultRemovalSuccessor({...successorOptions,record:fullSponsor}),/AUTHORITY_HISTORY_FULL/);
  const candidate=await authorAdultRemovalSuccessor(successorOptions);
  assert.deepEqual(record,original);
  assert.deepEqual(candidate.child.roster,['alpha','beta']);
  assert.deepEqual(candidate.child.runtime.acceptedRecipients,['a','b']);
  assert(candidate.child.devices.filter(d=>['c','tablet'].includes(d.deviceId)).every(d=>!d.active));
  await assert.rejects(()=>verifyAuthority(candidate.state,pin,a.provider));
  const changedSelection=structuredClone(candidate); changedSelection.state.selections.at(-1).to=pin;
  await assert.rejects(()=>verifyAdultRemovalSuccessor({...successorOptions,candidate:changedSelection}));
  const oldParent=structuredClone(record); oldParent.acceptedParent='old';
  await assert.rejects(()=>verifyAdultRemovalSuccessor({...successorOptions,record:oldParent,candidate}));
  const changedGrant=structuredClone(grant); changedGrant.packageRefs[0]='changed';
  await assert.rejects(()=>verifyAdultRemovalSuccessor({...successorOptions,grant:changedGrant,candidate}));
  const unapproved=structuredClone(candidate); unapproved.state.events.push(structuredClone(unapproved.state.events.at(-1)));
  await assert.rejects(()=>verifyAdultRemovalSuccessor({...successorOptions,candidate:unapproved}));
  const codecOptions={...publicOptions,sodium,LoroDoc,documents:prepared.documents,recipientId:'b'};
  const dataKeys=prepared.documents.map(()=>sodium.randombytes_buf(32));
  let publicationFile;
  await a.keys().useIdentity(signerIdentity('a'),async signingSecret=>{
   const file=await sealAdultRemovalFile({...codecOptions,keys:dataKeys,signingSecret});
   publicationFile=file;
   await b.keys().useIdentity(wrapperIdentity('b'),async wrappingSecret=>{
    await withOpenedAdultRemovalFile({...codecOptions,file,wrappingSecret},({keys,documents})=>{
     assert.deepEqual(keys,dataKeys); assert.deepEqual(documents,prepared.documents);
    });
    await assert.rejects(()=>withOpenedAdultRemovalFile({...codecOptions,file,wrappingSecret,recipientId:'a'},()=>{}),/INVALID_RECIPIENT/);
    await assert.rejects(()=>withOpenedAdultRemovalFile({...codecOptions,file,wrappingSecret,recipientId:'c'},()=>{}),/INVALID_RECIPIENT/);
    const checked=await verifyAdultRemovalGrant(publicOptions), bindings=publicOptions.recipientBindings;
    const sender=options.parent.devices.find(d=>d.deviceId==='a'), recipient=options.parent.devices.find(d=>d.deviceId==='b');
    const hash=await digest(a.provider,'adult-removal-file-binding-v1',{scope:options.parent.householdId,pin,parentHead:options.parent.head,
     manifestHash:checked.manifestHash,grantHash:checked.grantHash,successorHead:checked.eventHash,sender:'a',senderSigningKey:sender.signingKeyRef,
     senderWrappingKey:bindings[0].wrappingKey,recipient:'b',recipientSigningKey:recipient.signingKeyRef,recipientWrappingKey:bindings[1].wrappingKey,packageRef:grant.packageRefs[1]});
    const participant={wrappingPublicKey:sodium.from_hex(bindings[1].wrappingKey)};
    const contents=openDeviceCopy(sodium,'adult-removal-document-set-file-v1',file,hash,{initiator:{signingPublicKey:sodium.from_hex(sender.signingKeyRef)},responder:participant},wrappingSecret);
    contents.packets.reverse();
    const swappedFile=sealDeviceCopy(sodium,'adult-removal-document-set-file-v1',hash,participant,signingSecret,contents);
    await assert.rejects(()=>withOpenedAdultRemovalFile({...codecOptions,file:swappedFile,wrappingSecret},()=>{}),/INVALID_PROOF/);
    const corrupt=file.slice(); corrupt[corrupt.length-1]^=1;
    await assert.rejects(()=>withOpenedAdultRemovalFile({...codecOptions,file:corrupt,wrappingSecret},()=>{}));
    await assert.rejects(()=>withOpenedAdultRemovalFile({...codecOptions,file,wrappingSecret:sodium.crypto_box_keypair().privateKey},()=>{}));
   });
  });
  const documents=[];
  for(const [index,entry] of prepared.manifest.entries.entries()){
   const {recipeId,sourceDocumentId,sourceRevision,documentId}=entry;
   const identity=keyIdentity(a.deviceId,index===0?subject.newEpochId:`${subject.newEpochId}-${index}`);
   const localKey=await a.keys().preparePairedDataKey(`removal-key-${index}`,identity,dataKeys[index]);
   documents.push({recipeId,sourceDocumentId,sourceRevision,documentId,bytes:prepared.documents[index].seed.snapshot,localKey});
  }
  const publication={version:1,operationId:publicOptions.item.event.proposalId,sponsorDeviceId:a.deviceId,
   manifestHash:prepared.manifestHash,proof:domain('adult-removal-publication-v1',{
    item:publicOptions.item,grant,manifest:prepared.manifest,recipientBindings:publicOptions.recipientBindings,
    documents:prepared.documents.map(({documentId,seed:{snapshot,...seed},policyBundle})=>({documentId,seed,policyBundle}))}),
   expected:record,next:candidate.record,documents,files:[{recipientDeviceId:b.deviceId,bytes:publicationFile}]};
  const readPublication=()=>a.storage.readAdultRemovalPublication(scope.id,publication.operationId);
  const commit=()=>a.storage.commitAdultRemovalPublication(publication,prepared.source);
  const before=a.rows();
  for(const boundary of ['adult-removal-keys','adult-removal-files']){
   a.fault=point=>{if(point===boundary)throw Error('rotation interrupted');};
   try {assert.equal((await commit()).ok,false);}
   finally {a.fault=null;}
   assert.deepEqual(a.rows(),before);
   assert.deepEqual(await readPublication(),{ok:true,value:null});
  }
  for(const [key,change] of [
   [JSON.stringify(['document',scope.id,documents[1].sourceDocumentId]),row=>{row.revision++;}],
   [JSON.stringify(['pairing-authority','household',scope.id]),row=>{row.authorizationSnapshot='changed';}]
  ]){
   const original=before.find(row=>row.key===key).value, changed=JSON.parse(original);
   change(changed);a.replaceRow(key,JSON.stringify(changed));
   try {
    const untouched=a.rows();
    assert.equal((await commit()).error.code,'CONFLICT');
    assert.deepEqual(a.rows(),untouched);
   } finally {a.replaceRow(key,original);}
  }
  const confirmed=await verifyAdultRemovalGrant(publicOptions);
  const publish=confirmation=>publishAdultRemovalDocumentSet({
   runtime:a.runtime,service:a.runtime.disclosure,keys:a.keys(),sodium,signingKey:a.signingKey,
   withSigningSecret:fn=>a.keys().useIdentity(signerIdentity(a.deviceId),fn),
   proposal:{item:publicOptions.item,grant,manifest:prepared.manifest,recipientBindings:publicOptions.recipientBindings},
   confirmation:{eventHash:confirmed.eventHash,grantHash:confirmed.grantHash,explicit:true,...confirmation}
  });
  await assert.rejects(()=>publish({grantHash:'wrong'}),/REVIEW_CHANGED/);
  const sourceKey=JSON.stringify(['document',scope.id,documents[1].sourceDocumentId]);
  const originalSource=before.find(row=>row.key===sourceKey).value, alteredSource=JSON.parse(originalSource);
  alteredSource.revision++;a.replaceRow(sourceKey,JSON.stringify(alteredSource));
  try {await assert.rejects(()=>publish(),/SOURCE_CHANGED/);}
  finally {a.replaceRow(sourceKey,originalSource);}
  a.fault=point=>{if(point==='adult-removal-files')throw Error('rotation interrupted');};
  try {await assert.rejects(()=>publish(),/IO/);}
  finally {a.fault=null;}
  assert.deepEqual(a.rows(),before);
  assert.deepEqual(await publish(),{operationId:publication.operationId,head:publication.next.acceptedParent});
  a.close();a.open();
  const retained=await readPublication();
  assert.equal(retained.ok,true,retained.error?.code);
  assert.deepEqual(retained.value.next,publication.next);
  const {body:publishedProof,signature:publisherSignature}=JSON.parse(new TextDecoder().decode(retained.value.proof))[2];
  assert.equal(await verifySignature(a.provider,a.signingKey,'adult-removal-publication-v1',publishedProof,publisherSignature),true);
  assert.deepEqual((await a.storage.readPairingAuthority(scope)).value,publication.next);
  const saved=new Map(a.rows().map(({key,value})=>[key,value]));
  for(const row of before)if(row.key!==JSON.stringify(['pairing-authority','household',scope.id]))assert.equal(saved.get(row.key),row.value);
  const releaseOptions={storage:a.storage,scope,operationId:publication.operationId,pin,provider:a.provider,sodium,LoroDoc:a.runtime.LoroDoc,keys:a.keys(),recipientDeviceId:b.deviceId};
  const releaseRows=a.rows();
  const released=await releaseAdultRemoval(releaseOptions);
  assert.deepEqual(released.bytes,retained.value.files[0].bytes);
  assert.deepEqual(a.rows(),releaseRows);
  await assert.rejects(()=>releaseAdultRemoval({...releaseOptions,recipientDeviceId:a.deviceId}),/INVALID_RECIPIENT/);
  await assert.rejects(()=>releaseAdultRemoval({...releaseOptions,recipientDeviceId:'c'}),/INVALID_RECIPIENT/);
  for(const mutate of [
   receipt=>{const envelope=JSON.parse(new TextDecoder().decode(receipt.proof));envelope[2].signature='0'.repeat(128);receipt.proof=domain('adult-removal-publication-v1',envelope[2]);},
   receipt=>{receipt.documents[0].localKey.record.wrapped=new Uint8Array();},
   receipt=>{receipt.files[0].bytes[0]^=1;}
  ]){
   const receipt=structuredClone(retained.value);mutate(receipt);
   const storage={readAdultRemovalPublication:async()=>({ok:true,value:receipt}),readPairingAuthority:(...args)=>a.storage.readPairingAuthority(...args)};
   await assert.rejects(()=>releaseAdultRemoval({...releaseOptions,storage}));
   assert.deepEqual(a.rows(),releaseRows);
  }
  const localBefore=b.rows();
  await b.keys().useIdentity(wrapperIdentity(b.deviceId),async wrappingSecret=>{
   const opener={storage:b.storage,scope,pin,provider:b.provider,sodium,LoroDoc,release:released,recipientDeviceId:b.deviceId,wrappingSecret,
    signSelection:bytes=>b.provider.sign(b.signingKey,bytes),confirmedHead:confirmed.eventHash,confirmedGrantHash:confirmed.grantHash,expectedRevision:record.revision};
   let selection;
   await withOpenedAdultRemovalRelease(opener,async opened=>{
    selection=structuredClone(opened.selection);
    assert.equal(opened.record.acceptedParent,confirmed.eventHash);
    assert.equal(opened.selection.deviceId,b.deviceId);
    for(const [i,d] of retained.value.documents.entries())await a.keys().use(d.localKey.record.operationId,d.localKey.record.identity,key=>assert.deepEqual(key,opened.keys[i]));
   });
   await withOpenedAdultRemovalRelease({...opener,localSelection:selection,signSelection:undefined},opened=>assert.deepEqual(opened.selection,selection));
   const localRecord=(await b.storage.readPairingAuthority(scope)).value;
   const different=JSON.parse(new TextDecoder().decode(localRecord.authorityState));
   const extra={from:different.activeHead,to:different.activeHead,deviceId:b.deviceId,index:different.selections.length};
   extra.signature=sodium.to_hex(await b.provider.sign(b.signingKey,domain('select-head',{root:pin,householdId:scope.id,...extra})));
   different.selections.push(extra);
   const differentRecord={...localRecord,revision:localRecord.revision+1,authorizationSnapshot:await snapshotId(b.provider,different),authorityState:authorityBytes(different)};
   const alternateStorage={readPairingAuthority:async()=>({ok:true,value:structuredClone(differentRecord)})};
   await withOpenedAdultRemovalRelease({...opener,storage:alternateStorage,expectedRevision:differentRecord.revision},opened=>{
    const next=JSON.parse(new TextDecoder().decode(opened.record.authorityState));
    assert.deepEqual(next.selections.slice(0,-1),different.selections);
    assert.equal(opened.selection.index,different.selections.length);
   });

   await assert.rejects(()=>withOpenedAdultRemovalRelease({...opener,pin:'wrong'},()=>{}));
   await assert.rejects(()=>withOpenedAdultRemovalRelease({...opener,recipientDeviceId:'c'},()=>{}));
   await assert.rejects(()=>withOpenedAdultRemovalRelease({...opener,confirmedHead:'wrong'},()=>{}));
   await assert.rejects(()=>withOpenedAdultRemovalRelease({...opener,confirmedGrantHash:'wrong'},()=>{}));
   let reads=0; const racingStorage={readPairingAuthority:async()=>({ok:true,value:++reads===1?localRecord:differentRecord})};
   await assert.rejects(()=>withOpenedAdultRemovalRelease({...opener,storage:racingStorage},()=>{throw Error('unexpected callback')}),/STALE_AUTHORITY/);
   await assert.rejects(()=>withOpenedAdultRemovalRelease({...opener,expectedRevision:record.revision+1},()=>{}));
   const changed=structuredClone(released), state=JSON.parse(new TextDecoder().decode(changed.publisherRecord.authorityState));
   state.selections.at(-1).signature='0'.repeat(128); changed.publisherRecord.authorityState=authorityBytes(state);
   await assert.rejects(()=>withOpenedAdultRemovalRelease({...opener,release:changed},()=>{}));
   const badParent=structuredClone(released);badParent.proposal.manifest.parentHead='wrong';
   await assert.rejects(()=>withOpenedAdultRemovalRelease({...opener,release:badParent},()=>{}));
  });
  assert.deepEqual(b.rows(),localBefore);
  assert.deepEqual(a.rows(),releaseRows);
  const parentBefore=(await b.storage.readPairingAuthority(scope)).value;
  const localState=JSON.parse(new TextDecoder().decode(parentBefore.authorityState));
  const extraSelection={from:localState.activeHead,to:localState.activeHead,deviceId:b.deviceId,index:localState.selections.length};
  extraSelection.signature=sodium.to_hex(await b.provider.sign(b.signingKey,domain('select-head',{root:pin,householdId:scope.id,...extraSelection})));
  localState.selections.push(extraSelection);
  const localParent={...parentBefore,revision:parentBefore.revision+1,authorizationSnapshot:await snapshotId(b.provider,localState),authorityState:authorityBytes(localState)};
  assert.equal((await b.storage.compareAndSwapPairingAuthority({expectedRevision:parentBefore.revision,record:localParent})).ok,true);
  const beforeInstall=b.rows();
  await b.keys().useIdentity(wrapperIdentity(b.deviceId),async wrappingSecret=>{
   const installOptions={storage:b.storage,scope,pin,provider:b.provider,sodium,LoroDoc,keys:b.keys(),release:released,recipientDeviceId:b.deviceId,wrappingSecret,
    signSelection:bytes=>b.provider.sign(b.signingKey,bytes),confirmedHead:confirmed.eventHash,confirmedGrantHash:confirmed.grantHash,expectedRevision:localParent.revision};
   for(const boundary of ['adult-removal-recipient-keys','adult-removal-recipient-receipt']){
    b.fault=point=>{if(point===boundary)throw Error('interrupted');};
    try {await assert.rejects(()=>installAdultRemovalRelease(installOptions),/IO/);} finally {b.fault=null;}
    assert.deepEqual(b.rows(),beforeInstall);
   }
   const staleStorage={readAdultRemovalRecipient:(...args)=>b.storage.readAdultRemovalRecipient(...args),readPairingAuthority:(...args)=>b.storage.readPairingAuthority(...args),commitAdultRemovalRecipient:input=>{
    const stale=structuredClone(input);stale.expected.authorizationSnapshot='0'.repeat(64);
    return b.storage.commitAdultRemovalRecipient(stale);
   }};
   await assert.rejects(()=>installAdultRemovalRelease({...installOptions,storage:staleStorage}),/CONFLICT/);
   assert.deepEqual(b.rows(),beforeInstall);
   const budgetStorage={readAdultRemovalRecipient:(...args)=>b.storage.readAdultRemovalRecipient(...args),readPairingAuthority:(...args)=>b.storage.readPairingAuthority(...args),commitAdultRemovalRecipient:async input=>{
    const padded={...input,publisherProof:new Uint8Array(3*1024*1024)};
    b.fault=point=>{if(point==='adult-removal-recipient-receipt')throw Error('budget rollback');};
    try{assert.equal((await b.storage.commitAdultRemovalRecipient(padded)).error.code,'IO');}finally{b.fault=null;}
    const {publisherProof:ignored,...legacy}=input;
    assert.equal((await b.storage.commitAdultRemovalRecipient({...legacy,version:1,proof:new Uint8Array(8*1024*1024)})).error.code,'MALFORMED');
    throw Error('BUDGET_CHECKED');
   }};
   await assert.rejects(()=>installAdultRemovalRelease({...installOptions,storage:budgetStorage}),/BUDGET_CHECKED/);
   assert.deepEqual(b.rows(),beforeInstall);
   const lostStorage={readAdultRemovalRecipient:(...args)=>b.storage.readAdultRemovalRecipient(...args),readPairingAuthority:(...args)=>b.storage.readPairingAuthority(...args),commitAdultRemovalRecipient:async input=>{
    const result=await b.storage.commitAdultRemovalRecipient(input);assert.equal(result.ok,true);throw Error('response lost');
   }};
   assert.deepEqual(await installAdultRemovalRelease({...installOptions,storage:lostStorage}),{head:confirmed.eventHash});
  });
  b.close(); b.open();
  const sponsorOptions={role:'sponsor',deviceId:a.deviceId,storage:a.storage,scope,operationId:publication.operationId,pin,provider:a.provider,sodium,LoroDoc,keys:a.keys()};
  const sponsorRows=a.rows();
  const sponsorMetadata=await resolveAdultRemovalReceipt(sponsorOptions);
  assert.deepEqual(sponsorMetadata.record,publication.next);
  assert.deepEqual(sponsorMetadata.child,candidate.child);
  assert.deepEqual(sponsorMetadata.members.map(m=>m.documentId),prepared.documents.map(d=>d.documentId));
  for(const [i,member] of sponsorMetadata.members.entries()){
   assert.deepEqual(member.seed,prepared.documents[i].seed);
   assert.deepEqual(member.keySlot,await adultRemovalKeySlot(a.provider,scope,prepared.manifest,a.deviceId,member.documentId));
  }
  await assert.rejects(()=>resolveAdultRemovalReceipt({...sponsorOptions,deviceId:b.deviceId}));
  const damaged=structuredClone(retained.value);damaged.files[0].bytes[0]^=1;
  const damagedStorage={readAdultRemovalPublication:async()=>({ok:true,value:damaged}),readPairingAuthority:(...args)=>a.storage.readPairingAuthority(...args)};
  await assert.rejects(()=>resolveAdultRemovalReceipt({...sponsorOptions,storage:damagedStorage}));
  assert.deepEqual(a.rows(),sponsorRows);
  const reconnectedRows=b.rows();
  await b.keys().useIdentity(wrapperIdentity(b.deviceId),async wrappingSecret=>{
   let signs=0;
   const retry={storage:b.storage,scope,pin,provider:b.provider,sodium,LoroDoc,keys:b.keys(),release:released,recipientDeviceId:b.deviceId,wrappingSecret,
    signSelection:()=>{signs++;throw Error('must not sign');},confirmedHead:confirmed.eventHash,confirmedGrantHash:confirmed.grantHash,expectedRevision:localParent.revision};
   const recipientOptions={role:'recipient',deviceId:b.deviceId,storage:b.storage,scope,operationId:publication.operationId,pin,provider:b.provider,sodium,LoroDoc,keys:b.keys(),wrappingSecret};
   const recipientMetadata=await resolveAdultRemovalReceipt(recipientOptions);
   assert.deepEqual(recipientMetadata.record,(await b.storage.readPairingAuthority(scope)).value);
   assert.equal(recipientMetadata.record.revision,localParent.revision+1);
   assert.deepEqual(recipientMetadata.child,sponsorMetadata.child);
   assert.deepEqual(recipientMetadata.members.map(m=>m.documentId),sponsorMetadata.members.map(m=>m.documentId));
   for(const [i,member] of recipientMetadata.members.entries()){
    assert.deepEqual(member.seed,prepared.documents[i].seed);
    assert.deepEqual(member.keySlot,await adultRemovalKeySlot(b.provider,scope,prepared.manifest,b.deviceId,member.documentId));
   }
   await assert.rejects(()=>resolveAdultRemovalReceipt({...recipientOptions,deviceId:a.deviceId}));
   assert.deepEqual(await reopenAdultRemovalRecipient({...retry,operationId:publication.operationId}),{head:confirmed.eventHash});
   assert.deepEqual(await installAdultRemovalRelease(retry),{head:confirmed.eventHash});
   assert.equal(signs,0);assert.deepEqual(b.rows(),reconnectedRows);
   for(const changed of [
    {...retry,release:{...released,bytes:Uint8Array.from(released.bytes,(v,i)=>i===0?v^1:v)}},
    {...retry,release:{...released,proof:Uint8Array.from(released.proof,(v,i)=>i===0?v^1:v)}},
    {...retry,confirmedGrantHash:'wrong'}, {...retry,confirmedHead:'wrong'}, {...retry,expectedRevision:localParent.revision+1},
    {...retry,release:{...released,publisherRecord:{...released.publisherRecord,revision:released.publisherRecord.revision+1}}}
   ])await assert.rejects(()=>installAdultRemovalRelease(changed));
   const receiptKey=JSON.stringify(['adult-removal-recipient',scope.id,publication.operationId]);
   const savedRaw=reconnectedRows.find(row=>row.key===receiptKey).value;
   const savedReceipt=JSON.parse(savedRaw,(_key,value)=>value && Array.isArray(value.__storageBytes)?new Uint8Array(value.__storageBytes):value);
   const encodeReceipt=value=>JSON.stringify(value,(_key,item)=>item instanceof Uint8Array?{__storageBytes:Array.from(item)}:item);
   const tamperedProof=structuredClone(savedReceipt);tamperedProof.publisherProof[0]^=1;
   b.replaceRow(receiptKey,encodeReceipt(tamperedProof));
   try{await assert.rejects(()=>installAdultRemovalRelease(retry));}finally{b.replaceRow(receiptKey,savedRaw);}
   const tamperedHash=structuredClone(savedReceipt),badBody=JSON.parse(new TextDecoder().decode(tamperedHash.proof))[2];
   badBody.targets[0].policyBundleHash='0'.repeat(64);tamperedHash.proof=domain('adult-removal-recipient-receipt-v2',badBody);
   tamperedHash.signature=sodium.to_hex(await b.provider.sign(b.signingKey,tamperedHash.proof));
   b.replaceRow(receiptKey,encodeReceipt(tamperedHash));
   try{await assert.rejects(()=>installAdultRemovalRelease(retry));}finally{b.replaceRow(receiptKey,savedRaw);}
   const targets=[];
   for(const [i,entry] of prepared.manifest.entries.entries()){
    const {recipeId,sourceDocumentId,sourceRevision,documentId}=entry,doc=prepared.documents[i],local=savedReceipt.documents[i].localKey.record;
    const slot=await adultRemovalKeySlot(b.provider,scope,prepared.manifest,b.deviceId,documentId),{snapshot,...seed}=doc.seed;
    let keyHash;await b.keys().use(slot.operationId,slot.identity,key=>{keyHash=sodium.to_hex(sodium.crypto_generichash(32,key));});
    targets.push({recipeId,sourceDocumentId,sourceRevision,documentId,...slot,seed,policyBundle:doc.policyBundle,
     snapshotHash:sodium.to_hex(sodium.crypto_generichash(32,snapshot)),keyHash,wrappedHash:await digest(b.provider,'adult-removal-wrapped-key-v1',sodium.to_hex(local.wrapped))});
   }
   const recordText=record=>({...record,authorityState:sodium.to_hex(record.authorityState)});
   const selection=JSON.parse(new TextDecoder().decode(savedReceipt.next.authorityState)).selections.at(-1);
   const legacyBody={version:1,scope,operationId:publication.operationId,recipientDeviceId:b.deviceId,eventHash:confirmed.eventHash,grantHash:confirmed.grantHash,
    ciphertextHash:sodium.to_hex(sodium.crypto_generichash(32,released.bytes)),publisherProof:sodium.to_hex(released.proof),publisherRecord:recordText(released.publisherRecord),
    expected:recordText(savedReceipt.expected),next:recordText(savedReceipt.next),selection,targets};
   const {publisherProof:ignored,...oldReceipt}=savedReceipt;
   oldReceipt.version=1;oldReceipt.proof=domain('adult-removal-recipient-receipt-v1',legacyBody);
   oldReceipt.signature=sodium.to_hex(await b.provider.sign(b.signingKey,oldReceipt.proof));
   b.replaceRow(receiptKey,encodeReceipt(oldReceipt));
   try{
    assert.deepEqual(await reopenAdultRemovalRecipient({...retry,operationId:publication.operationId}),{head:confirmed.eventHash});
    assert.deepEqual(await installAdultRemovalRelease(retry),{head:confirmed.eventHash});
   }finally{b.replaceRow(receiptKey,savedRaw);}
   assert.deepEqual(b.rows(),reconnectedRows);
   const keySlot=await adultRemovalKeySlot(b.provider,scope,prepared.manifest,b.deviceId,prepared.manifest.entries[0].documentId);
   const rowKeys=[
    JSON.stringify(['adult-removal-recipient',scope.id,publication.operationId]),
    JSON.stringify(['document',scope.id,prepared.manifest.entries[0].documentId]),
    JSON.stringify(['local-key-operation',keySlot.operationId]),
    JSON.stringify(['document',scope.id,prepared.manifest.entries[0].documentId]),
    JSON.stringify(['projection-document-set',scope.id,confirmed.eventHash])
   ];
   for(const [i,key] of rowKeys.entries()){
    const original=reconnectedRows.find(row=>row.key===key).value,changed=JSON.parse(original);
    if(i===0)changed.signature='0'.repeat(128);
    if(i===1)changed.revision=1;
    if(i===2)changed.wrapped.__storageBytes[0]^=1;
    if(i===3)changed.bytes.__storageBytes[0]^=1;
    if(i===4)changed.manifestId='0'.repeat(64);
    b.replaceRow(key,JSON.stringify(changed));
    try {await assert.rejects(()=>installAdultRemovalRelease(retry));await assert.rejects(()=>resolveAdultRemovalReceipt(recipientOptions));} finally {b.replaceRow(key,original);}
    assert.deepEqual(b.rows(),reconnectedRows);
   }
   assert.equal(signs,0);
  });
  for(const [participant,role] of [[a,'sponsor'],[b,'recipient']]){
   const withWrapping=fn=>participant.keys().useIdentity(wrapperIdentity(participant.deviceId),fn);
   const options={storage:participant.storage,scope,pin,provider:participant.provider,authorDevice:participant.deviceId,operationId:publication.operationId,role,sodium,LoroDoc,keys:participant.keys(),withWrapping};
   const discovered=await resolveOriginalHousehold({storage:participant.storage,scope,pin,provider:participant.provider,deviceId:participant.deviceId,sodium,LoroDoc,paired:{keys:participant.keys(),useWrapping:withWrapping}});
   const resolved=await resolveAdultRemovalRuntimeAuthority(options);
   assert.equal(discovered.adultRemoval.operationId,publication.operationId);assert.equal(discovered.adultRemoval.role,role);
   assert.deepEqual(discovered.resolved,resolved);
   const mount=await openWorkspaceHouseholdRuntime({storage:participant.storage,resolved:discovered.resolved,adultRemoval:discovered.adultRemoval,pin,provider:participant.provider,sodium,keys:participant.keys(),signing:{operationId:'signing',identity:signerIdentity(participant.deviceId),publicKey:participant.signingKey},LoroDoc,decodeImportBlobMeta});
   const rows=participant.rows();
   for(const missing of [
    JSON.stringify([role==='sponsor'?'adult-removal-publication':'adult-removal-recipient',scope.id,publication.operationId]),
    JSON.stringify(['local-key-operation',resolved.members[0].keySlot.operationId])
   ]){
    const original=rows.find(row=>row.key===missing);assert(original);participant.deleteRow(missing);
    try{await assert.rejects(()=>resolveOriginalHousehold({storage:participant.storage,scope,pin,provider:participant.provider,deviceId:participant.deviceId,sodium,LoroDoc,paired:{keys:participant.keys(),useWrapping:withWrapping}}));}
    finally{participant.insertRow(missing,original.value);}
    assert.deepEqual(participant.rows(),rows);
   }
   const rootDoc=await mount.document();assert.deepEqual(rootDoc.storedBytes,prepared.documents[0].seed.snapshot);
   const recipe=await mount.forRecipe('soup');assert.deepEqual((await recipe.document()).storedBytes,prepared.documents[1].seed.snapshot);
   await assert.rejects(()=>mount.forRecipe('missing'));
   await assert.rejects(()=>mount.forRecipe('soup',{codec:null,prepareKey:()=>{}}));
   await assert.rejects(()=>mount.prepare({}));await assert.rejects(()=>mount.execute({}));await assert.rejects(()=>mount.executeBatch({}));
   await assert.rejects(()=>mount.importItem({}));await assert.rejects(()=>mount.recoverInbox());
   await assert.rejects(()=>resolveRuntimeAuthority(participant.storage,scope,pin,participant.provider,participant.deviceId));
   await assert.rejects(()=>resolveAdultRemovalRuntimeAuthority({...options,scope:{...scope,id:'wrong'}}));
   const header={version:1,suiteId:resolved.scope.suiteId,scopeId:scope.id,documentId:recipe.scope.documentId,documentGeneration:resolved.scope.documentGeneration,branchHead:resolved.scope.branchHead,policyHashes:resolved.scope.policyHashes,epochId:resolved.scope.epochId,authorDevice:participant.deviceId,deviceSequence:0,predecessorRefs:[],semanticEffectIds:['test'],payloadKind:'loro-update-v1'};
   const encrypted=await mount.codec.sealContent(header,new Uint8Array([42]),resolved.scope.epochId,participant.signingKey);
   assert.deepEqual((await mount.codec.openContent(encrypted.bytes,resolved.signingKeyRefs)).value,new Uint8Array([42]));
   const packet=JSON.parse(new TextDecoder().decode(encrypted.bytes)),cipher=sodium.from_hex(packet.encrypted);
   const aad=new TextEncoder().encode(JSON.stringify(['creative-cooking/k2-candidate/v1','content/header',packet.header]));
   const recipeSlot=resolved.members.find(member=>member.recipeId==='soup').keySlot,rootSlot=resolved.members[0].keySlot;
   await participant.keys().use(recipeSlot.operationId,recipeSlot.identity,key=>assert.deepEqual(sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null,cipher.slice(24),aad,cipher.slice(0,24),key),new Uint8Array([42])));
   await participant.keys().use(rootSlot.operationId,rootSlot.identity,key=>assert.throws(()=>sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null,cipher.slice(24),aad,cipher.slice(0,24),key)));

   for(const changed of [{documentId:'wrong'},{scopeId:'wrong'},{branchHead:'wrong'},{epochId:'wrong'}])await assert.rejects(()=>mount.codec.sealContent({...header,...changed},new Uint8Array([42]),resolved.scope.epochId,participant.signingKey));
   const originalIndex=mount.authority.selectionIndex;mount.authority.selectionIndex++;
   await assert.rejects(()=>mount.document());mount.authority.selectionIndex=originalIndex;
   const originalRead=participant.storage.reopenBranchDocument.bind(participant.storage);
   participant.storage.reopenBranchDocument=async (...args)=>{const result=await originalRead(...args);if(result.ok&&result.value){result.value.bytes[0]^=1;}return result;};
   try{await assert.rejects(()=>mount.document());}finally{participant.storage.reopenBranchDocument=originalRead;}
   assert.deepEqual(participant.rows(),rows);
  }
  const installedRows=new Map(b.rows().map(row=>[row.key,row.value]));
  for(const row of beforeInstall)if(row.key!==JSON.stringify(['pairing-authority','household',scope.id]))assert.equal(installedRows.get(row.key),row.value);
  const localNext=(await b.storage.readPairingAuthority(scope)).value;
  const nextState=JSON.parse(new TextDecoder().decode(localNext.authorityState));
  assert.deepEqual(nextState.selections.slice(0,-1),localState.selections);
  const receiptRaw=installedRows.get(JSON.stringify(['adult-removal-recipient',scope.id,publication.operationId]));
  assert(receiptRaw);
  const receipt=JSON.parse(receiptRaw,(_key,value)=>value && Array.isArray(value.__storageBytes)?new Uint8Array(value.__storageBytes):value);
  assert.deepEqual(receipt.ciphertext,released.bytes);
  const receiptBody=JSON.parse(new TextDecoder().decode(receipt.proof))[2];
  assert.equal(receipt.version,2);
  assert.equal(await verifySignature(b.provider,b.signingKey,'adult-removal-recipient-receipt-v2',receiptBody,receipt.signature),true);
  assert.deepEqual(receipt.publisherProof,released.proof);
  assert.equal(receiptBody.targets.length,prepared.documents.length);
  assert(receiptBody.targets.every(target=>!Object.hasOwn(target,'policyBundle')&&!Object.hasOwn(target,'seed')));
  await assert.rejects(()=>verifyAuthority(nextState,pin,b.provider));
  for(const [i,entry] of prepared.manifest.entries.entries()){
   const slot=await adultRemovalKeySlot(b.provider,scope,prepared.manifest,b.deviceId,entry.documentId);
   await b.keys().use(slot.operationId,slot.identity,key=>a.keys().use(retained.value.documents[i].localKey.record.operationId,retained.value.documents[i].localKey.record.identity,other=>assert.deepEqual(key,other)));
   const doc=await b.storage.reopenDocument(scope.id,entry.documentId);
   assert.deepEqual(doc.value.bytes,prepared.documents[i].seed.snapshot);
  }

  const storedFile=retained.value.files[0];
  assert.deepEqual(publishedProof.fileCommitments,[{recipientDeviceId:b.deviceId,fileHash:sodium.to_hex(sodium.crypto_generichash(32,storedFile.bytes))}]);
  await b.keys().useIdentity(wrapperIdentity(b.deviceId),wrappingSecret=>
   withOpenedAdultRemovalFile({...codecOptions,file:storedFile.bytes,wrappingSecret},async ({keys,documents})=>{
    assert.deepEqual(documents,prepared.documents);
    for(const [index,d] of retained.value.documents.entries()){
     const {operationId,identity}=d.localKey.record;
     await a.keys().use(operationId,identity,key=>assert.deepEqual(key,keys[index]));
     assert.equal(publishedProof.keyCommitments[index].wrappedHash,
      await digest(a.provider,'adult-removal-wrapped-key-v1',sodium.to_hex(d.localKey.record.wrapped)));
    }
   }));
  dataKeys.forEach(key=>key.fill(0));
  const badManifest=structuredClone(prepared.manifest); badManifest.entries[1].snapshotHash='0'.repeat(64);
  await assert.rejects(()=>verifyAdultRemovalGrant({...publicOptions,manifest:badManifest}),/INVALID_GRANT/);
  const badRecipients=structuredClone(grant); badRecipients.recipients=['a','tablet'];
  await assert.rejects(()=>verifyAdultRemovalGrant({...publicOptions,grant:badRecipients}),/INVALID_GRANT/);
  const badBinding=structuredClone(publicOptions.recipientBindings); badBinding[1].wrappingKey='0'.repeat(64);
  await assert.rejects(()=>verifyAdultRemovalGrant({...publicOptions,recipientBindings:badBinding}),/INVALID_RECIPIENT/);
  const badVote=structuredClone(grant); badVote.signatures[1].signature=badVote.signatures[0].signature;
  await assert.rejects(()=>verifyAdultRemovalGrant({...publicOptions,grant:badVote}),/INVALID_GRANT/);
  const badPackages=structuredClone(grant); badPackages.packageRefs[1]=badPackages.packageRefs[0];
  await assert.rejects(()=>verifyAdultRemovalGrant({...publicOptions,grant:badPackages}),/INVALID_GRANT/);
  const incomplete={...publicOptions,item:structuredClone(publicOptions.item),grant:structuredClone(grant)};
  incomplete.item.approvals.pop(); incomplete.grant.signatures.pop();
  assert.equal((await verifyAdultRemovalGrant({...incomplete,requireQuorum:false})).approvals,1);
  incomplete.grant.signatures[0].signature='0'.repeat(128);
  await assert.rejects(()=>verifyAdultRemovalGrant({...incomplete,requireQuorum:false}),/INVALID_GRANT/);
 });
});

test('SQLite adult removal excludes all target devices and atomically rotates the approved live cooking',async()=>{
 await withRotationFixture({
  owners:{a:'alpha',B:'beta',gamma:'gamma',tablet:'gamma'},policy:{kind:'fixed',fixedCount:2}
 },async([a,b,c,d],root,pin)=>{
  await apply(a.runtime,1,'pantry-create','current',{itemId:'one',name:'Current saffron',preference:3,author:a.deviceId,at});
  await apply(a.runtime,2,'pantry-create','deleted',{itemId:'gone',name:'Deleted private canary',preference:3,author:a.deviceId,at});
  await apply(a.runtime,3,'pantry-field','remove',{itemId:'gone',field:'removedAt',value:at,author:a.deviceId,at},['deleted']);
  const late=[];
  for(const [deviceId,participant] of [['gamma',c],['tablet',d]]){
   await apply(participant.runtime,1,'pantry-create',deviceId,{itemId:deviceId,name:`Late ${deviceId}`,preference:3,author:deviceId,at});
   late.push((await participant.storage.listOutboundObjects(scope.id)).value[0].bytes);
  }
  const binding=await b.service.binding();
  const prepare=(deviceBindings=[binding])=>a.service.prepare({targetAdultId:'gamma',bindings:deviceBindings,explicit:true});
  await assert.rejects(prepare([]),/RECIPIENT_BINDINGS_REQUIRED/);
  for(const excluded of [c,d])await assert.rejects(prepare([binding,await excluded.service.binding()]),/INVALID_RECIPIENT/);

  const draft=await prepare();
  assert.deepEqual(draft.excludedDevices,['gamma','tablet']);
  assert.deepEqual(draft.proposal.item.event.frozenAdultRoster,['alpha','beta','gamma']);
  assert.equal(draft.proposal.manifest.kind,'adult-removal-source');
  assert.equal(draft.proposal.manifest.reviewId,undefined);
  const voteC=await approve(c,draft), voteD=await approve(d,draft);
  const both=structuredClone(voteC.proposal);
  both.item.approvals.push(voteD.proposal.item.approvals[0]);
  both.grant.signatures.push(voteD.proposal.grant.signatures[0]);
  const duplicateAdult=await a.service.review(both);
  assert.equal(duplicateAdult.approvals,1);
  assert.equal(duplicateAdult.required,2);
  await assert.rejects(a.service.publish(confirm({...duplicateAdult,proposal:both})),/QUORUM_REQUIRED/);

  const stale=await approve(a,voteC);
  await apply(a.runtime,4,'pantry-create','fresh',{itemId:'fresh',name:'Fresh oregano',preference:3,author:a.deviceId,at});
  const afterEdit=a.rows();
  await assert.rejects(a.service.publish(confirm(stale)),/SOURCE_CHANGED/);
  assert.deepEqual(a.rows(),afterEdit);
  const fresh=await prepare();
  const wrongAudience=structuredClone(fresh.proposal);
  const excludedBinding=await d.service.binding();
  wrongAudience.item.event.subject.devices[1]={
   deviceId:d.deviceId,signingKeyRef:d.signingKey,wrappingKeyRef:excludedBinding.wrappingKey,
   peerId:wrongAudience.item.event.subject.devices[1].peerId
  };
  wrongAudience.item.authorSignature=sodium.to_hex(await a.provider.sign(a.signingKey,domain('event-signature',wrongAudience.item.event)));
  await assert.rejects(a.service.review(wrongAudience),/INVALID_INPUT/);
  const publisherVote=await approve(a,fresh);
  const approved=await approve(b,publisherVote);
  const changedVotes=await approve(c,publisherVote);
  const {newEpochId,documentId}=approved.proposal.item.event.subject;
  const {proposalId}=approved.proposal.item.event;
  const publish=()=>a.service.publish(confirm(approved));
  const sourceSlot=JSON.stringify(['document',scope.id,root.runtime.documentId]);
  const sourceRow=a.rows().find(row=>row.key===sourceSlot);
  const normalPublish=a.storage.publishProjection.bind(a.storage);
  a.storage.publishProjection=async (...args)=>{
   const changed=JSON.parse(sourceRow.value);
   changed.bytes.__storageBytes.push(99);
   a.replaceRow(sourceSlot,JSON.stringify(changed));
   return normalPublish(...args);
  };
  await assert.rejects(publish(),/CONFLICT/);
  a.replaceRow(sourceSlot,sourceRow.value);
  a.storage.publishProjection=normalPublish;
  assert.deepEqual(a.rows(),afterEdit);

  a.fault=()=>{
   if(a.rows().some(row=>JSON.parse(row.key)[0]==='projection-publication'))throw Error('interrupted publication');
  };
  await assert.rejects(publish(),/IO/);
  a.fault=null;
  await reopen(a,pin);
  assert.deepEqual(a.rows(),afterEdit);
  assert.equal((await publish()).acceptedHead,approved.eventHash);
  assert.deepEqual(approved.proposal.grant.recipients,['B','a']);
  const published=a.rows();
  assert.equal((await publish()).replayed,true);
  await assert.rejects(a.service.publish(confirm(changedVotes)),/CONFLICT/);
  assert.deepEqual(a.rows(),published);
  assert.deepEqual(published.find(row=>row.key===sourceSlot),sourceRow);

  const seal=device=>a.service.seal({operationId:proposalId,recipientDevice:device});
  const file=await seal(b.deviceId);
  assert.deepEqual(await seal(b.deviceId),file);
  for(const excluded of [c,d]){
   const original=excluded.rows();
   await assert.rejects(seal(excluded.deviceId),/INVALID_RECIPIENT/);
   assert.equal((await excluded.service.retain(confirm(approved))).replayed,false);
   assert.equal((await excluded.service.retain(confirm(approved))).replayed,true);
   assert.equal((await excluded.service.status()).head,pin);
   await assert.rejects(excluded.service.install({...confirm(approved),bytes:file}),/INVALID_FILE/);
   await assert.rejects(excluded.keys().useIdentity(keyIdentity(excluded.deviceId,newEpochId),()=>{}),/NOT_FOUND/);
   assert.deepEqual(excluded.rows(),original);
  }

  const beforeInstall=b.rows();
  const install=()=>b.service.install({...confirm(approved),bytes:file});
  b.fault=()=>{
   if(b.rows().some(row=>JSON.parse(row.key)[0]==='recipient-admission'))throw Error('interrupted install');
  };
  await assert.rejects(install(),/IO/);
  b.fault=null;
  await reopen(b,pin);
  assert.deepEqual(b.rows(),beforeInstall);
  assert.equal((await install()).acceptedHead,approved.eventHash);
  assert.equal((await b.service.status()).reopen,approved.eventHash);
  const installed=b.rows();
  assert.equal((await install()).replayed,true);
  assert.deepEqual(b.rows(),installed);
  await reopen(a,pin);
  await reopen(b,pin);
  assert.equal((await install()).replayed,true);
  const keys=[];
  for(const survivor of [a,b]){
   const selected=await houseState(survivor,pin);
   assert.deepEqual(selected.roster,['alpha','beta']);
   assert.deepEqual(selected.policy,{kind:'fixed',fixedCount:2});
   assert.deepEqual(selected.runtime.acceptedRecipients,['B','a']);
   assert.deepEqual(Object.keys(selected.runtime.authorPeers),['B','a']);
   assert.ok(selected.devices.filter(device=>device.adultId==='gamma').every(device=>!device.active));
   assert.equal(survivor.runtime.scope.documentId,documentId);
   assert.deepEqual(survivor.runtime.scope.acceptedAuthors,['B','a']);
   assert.deepEqual(projectCooking((await survivor.runtime.document()).doc).pantry.map(item=>item.name).sort(),['Current saffron','Fresh oregano']);
   const stored=(await survivor.storage.reopenBranchDocument(await survivor.runtime.authorize(),documentId)).value;
   assert.equal(Buffer.from(stored.bytes).includes(Buffer.from('Deleted private canary')),false);
   await assert.rejects(survivor.runtime.disclosure.active(),/POLICY_UNRESOLVED/);
   keys.push(await survivor.keys().useIdentity(keyIdentity(survivor.deviceId,newEpochId),key=>new Uint8Array(key)));
  }
  assert.deepEqual(keys[0],keys[1]);
  assert.notDeepEqual(keys[0],rawKey);
  keys.forEach(key=>key.fill(0));

  for(const bytes of late){
   const damaged=new Uint8Array(bytes);
   damaged[damaged.length-2]^=1;
   const beforeEvidence=a.rows();
   await assert.rejects(a.service.holdLateEvidence(damaged));
   assert.deepEqual(a.rows(),beforeEvidence);
   const held=await a.service.holdLateEvidence(bytes);
   assert.equal((await a.service.holdLateEvidence(bytes)).replayed,true);
   const evidence=await a.service.inspectLate(held.objectId);
   assert.equal(evidence.sourceHead,pin);
   assert.equal(evidence.command.data.name,`Late ${evidence.authorDevice}`);
  }
  const held=a.rows();
  assert.equal((await a.runtime.recoverInbox()).length,2);
  assert.deepEqual(a.rows(),held);
 });
});

test('sponsor reopens a complete-set publication with no external recipient',async()=>{
 await withRotationFixture({owners:{a:'alpha',c:'gamma'},policy:{kind:'unanimous',fixedCount:null}},async([a,c],root,pin)=>{
  const draft=await a.service.prepare({targetAdultId:'gamma',bindings:[],explicit:true});
  const prepared=await prepareAdultRemovalDocumentSet({runtime:a.runtime,service:a.runtime.disclosure,item:draft.proposal.item,
   allocateSeed:()=>({seedId:'11111111-1111-4111-8111-000000000001',peerId:'901'})});
  const {state,nodes}=await verifyPublicParent(a.storage,scope,pin,a.provider),item=structuredClone(draft.proposal.item),subject=item.event.subject;
  const grant={version:3,householdId:root.householdId,parentHead:root.head,eventHash:prepared.eventHash,
   newEpochId:subject.newEpochId,newGeneration:subject.newGeneration,documentId:subject.documentId,manifestHash:prepared.manifestHash,
   recipients:['a'],packageRefs:['package-a'],contentClasses:['pantry','recipe','shopping'],disclosure:'current-state-only',signatures:[]};
  const body=Object.fromEntries(Object.entries(grant).filter(([key])=>key!=='signatures'));
  for(const participant of [a,c]){
   const voter={adultId:participant.adultId,deviceId:participant.deviceId};
   const approval={version:1,householdId:root.householdId,eventHash:prepared.eventHash,parentHead:root.head,policyHash:root.policyHash,generation:root.generation,epochId:root.epochId,...voter};
   const sign=async(purpose,value)=>sodium.to_hex(await participant.provider.sign(participant.signingKey,domain(purpose,value)));
   item.approvals.push({...approval,signature:await sign('approval-signature',approval)});
   grant.signatures.push({...voter,signature:await sign('adult-removal-set-grant-vote-v3',{grant:body,...voter})});
  }
  const proposal={item,grant,manifest:prepared.manifest,recipientBindings:draft.proposal.recipientBindings};
  const checked=await verifyAdultRemovalGrant({provider:a.provider,pin,parent:nodes.get(state.activeHead),nodes,state,...proposal});
  const result=await publishAdultRemovalDocumentSet({runtime:a.runtime,service:a.runtime.disclosure,sodium,keys:a.keys(),signingKey:a.signingKey,
   withSigningSecret:fn=>a.keys().useIdentity(signerIdentity(a.deviceId),fn),proposal,confirmation:{explicit:true,eventHash:checked.eventHash,grantHash:checked.grantHash}});
  a.close();a.open(); const rows=a.rows();
  const opts={role:'sponsor',deviceId:a.deviceId,storage:a.storage,scope,operationId:result.operationId,pin,provider:a.provider,sodium,LoroDoc,keys:a.keys()};
  const verified=await resolveAdultRemovalReceipt(opts);
  assert.equal(verified.record.acceptedParent,checked.eventHash);
  assert.deepEqual(verified.members.map(m=>m.documentId),prepared.documents.map(d=>d.documentId));
  await assert.rejects(()=>releaseAdultRemoval({...opts,recipientDeviceId:a.deviceId}),/INVALID_RECIPIENT/);
  await assert.rejects(()=>releaseAdultRemoval({...opts,recipientDeviceId:'c'}),/INVALID_RECIPIENT/);
  assert.deepEqual(a.rows(),rows);
 });
});

test('SQLite adult removal uses unanimity on the frozen parent and handles an empty sole-recipient successor',async()=>{
 await withRotationFixture({
  owners:{alpha:'alpha',gamma:'gamma',tablet:'gamma'},policy:{kind:'unanimous',fixedCount:null}
 },async([a,c,d],_root,pin)=>{
  const draft=await a.service.prepare({targetAdultId:'gamma',bindings:[],explicit:true});
  assert.equal(draft.proposal.manifest.sourceRevision,null);
  assert.deepEqual(draft.proposal.grant.packageRefs,[]);
  const first=await approve(a,draft);
  await assert.rejects(a.service.publish(confirm(first)),/QUORUM_REQUIRED/);
  const decided=await approve(c,first);
  assert.equal(decided.required,2);
  assert.equal((await d.service.review(decided.proposal)).canApprove,false);
  assert.equal((await a.service.publish(confirm(decided))).acceptedHead,decided.eventHash);
  await reopen(a,pin);
  const selected=await houseState(a,pin);
  assert.deepEqual(selected.roster,['alpha']);
  assert.deepEqual(selected.policy,{kind:'unanimous',fixedCount:null});
  assert.deepEqual(projectCooking((await a.runtime.document()).doc).pantry,[]);
 });
 await withRotationFixture({
  owners:{alpha:'alpha',gamma:'gamma'},policy:{kind:'fixed',fixedCount:2}
 },async([a])=>{
  const original=a.rows();
  await assert.rejects(a.service.prepare({targetAdultId:'gamma',bindings:[],explicit:true}),/FIXED_RULE_TOO_HIGH/);
  assert.deepEqual(a.rows(),original);
 });
});

test('SQLite registered readmission consumes its challenge atomically, rolls back recipient install and reopens fresh household writes',async()=>{
 await withRotationFixture({
  owners:{alpha:'alpha',beta:'beta',gamma:'gamma',tablet:'gamma'},policy:{kind:'fixed',fixedCount:2},guest:'fresh'
 },async([a,b,c,_tablet,fresh],root,pin)=>{
  const credential0=sodium.to_hex(sodium.randombytes_buf(32)),credential=sodium.to_hex(sodium.randombytes_buf(32));
  const binding=async(generation,seed)=>{
   const binding={version:1,householdId:scope.id,owner:'gamma',checkpoint:pin,signerDevice:'gamma',generation,
    continuityKey:continuityPublicKey(sodium,seed)};
   return {binding,bindingSignature:sodium.to_hex(await c.provider.sign(c.signingKey,continuityBindingBytes(binding)))};
  };
  const first=await binding(0,credential0), latest=await binding(1,credential);
  for(const p of [a,b]){
   const service=p.readmission(pin);
   await assert.rejects(service.retainRegistration({message:latest,explicit:true}),/CONFLICT/);
   await service.retainRegistration({message:first,explicit:true});
   await service.retainRegistration({message:latest,explicit:true});
   assert.equal((await service.retainRegistration({message:latest,explicit:true})).replayed,true);
   await assert.rejects(service.retainRegistration({message:first,explicit:true}),/CONFLICT/);
  }
  const draftFor=async deviceId=>{
   const token=(await a.compromise.open()).confirmation;
   const report=await a.compromise.prepare(token,deviceId);
   const id=await a.compromise.sign(report,{kind:'checkpoint'});
   await a.compromise.saveCleanDraft(await a.compromise.inspect(token,id),[]);
   return id;
  };
  const historicalBinding=await c.service.binding();
  const earlier=await approve(b,await approve(a,await a.service.prepare({
   reviewId:await draftFor('tablet'),bindings:[await b.service.binding(),historicalBinding],explicit:true
  })));
  await a.service.publish(confirm(earlier));
  await b.service.install({...confirm(earlier),bytes:await a.service.seal({operationId:earlier.proposal.item.event.proposalId,recipientDevice:'beta'})});
  await Promise.all([reopen(a,pin),reopen(b,pin)]);
  await apply(a.runtime,1,'pantry-create','current',{itemId:'p',name:'Archived original saffron',preference:3,author:a.deviceId,at});
  await apply(a.runtime,2,'pantry-create','delete',{itemId:'d',name:'Deleted continuity canary',preference:2,author:a.deviceId,at});
  await apply(a.runtime,3,'pantry-field','removed',{itemId:'d',field:'removedAt',value:at,author:a.deviceId,at},['delete']);
  const retired=await approve(b,await approve(a,await a.service.prepare({
   reviewId:await draftFor('gamma'),bindings:[await b.service.binding()],explicit:true
  })));
  await a.service.publish(confirm(retired));
  await b.service.install({...confirm(retired),bytes:await a.service.seal({operationId:retired.proposal.item.event.proposalId,recipientDevice:'beta'})});
  await Promise.all([reopen(a,pin),reopen(b,pin)]);
  assert.equal((await apply(a.runtime,4,'pantry-create','current-v4',
   {itemId:'current-v4',name:'Current saffron',preference:3,author:a.deviceId,at})).outcome.state,'saved');
  const publicBundle=await exportHouseholdParent({storage:a.storage,scope,pin,provider:a.provider});
  const sponsorParent=await a.readmission(pin).exportSponsorParent();
  const confirmed={scope,pin,head:retired.eventHash};
  const freshService=(seed=credential,generation=1)=>fresh.readmission(pin,{confirmed,credential:seed,generation});
  await assert.rejects(freshService().request({householdId:scope.id,explicit:true}),/INVALID_AUTHORITY/);
  const alternate=structuredClone(publicBundle);
  for(const [from,to] of [[retired.eventHash,pin],[pin,retired.eventHash]]){
   const selection={from,to,deviceId:'alpha',index:alternate.state.selections.length};
   const signature=sodium.to_hex(await a.provider.sign(a.signingKey,domain('select-head',{root:pin,householdId:scope.id,...selection})));
   alternate.state.selections.push({...selection,signature});
  }
  await acceptHouseholdParent({storage:fresh.storage,provider:fresh.provider,bundle:alternate,
   confirmedRootPin:pin,confirmedSelectedHead:retired.eventHash,explicit:true});
  await assert.rejects(freshService().request({householdId:scope.id,explicit:true}),/MISSING_SPONSOR_PARENT/);
  const draftRequest=async api=>api.request({householdId:scope.id,sponsorParent,explicit:true});
  const retainedOwner=JSON.stringify(['document-owner',scope.id,'retained-doc']);
  await fresh.storage.compromise.run(true,tx=>tx.put(retainedOwner,retired.eventHash));
  const beforeReplacement=fresh.rows();
  await assert.rejects(draftRequest(freshService()),/CONFLICT/);
  assert.deepEqual(fresh.rows(),beforeReplacement);
  fresh.deleteRow(retainedOwner);
  const old=await draftRequest(freshService(credential0,0));
  const sponsorRecord=(await fresh.storage.readPairingAuthority(scope)).value;
  assert.equal(sponsorRecord.authorizationSnapshot,sponsorParent.sponsor.snapshot);
  assert.equal(JSON.parse(new TextDecoder().decode(sponsorRecord.authorityState)).selections.length,publicBundle.state.selections.length);
  const serviceA=()=>a.readmission(pin),serviceB=()=>b.readmission(pin);
  const beforeOld=a.rows();
  await assert.rejects(serviceA().issue({request:old,explicit:true}),/INVALID_CONTEXT/);
  assert.deepEqual(a.rows(),beforeOld);
  const request=await draftRequest(freshService()), beforeIssue=a.rows();
  const signWithRetiredWrapping=async wrappingKey=>{
   const claim={...request.claim,wrappingKey};
   const bytes=recoveryClaimBytes(claim), seed=sodium.from_hex(credential);
   const key=sodium.crypto_sign_seed_keypair(seed);
   try{
    const sponsor=request.sponsor,sponsorSignature=sodium.to_hex(await fresh.provider.sign(fresh.signingKey,
     domain('household-readmission-request-sponsor',{claimHash:recoveryClaimHash(sodium,claim),sponsor})));
    return {claim,continuitySignature:sodium.to_hex(sodium.crypto_sign_detached(bytes,key.privateKey)),
     deviceSignature:sodium.to_hex(await fresh.provider.sign(fresh.signingKey,bytes)),sponsor,sponsorSignature};
   }finally{seed.fill(0);key.privateKey.fill(0);}
  };
  const alias=sodium.from_hex(historicalBinding.wrappingKey);
  alias[31]^=128;
  for(const wrappingKey of [historicalBinding.wrappingKey,sodium.to_hex(alias)]){
   const reused=await signWithRetiredWrapping(wrappingKey);
   await assert.rejects(serviceA().issue({request:reused,explicit:true}),/REUSED_WRAPPING_KEY/);
  }
  assert.deepEqual(a.rows(),beforeIssue);
  const challenge=await serviceA().issue({request,explicit:true});
  await reopen(a,pin);
  assert.deepEqual(await serviceA().issue({request,explicit:true}),challenge);
  assert.notDeepEqual(a.rows(),beforeIssue);
  const answer=message=>freshService().answer({householdId:scope.id,message,explicit:true});
  const alternateSponsor={deviceId:'beta',snapshot:await digest(b.provider,'authority-state',alternate.state)};
  alternateSponsor.signature=sodium.to_hex(await b.provider.sign(b.signingKey,
   domain('household-readmission-sponsor-parent',{...alternateSponsor,scope,rootPin:pin,head:retired.eventHash})));
  const changeSponsor=()=>freshService().request({householdId:scope.id,
   sponsorParent:{bundle:alternate,sponsor:alternateSponsor},explicit:true});
  const beforeSponsorChange=fresh.rows(), signRequest=fresh.provider.sign;
  fresh.provider.sign=async()=>{throw Error('request signing interrupted');};
  try{await assert.rejects(changeSponsor(),/request signing interrupted/);}
  finally{fresh.provider.sign=signRequest;}
  assert.deepEqual(fresh.rows(),beforeSponsorChange);
  for(const boundary of ['readmission-parent','readmission-request']){
   fresh.fault=step=>{if(step===boundary)throw Error('sponsor change interrupted');};
   try{await assert.rejects(changeSponsor(),/IO/);}
   finally{fresh.fault=null;}
   fresh.close();fresh.open();
   assert.deepEqual(fresh.rows(),beforeSponsorChange);
  }
  assert.deepEqual(await draftRequest(freshService()),request);
  assert.deepEqual(fresh.rows(),beforeSponsorChange);
  await answer(challenge);
  await assert.rejects(answer({...challenge,sponsorDevice:'gamma'}),/INVALID_PROOF/);
  const response=await answer(challenge),bindings=[await serviceB().binding()];
  await assert.rejects(serviceB().prepare({response,bindings,explicit:true}),/INVALID_SPONSOR/);
  await assert.rejects(serviceA().prepare({response:{...response,possession:null},bindings,explicit:true}),/INVALID_PROOF/);
  let decision=await serviceA().prepare({response,bindings,explicit:true});
  decision=await serviceA().approve(confirm(decision));
  await assert.rejects(serviceA().publish(confirm(decision)),/QUORUM_REQUIRED/);
  decision=await serviceB().approve(confirm(decision));
  const publication=decision.proposal.item.event.proposalId, currentEpoch=decision.proposal.item.event.subject.newEpochId;
  const beforeA=a.rows(),beforeFresh=fresh.rows();
  a.fault=()=>{if(a.rows().some(row=>row.key.startsWith('["recovery-challenge-consumed",')))throw Error('interrupt after consumption');};
  await assert.rejects(serviceA().publish(confirm(decision)),/IO/);
  a.fault=null;
  await reopen(a,pin);
  assert.deepEqual(a.rows(),beforeA);
  assert.equal((await serviceA().publish(confirm(decision))).acceptedHead,decision.eventHash);
  const published=a.rows();
  assert.equal(published.filter(row=>row.key.startsWith('["recovery-challenge-consumed",')).length,1);
  assert.equal((await serviceA().publish(confirm(decision))).replayed,true);
  assert.deepEqual(a.rows(),published);
  await assert.rejects(serviceA().issue({request,explicit:true}),/INVALID_CONTEXT/);
  const file=await serviceA().seal({operationId:publication,recipientDevice:'fresh'});
  assert.deepEqual(await serviceA().seal({operationId:publication,recipientDevice:'fresh'}),file);
  await assert.rejects(serviceA().seal({operationId:publication,recipientDevice:'gamma'}),/INVALID_RECIPIENT/);
  const install=()=>freshService().install({proposal:decision.proposal,bytes:file,fresh:true,explicit:true});
  const sameIndexBundle=structuredClone(publicBundle);
  const selection=sameIndexBundle.state.selections.at(-1),{from,to,index}=selection;
  selection.deviceId='beta';
  selection.signature=sodium.to_hex(await b.provider.sign(b.signingKey,
   domain('select-head',{root:pin,householdId:scope.id,from,to,index,deviceId:'beta'})));
  const otherSponsor={deviceId:'beta',snapshot:await digest(b.provider,'authority-state',sameIndexBundle.state)};
  otherSponsor.signature=sodium.to_hex(await b.provider.sign(b.signingKey,
   domain('household-readmission-sponsor-parent',{...otherSponsor,scope,rootPin:pin,head:retired.eventHash})));
  const readParent=fresh.storage.readPairingAuthority.bind(fresh.storage);
  let parentReads=0,afterReplacement;
  fresh.storage.readPairingAuthority=async (...args)=>{
   if(++parentReads===2){
    await freshService().request({householdId:scope.id,sponsorParent:{bundle:sameIndexBundle,sponsor:otherSponsor},explicit:true});
    afterReplacement=fresh.rows();
   }
   return readParent(...args);
  };
  try{
   await assert.rejects(install(),/INVALID_AUTHORITY/);
   assert.ok(afterReplacement);
   assert.notDeepEqual(afterReplacement,beforeFresh);
   assert.deepEqual(fresh.rows(),afterReplacement);
  }finally{
   fresh.storage.readPairingAuthority=readParent;
   for(const row of beforeFresh.filter(row=>row.key.startsWith('["pairing-authority",')||
    row.key.startsWith('["recovery-install","readmission-request",')))fresh.replaceRow(row.key,row.value);
  }
  fresh.fault=()=>{if(fresh.rows().some(row=>row.key.startsWith('["recipient-admission",')))throw Error('interrupt after recipient receipt');};
  await assert.rejects(install(),/IO/);
  fresh.close();fresh.fault=null;fresh.open();
  assert.deepEqual(fresh.rows(),beforeFresh);
  assert.equal((await install()).acceptedHead,decision.eventHash);
  assert.equal((await install()).replayed,true);
  const memberFile=await serviceA().seal({operationId:publication,recipientDevice:'beta'});
  assert.notDeepEqual(memberFile,file);
  const memberInput={proposal:decision.proposal,bytes:memberFile,fresh:false,explicit:true};
  await serviceB().reviewRecipient({proposal:decision.proposal,fresh:false});
  const laterBinding=await binding(2,sodium.to_hex(sodium.randombytes_buf(32)));
  const bindingHash=continuityBindingHash(sodium,laterBinding.binding);
  const bindingSlot=JSON.stringify(['continuity-binding',scope.id,'gamma','2']);
  const headSlot=JSON.stringify(['continuity-head',scope.id,'gamma']);
  const beforeMember=b.rows(), oldHead=beforeMember.find(row=>row.key===headSlot);
  const advanceLocalRegistration=()=>b.storage.compromise.run(true,async tx=>{
   await tx.put(bindingSlot,{version:1,...laterBinding,bindingHash});
   await tx.put(headSlot,{generation:2,bindingHash});
  });
  const installMember=b.storage.householdRecipient.install.bind(b.storage.householdRecipient);
  b.storage.householdRecipient.install=async (...args)=>{
   await advanceLocalRegistration();
   return installMember(...args);
  };
  try{
   await assert.rejects(serviceB().install(memberInput),/CONFLICT/);
   assert.deepEqual(b.rows().filter(row=>row.key!==bindingSlot&&row.key!==headSlot),beforeMember.filter(row=>row.key!==headSlot));
  }finally{
   b.storage.householdRecipient.install=installMember;
   b.deleteRow(bindingSlot);
   b.replaceRow(headSlot,oldHead.value);
  }
  assert.equal((await serviceB().install(memberInput)).acceptedHead,decision.eventHash);
  await advanceLocalRegistration();
  const installedMember=b.rows();
  assert.equal((await serviceB().install(memberInput)).replayed,true);
  assert.deepEqual(b.rows(),installedMember);
  await Promise.all([reopen(a,pin),reopen(b,pin),reopen(fresh,pin)]);
  const newKey=await fresh.keys().useIdentity(keyIdentity('fresh',currentEpoch),secret=>new Uint8Array(secret));
  try{
   await a.keys().useIdentity(keyIdentity('alpha',currentEpoch),secret=>assert.deepEqual(secret,newKey));
   await b.keys().useIdentity(keyIdentity('beta',currentEpoch),secret=>assert.deepEqual(secret,newKey));
   assert.notDeepEqual(newKey,rawKey);
  }finally{newKey.fill(0);}
  await assert.rejects(fresh.keys().useIdentity(keyIdentity('fresh','old-epoch'),()=>{}),/NOT_FOUND/);
  await assert.rejects(c.keys().useIdentity(keyIdentity('gamma',currentEpoch),()=>{}),/NOT_FOUND/);
  assert.deepEqual(projectCooking((await fresh.runtime.document()).doc).pantry.map(x=>x.name),['Current saffron']);
  assert.equal(Buffer.from((await fresh.runtime.document()).doc.export({mode:'snapshot'})).includes(Buffer.from('Deleted continuity canary')),false);
  const saved=await apply(fresh.runtime,1,'pantry-create','after',{itemId:'new',name:'Fresh sumac',preference:3,author:'fresh',at});
  assert.equal(saved.outcome.state,'saved');
  await reopen(fresh,pin);
  assert.ok(projectCooking((await fresh.runtime.document()).doc).pantry.some(x=>x.name==='Fresh sumac'));
  const member=p=>({storage:p.storage,scope,pin,provider:p.provider,deviceId:p.deviceId,
   adultId:p===fresh?'gamma':p.adultId,runtime:p.runtime});
  const policyItem=await proposeHouseholdAdmissionRule({...member(fresh),expectedHead:decision.eventHash,
   explicit:true,store:bind(new Map()),policy:{kind:'unanimous',fixedCount:null},randomUUID:()=>crypto.randomUUID()});
  const checked=await reviewHouseholdAdmissionRule({...member(fresh),item:policyItem});
  const vote=(p,item)=>approveHouseholdAdmissionRule({...member(p),item,confirmedEventHash:checked.eventHash,explicit:true});
  const successor=await vote(b,(await vote(a,policyItem)).item);
  await retainHouseholdAdmissionRule({...member(fresh),item:successor.item,confirmedEventHash:checked.eventHash,explicit:true});
  const selected=await readAuthority(fresh.storage,scope,pin,fresh.provider);
  await checkoutPolicyHead({...member(fresh),LoroDoc,expectedHead:selected.activeHead,expectedRevision:selected.revision,
   targetHead:checked.eventHash,explicit:true});
  assert.equal((await install()).acceptedHead,decision.eventHash);
  assert.equal((await freshService().installed())[0].acceptedHead,checked.eventHash);
  for(const original of beforeA.filter(row=>JSON.parse(row.key)[0]==='document')){
   assert.deepEqual(a.rows().find(row=>row.key===original.key),original);
  }
 });
});

test('imported archive recovers signed edits to the rotated recipe set after restart',async()=>{
 const {initializePersonalAuthority,personalRootPin}=await import('../authority/personal.mjs');
 const {workspaceRecovery}=await import('./workspace-recovery.mjs');
 const {workspaceRecoveryImport}=await import('./workspace-recovery-import.mjs');
 const {joinedHouseholdAuthority}=await import('./joined-household-authority.mjs');
 const {householdReceiverIds}=await import('./household-transfer.mjs');
 const {bindHouseholdContent}=await import('./household-content.mjs');
 const {cookingFiles}=await import('./cooking-file.mjs');
 await withRotationFixture({owners:{alpha:'alpha',beta:'beta',gamma:'gamma'},
  policy:{kind:'fixed',fixedCount:2},guest:'fresh'},async([a,b,c,fresh],_root,pin)=>{
  const originalScope={kind:'household',id:'existing-kitchen'};
  const originalPolicy={kind:'unanimous',fixedCount:null};
  const originalRoot={householdId:originalScope.id,head:'',generation:1,epochId:'own-epoch',roster:[fresh.adultId],
   policy:originalPolicy,policyHash:await policyId(fresh.provider,originalPolicy),
   devices:[{deviceId:fresh.deviceId,adultId:fresh.adultId,signingKeyRef:fresh.signingKey,active:true}],
   runtime:{documentId:'own-cooking',authorPeers:{[fresh.deviceId]:'1'},acceptedRecipients:[fresh.deviceId]}};
  originalRoot.head=await rootPin(fresh.provider,originalRoot);
  await initializeAuthority(fresh.storage,originalRoot,originalRoot.head,fresh.provider);
  const ownAuthority=await resolveRuntimeAuthority(fresh.storage,originalScope,originalRoot.head,fresh.provider,fresh.deviceId);
  const ownKey={version:1,scope:originalScope,deviceId:fresh.deviceId,purpose:'data',epochId:originalRoot.epochId};
  await fresh.keys().generate('own-kitchen-key',ownKey);
  const ownProvider=localProvider(sodium,fresh.keys(),{signing:{...fresh.signing,publicKey:fresh.signingKey},
   content:(_epoch,use)=>fresh.keys().useIdentity(ownKey,use)});
  const ownRuntime=new OfflineRuntime({storage:fresh.storage,LoroDoc,decodeImportBlobMeta,scope:ownAuthority.scope,
   codec:candidateCodec(ownProvider),keyRef:originalRoot.epochId,authority:{rootPin:originalRoot.head,provider:ownProvider}});
  ownRuntime.disclosure=disclosureService({storage:fresh.storage,scope:originalScope,rootPin:originalRoot.head,provider:ownProvider,deviceId:fresh.deviceId});
  await apply(ownRuntime,1,'pantry-create','own-salt',{itemId:'salt',name:'Own kitchen salt',preference:3,author:fresh.deviceId,at});
  const originalRows=fresh.rows().filter(({key})=>JSON.parse(key).includes(originalScope.id));
  const personalScope={kind:'personal',id:'recovery-personal'};
  const root={version:1,suiteId:'candidate-ed25519-xchacha20-sealedbox-v1',scopeId:personalScope.id,ownerId:c.adultId,
   signerDeviceId:c.deviceId,devices:[{deviceId:c.deviceId,ownerId:c.adultId,signingKeyRef:c.signingKey,peerId:'1',active:true}],
   documentId:'private-kitchen',generation:1,epochId:'private-key'};
  const personalPin=await personalRootPin(c.provider,root);
  const signature=sodium.to_hex(await c.provider.sign(c.signingKey,domain('personal-root-signature',root)));
  await initializePersonalAuthority(c.storage,personalScope,personalPin,c.provider,{version:1,root,signature});
  await c.keys().generate('private-key',{version:1,scope:personalScope,deviceId:c.deviceId,purpose:'data',epochId:root.epochId});
  const archive=await workspaceRecovery({sodium,keys:c.keys(),run:c.storage.recoveryTransaction,storage:c.storage,
   master:c.master,masterId:'device-master',scopeId:personalScope.id,deviceId:c.deviceId,pin:personalPin,provider:c.provider}).create();
  const registration=await c.readmission(pin,{personalScopeId:personalScope.id,personalPin}).registerArchive({...archive,explicit:true});
  for(const survivor of [a,b])await survivor.readmission(pin).retainRegistration({message:registration,explicit:true});

  await apply(a.runtime,1,'pantry-create','recovery-pantry',{itemId:'salt',name:'Sea salt',preference:3,author:a.deviceId,at});
  for(const [index,recipeId] of ['broth','soup'].entries()){
   const runtime=await a.runtime.forRecipe(recipeId);
   runtime.disclosure=a.runtime.disclosure;
   await apply(runtime,index+2,'recipe-create',recipeId,{recipe:{id:recipeId,title:recipeId,portions:2,ingredients:[],steps:[],stepIds:[]},author:a.deviceId,at});
  }
  await apply(c.runtime,1,'pantry-create','recovery-suspect',{itemId:'retired',name:'Excluded old edit',preference:2,author:c.deviceId,at});
  const update=(await c.storage.listOutboundObjects(scope.id)).value[0];
  const staged={itemId:update.objectId,bytes:update.bytes};
  assert.equal((await a.storage.stageInbox({scopeId:scope.id,source:'recovery-test',cursor:update.objectId,expectedCursor:null,object:{id:staged.itemId,bytes:staged.bytes}})).ok,true);
  await importCookingWithPolicy({runtime:a.runtime,service:a.runtime.disclosure,item:staged});

  const reports=a.compromise.selected;
  const {confirmation}=await reports.open();
  const plan=await reports.prepare(confirmation,c.deviceId);
  const {reportHash}=await reports.sign(plan,{suspectDevice:c.deviceId,documentId:a.runtime.scope.documentId,objectId:update.objectId});
  const review=await reports.inspect(confirmation,reportHash);
  const draft=await reports.saveDraft(confirmation,reportHash,review.operations.filter(op=>op.authorDevice!==c.deviceId).map(op=>op.effectId));
  const serviceA=a.pairing.draftRotation,serviceB=b.pairing.draftRotation;
  const proposed=await serviceA.prepare({draftId:draft.draftId,bindings:[await serviceB.binding()],explicit:true});
  const first=await serviceA.approve(confirm(proposed));
  const approved=await serviceB.approve({...confirm(first),publisherParent:proposed.publisherParent});
  const retired=await serviceA.publish({...confirm(approved),draftId:draft.draftId});
  const file=await serviceA.exportFile({operationId:retired.operationId,recipientDeviceId:b.deviceId});
  const reviewed=await serviceB.reviewFile({file});
  await serviceB.install({file,confirmed:reviewed.confirmation,sourceRevision:reviewed.sourceRevision,explicit:true});
  async function mount(p,opened){
   const mounted=await openWorkspaceHouseholdRuntime({...opened,storage:p.storage,pin,provider:p.provider,
    sodium,LoroDoc,decodeImportBlobMeta,keys:p.keys(),signing:{...p.signing,publicKey:p.signingKey},wrapping:p.wrapping});
   mounted.disclosure=disclosureService({storage:p.storage,scope,rootPin:pin,provider:p.provider,deviceId:p.deviceId,
    draftRotation:{...mounted.authority.draftRotation.options,LoroDoc}});
   await p.configureRecovery(pin,mounted);
   return mounted;
  }
  for(const survivor of [a,b]){
   survivor.close();survivor.open();
   await mount(survivor,await resolveOriginalHousehold({storage:survivor.storage,scope,pin,provider:survivor.provider,
    deviceId:survivor.deviceId,sodium,LoroDoc,paired:{keys:survivor.keys(),useWrapping:survivor.withWrapping}}));
  }
  const soup=await a.runtime.forRecipe('soup');
  soup.disclosure=a.runtime.disclosure;
  const seedRecipe=(await soup.document()).doc.getMap('recipe-index').get('soup');
  const recipeEdit='recovery-v7-title';
  const afterTitle='Soup after rotation';
  assert.equal((await apply(soup,10,'recipe-field',recipeEdit,
   {recipeId:'soup',field:'title',value:afterTitle,author:a.deviceId,at},[seedRecipe])).outcome.state,'saved');

  const seedPantry=(await b.runtime.document()).doc.getMap('pantry-index').get('salt');
  const pantryEdit='recovery-v7-pantry';
  const afterPantry='Smoked sea salt';
  assert.equal((await apply(b.runtime,10,'pantry-field',pantryEdit,
   {itemId:'salt',field:'name',value:afterPantry,author:b.deviceId,at},[seedPantry])).outcome.state,'saved');
  const files=p=>cookingFiles({runtime:p.runtime,service:p.runtime.disclosure,recipeCatalogVersion:1,allowRecipeSources:true});
  const [{objectId:pantryObject}]=await files(b).list();
  await files(a).receive(await files(b).download(pantryObject));
  // Create a brand-new catalog recipe and a recipe-linked shopping copy in v7 before v8 recovery.
  let aV7Seq=20;
  const aV7Content=bindHouseholdContent({runtime:a.runtime,sequences:{reserve:async()=>aV7Seq++},
   disclosure:a.runtime.disclosure,shoppingRecipeCopies:true});
  await aV7Content.createRecipe('v7-pie-create',{
   id:'v7-pie',title:'Rotated pie',portions:6,
   ingredients:[{id:'pie-apple',name:'Apple',amount:'4',needsShopping:true}],
   steps:['Bake'],stepIds:['pie-step'],createdAt:at,updatedAt:at
  });
  const {emptyShoppingState,createShoppingList,appendShoppingItems}=await import('../../domain/shopping.ts');
  const beforeV7Shop=await aV7Content.readCooking();
  const v7List=createShoppingList(beforeV7Shop.shopping??emptyShoppingState(),{id:'v7-list',cycleId:'v7-cycle',name:'Farm',at});
  const v7Shop=appendShoppingItems(v7List,'v7-list',[
   {id:'v7-shop-pie',name:'Apple',recipeId:'v7-pie',ingredientId:'pie-apple',displayQuantity:'4',at}
  ]);
  await aV7Content.saveShoppingCopy({actionId:'v7-shop-link',at,commands:null},beforeV7Shop,v7Shop);
  assert.equal((await soup.document()).doc.getMap('recipe:soup').get('title'),afterTitle);
  assert.deepEqual(projectCooking((await a.runtime.document()).doc).pantry.map(item=>item.name),[afterPantry]);

  const importing=()=>workspaceRecoveryImport({sodium,run:fresh.storage.recoveryTransaction,storage:fresh.storage,
   master:fresh.master,masterId:'device-master',keys:fresh.keys(),LoroDoc,deviceId:fresh.deviceId,lock:use=>use()});
  await importing().restore(archive.archive,archive.code);
  fresh.close();fresh.open();
  assert.equal((await importing().target()).owner,c.adultId);
  const sponsor=await a.readmission(pin).exportSponsorParent();
  const confirmed={scope,pin,head:retired.head};
  const beforePin=fresh.rows();
  await assert.rejects(()=>acceptHouseholdParent({storage:fresh.storage,provider:fresh.provider,bundle:sponsor.bundle,
   confirmedRootPin:pin,confirmedSelectedHead:'0'.repeat(64),explicit:true}),/CONFIRMATION_REQUIRED/);
  assert.deepEqual(fresh.rows(),beforePin);
  await acceptHouseholdParent({storage:fresh.storage,provider:fresh.provider,bundle:sponsor.bundle,
   confirmedRootPin:pin,confirmedSelectedHead:retired.head,explicit:true});
  const {openNativeHouseholdPersistence}=await import('../native/household-persistence.mjs');
  const {openSQLiteTransaction}=await import('../storage/sqlite.ts');
  const freshDir=await mkdtemp(join(homedir(),'agent-scratch','creative-cooking','v8-native-seq-'));
  const openFreshDb=n=>{
   const db=new DatabaseSync(join(freshDir,`${n}.sqlite`));
   return {executeSync:(q,p=[])=>{const s=db.prepare(q);return {rows:q.startsWith('SELECT')?s.all(...p):(s.run(...p),[])};},close:()=>db.close()};
  };
  let freshMetaDb,freshPersistence;
  const openFreshPersistence=()=>{
   freshPersistence?.close();freshMetaDb?.close();
   freshMetaDb=openFreshDb('fresh-meta');
   freshPersistence=openNativeHouseholdPersistence({
    name:'fresh-v8',openDatabase:openFreshDb,workspaceRun:openSQLiteTransaction(freshMetaDb),
    master:fresh.master,storage:fresh.storage,provider:fresh.provider,sodium,deviceId:fresh.deviceId,
    paired:{keys:fresh.keys(),useWrapping:fresh.withWrapping,LoroDoc}
   });
   return freshPersistence;
  };
  try{
  openFreshPersistence();
  await freshPersistence.pins.save({version:1,scope,pin,head:retired.head});
  let prepareCalls=0,finalizeCalls=0;
  const recipient=()=>fresh.readmission(pin,{confirmed,recoveryImport:importing(),
   prepareJoinedSequences:async input=>{prepareCalls++;return freshPersistence.prepareJoinedSequences(input);},
   finalizeJoinedSequences:async input=>{finalizeCalls++;return freshPersistence.finalizeJoinedSequences(input);}});
  const author=a.readmission(pin),approver=b.readmission(pin);
  const request=await recipient().request({householdId:scope.id,sponsorParent:sponsor,explicit:true});
  const challenge=await author.issue({request,explicit:true});
  const response=await recipient().answer({householdId:scope.id,message:challenge,explicit:true});
  const bindings=[await approver.binding()];
  const prepare=()=>author.prepare({response,bindings,explicit:true});
  const sourceKey=JSON.stringify(['disclosure-source',scope.id,recipeEdit]);
  const source=a.rows().find(row=>row.key===sourceKey);
  assert.ok(source);
  a.deleteRow(sourceKey);
  const missingSource=a.rows();
  try{
   await assert.rejects(prepare,/SOURCE_PROVENANCE_REQUIRED/);
   assert.deepEqual(a.rows(),missingSource);
  }finally{a.insertRow(source.key,source.value);}
  const objectKey=JSON.stringify(['object',scope.id,(await files(a).list())[0].objectId]);
  const object=a.rows().find(row=>row.key===objectKey);
  assert.ok(object);
  a.deleteRow(objectKey);
  const missingObject=a.rows();
  try{
   await assert.rejects(prepare,/INSUFFICIENT_EVIDENCE|CORRUPT/);
   assert.deepEqual(a.rows(),missingObject);
  }finally{a.insertRow(object.key,object.value);}
  let decision=await prepare();
  assert.equal(decision.proposal.manifest.version,8);
  assert.deepEqual(decision.proposal.manifest.entries.map(e=>e.recipeId),[null,'broth','soup','v7-pie']);
  decision=await author.approve(confirm(decision));
  decision=await approver.approve(confirm(decision));
  const beforePublish=a.rows();
  const invalid=structuredClone(decision);
  invalid.proposal.recoveryProof.possession.signature='0'.repeat(128);
  await assert.rejects(()=>author.publish(confirm(invalid)),/INVALID_PROOF|INVALID_RECOVERY_PROOF/);
  assert.deepEqual(a.rows(),beforePublish);
  const publication=await author.publish(confirm(decision));
  assert.equal((await author.publish(confirm(decision))).replayed,true);
  const memberBytes=await author.seal({operationId:publication.operationId,recipientDevice:b.deviceId});
  const memberInstall=()=>b.readmission(pin).install({bytes:memberBytes,proposal:decision.proposal,fresh:false,explicit:true});
  assert.equal((await memberInstall()).acceptedHead,publication.acceptedHead);
  assert.equal((await memberInstall()).replayed,true);
  const bytes=await author.seal({operationId:publication.operationId,recipientDevice:fresh.deviceId});
  const receive=(contents=bytes)=>recipient().install({bytes:contents,proposal:decision.proposal,fresh:true,explicit:true});
  const beforeInstall=fresh.rows(), corruptFile=bytes.slice();
  corruptFile[corruptFile.length-1]^=1;
  await assert.rejects(()=>receive(corruptFile),/INVALID_RECIPIENT/);
  assert.equal(prepareCalls,0);
  assert.equal(finalizeCalls,0);
  assert.deepEqual(fresh.rows(),beforeInstall);
  fresh.fault=step=>{if(step==='draft-rotation-recipient-receipt')throw Error('interrupt recovery install');};
  try{await assert.rejects(()=>receive(),/IO/);}
  finally{fresh.fault=null;}
  assert.equal(prepareCalls,1);
  assert.equal(finalizeCalls,0);
  assert.deepEqual(fresh.rows(),beforeInstall);
  const installed=await receive();
  assert.equal(installed.acceptedHead,publication.acceptedHead);
  assert.equal(prepareCalls,2);
  assert.equal(finalizeCalls,1);
  fresh.close();fresh.open();
  openFreshPersistence();
  await freshPersistence.selection.select(scope);
  const selectedFresh=await freshPersistence.selection.openSelected();
  assert.equal(selectedFresh.scope.id,scope.id);
  const runtime=await mount(fresh,selectedFresh);
  assert.equal(runtime.scope.branchHead,publication.acceptedHead);
  assert.equal(runtime.scope.scopeId,scope.id);
  assert.equal(runtime.authority.rootPin,pin);
  assert.equal((await receive()).replayed,true);
  assert.equal(prepareCalls,2);
  assert.equal(finalizeCalls,2);
  let aSeq=1,bSeq=1;
  const freshContent=bindHouseholdContent({runtime,sequences:selectedFresh.sequences,disclosure:runtime.disclosure,shoppingRecipeCopies:true});
  assert.equal(runtime.draftRotationWritable,true);
  assert.equal(freshContent.canCreateRecipe,true);
  assert.equal(freshContent.canLinkRecipeShopping,true);
  const beforeRawBypass=fresh.rows();
  const {expectedAuthority}=await runtime.authorization();
  const {doc:v8Doc,revision:v8Rev}=await runtime.document();
  const v8Cmd={version:1,kind:'pantry-create',commandId:'v8-storage-write',effectId:'v8-storage-write',
   documentId:runtime.scope.documentId,payload:new TextEncoder().encode('{}'),dependencyEffectIds:[]};
  const v8Header={version:3,suiteId:runtime.scope.suiteId,scopeId:scope.id,documentId:runtime.scope.documentId,
   documentGeneration:runtime.scope.documentGeneration,branchHead:runtime.scope.branchHead,
   policyHashes:runtime.scope.policyHashes,epochId:runtime.scope.epochId,authorDevice:fresh.deviceId,
   deviceSequence:1,predecessorRefs:[],semanticEffectIds:['v8-storage-write'],sourceEffectIds:[],
   disclosurePolicyHash:null,disclosurePolicyHashes:[],disclosureIncomplete:true,payloadKind:'loro-update-v1'};
  const v8Object={id:'v8-storage-object',bytes:new TextEncoder().encode(JSON.stringify({header:v8Header}))};
  const v8LocalCommit={scopeId:scope.id,operationId:'v8-storage-op',expectedAuthority,
   documents:[{documentId:runtime.scope.documentId,bytes:v8Doc.export({mode:'snapshot'}),expectedRevision:v8Rev}],
   commands:[v8Cmd],outbound:[{object:v8Object,branchHead:runtime.scope.branchHead,epochId:runtime.scope.epochId}]};
  // Raw v1 storage writes (existing or brand-new docs) remain rejected even when v8 disclosure-aware writes are enabled.
  assert.equal((await fresh.storage.commitLocal(v8LocalCommit)).error?.code,'CONFLICT');
  const v8NewDocCmd={...v8Cmd,commandId:'v8-new-doc-cmd',effectId:'v8-new-doc-cmd',documentId:'v8-unowned-doc'};
  const v8NewDocCommit={scopeId:scope.id,operationId:'v8-new-doc-op',expectedAuthority,
   documents:[{documentId:'v8-unowned-doc',bytes:new LoroDoc().export({mode:'snapshot'}),expectedRevision:null}],
   commands:[v8NewDocCmd],outbound:[{object:{...v8Object,id:'v8-new-doc-obj'},branchHead:runtime.scope.branchHead,epochId:runtime.scope.epochId}]};
  assert.equal((await fresh.storage.commitLocal(v8NewDocCommit)).error?.code,'CONFLICT');
  assert.equal((await fresh.storage.commitLocalGroup({groupId:'v8-new-doc-group',children:[v8NewDocCommit]})).error?.code,'CONFLICT');
  const v8ImportCommit={version:2,scopeId:scope.id,operationId:'import:v8-storage-object',expectedAuthority,
   itemId:'v8-storage-object',documents:v8LocalCommit.documents,commands:[v8Cmd],effectIds:['v8-storage-write']};
  assert.equal((await fresh.storage.commitImport(v8ImportCommit,{authorDevice:a.deviceId,bytes:v8Object.bytes})).error?.code,'CONFLICT');
  assert.deepEqual(fresh.rows(),beforeRawBypass);
  const cooking=await freshContent.readCooking();
  assert.deepEqual(cooking.separateRecipeIds,['broth','soup','v7-pie']);
  assert.deepEqual(cooking.recipes.map(recipe=>recipe.title),['broth',afterTitle,'Rotated pie']);
  assert.deepEqual(cooking.pantry.map(item=>item.name),[afterPantry]);
  assert.ok(cooking.shopping.items.some(item=>item.id==='v7-shop-pie'&&item.recipeId==='v7-pie'&&item.ingredientId==='pie-apple'));
  const members=(await runtime.authorization()).members;
  for(const recipeId of [null,'soup','v7-pie']){
   const {policyBundle}=members.find(member=>member.recipeId===recipeId);
   if(recipeId!=='v7-pie')assert.ok(policyBundle.sourceRevision>=1);
   assert.ok(policyBundle.entries.length);
   assert.ok(policyBundle.entries.every(entry=>entry.incomplete));
  }
  assert.deepEqual(fresh.rows().filter(({key})=>JSON.parse(key).includes(originalScope.id)),originalRows);
  assert.equal((await recipient().installed())[0].acceptedHead,publication.acceptedHead);
  await assert.rejects(()=>fresh.keys().useIdentity(keyIdentity(fresh.deviceId,'old-epoch'),()=>{}),/NOT_FOUND/);
  for(const row of beforePublish.filter(({key})=>['document','document-owner','local-key'].includes(JSON.parse(key)[0]))){
   assert.deepEqual(a.rows().find(next=>next.key===row.key),row);
  }
  // Reopen sponsor (a) and existing member (b) on v8, then create a new recipe,
  // add a recipe-linked shopping copy, edit pantry on fresh, and exchange across all three devices.
  for(const survivor of [a,b]){
   survivor.close();survivor.open();
   await mount(survivor,await resolveOriginalHousehold({storage:survivor.storage,scope,pin,provider:survivor.provider,
    deviceId:survivor.deviceId,sodium,LoroDoc,paired:{keys:survivor.keys(),useWrapping:survivor.withWrapping}}));
  }
  await freshContent.createRecipe('v8-new-recipe',{
   id:'v8-stew',title:'Recovered stew',portions:4,
   ingredients:[{id:'ing-carrot',name:'Carrot',amount:'3',needsShopping:true}],
   steps:['Simmer'],stepIds:['step-1'],createdAt:at,updatedAt:at
  });
  const {doc:v8StewDoc}=await freshContent.readRecipe('v8-stew');
  const v8StewRoot=v8StewDoc.getMap('recipe-index').get('v8-stew');
  const v8StewTitleHead=v8StewDoc.getMap('field-head:'+encodeURIComponent(JSON.stringify(['recipe','v8-stew','title']))).get('effect');
  await freshContent.execute('v8-stew-rename',[{version:1,kind:'recipe-field',commandId:'v8-stew-rename',effectId:'v8-stew-rename',
   dependencyEffectIds:[...new Set([v8StewRoot,v8StewTitleHead].filter(Boolean))],
   data:{recipeId:'v8-stew',field:'title',value:'Recovered autumn stew',author:fresh.deviceId,at}}],'v8-stew');
  const beforeV8Shop=await freshContent.readCooking();
  const v8List=createShoppingList(beforeV8Shop.shopping??emptyShoppingState(),{id:'v8-list',cycleId:'v8-cycle',name:'Market',at});
  const v8Shop=appendShoppingItems(v8List,'v8-list',[
   {id:'v8-copy-new',name:'Carrot',recipeId:'v8-stew',ingredientId:'ing-carrot',displayQuantity:'3',at}
  ]);
  await freshContent.saveShoppingCopy({actionId:'v8-shop-link',at,commands:null},beforeV8Shop,v8Shop);
  const freshRootDoc=(await runtime.document()).doc;
  const freshPantrySeed=freshRootDoc.getMap('pantry-index').get('salt');
  const freshPantryField=freshRootDoc.getMap('field-head:'+encodeURIComponent(JSON.stringify(['pantry','salt','name']))).get('effect');
  await freshContent.execute('v8-pantry-edit',[{version:1,kind:'pantry-field',commandId:'v8-pantry-edit',effectId:'v8-pantry-edit',
   dependencyEffectIds:[...new Set([freshPantrySeed,freshPantryField].filter(Boolean))],
   data:{itemId:'salt',field:'name',value:'Roasted sea salt',author:fresh.deviceId,at}}]);
  const v8Files=p=>cookingFiles({runtime:p.runtime,service:p.runtime.disclosure,recipeCatalogVersion:1,allowRecipeSources:true});
  const outboundFiles=await Promise.all((await v8Files(fresh).list()).map(async ({objectId})=>{
   const bytes=await v8Files(fresh).download(objectId);
   return {objectId,bytes,seq:JSON.parse(new TextDecoder().decode(bytes)).header.deviceSequence};
  }));
  outboundFiles.sort((x,y)=>x.seq-y.seq);
  assert.ok(outboundFiles.length>=3);
  for(const survivor of [a,b]){
   const receiver=v8Files(survivor);
   for(const {bytes} of outboundFiles){
    await receiver.receive(bytes);
   }
   survivor.close();survivor.open();
   const reopened=await mount(survivor,await resolveOriginalHousehold({storage:survivor.storage,scope,pin,provider:survivor.provider,
    deviceId:survivor.deviceId,sodium,LoroDoc,paired:{keys:survivor.keys(),useWrapping:survivor.withWrapping}}));
   const reopenedContent=bindHouseholdContent({runtime:reopened,sequences:{reserve:async()=>survivor===a?aSeq++:bSeq++},
    disclosure:reopened.disclosure,shoppingRecipeCopies:true});
   const result=await reopenedContent.readCooking();
   assert.ok(result.recipes.some(r=>r.id==='v8-stew'&&r.title==='Recovered autumn stew'));
   assert.ok(result.shopping.items.some(item=>item.id==='v8-copy-new'&&item.recipeId==='v8-stew'&&item.ingredientId==='ing-carrot'));
   assert.deepEqual(result.pantry.map(item=>item.name),['Roasted sea salt']);
  }
  // Verify disclosure authority resolves the v8 head with all three active devices (a, b, fresh).
  const v8Context=await runtime.disclosure.authority();
  const v8Node=v8Context.verified.nodes.get(v8Context.current.activeHead);
  assert.equal(v8Context.current.activeHead,publication.acceptedHead);
  assert.equal(v8Node.roster.length,3);
  assert.deepEqual(v8Node.devices.filter(d=>d.active).map(d=>d.deviceId).sort(),[a.deviceId,b.deviceId,fresh.deviceId].sort());
  // Verify fresh's native joined sequence counter persists across restart.
  selectedFresh.sequences.close();
  fresh.close();fresh.open();
  openFreshPersistence();
  const selectedAfterRestart=await freshPersistence.selection.openSelected();
  try{
   const nextSeq=await selectedAfterRestart.sequences.reserve(scope.id,'v8-post-restart-seq');
   assert.ok(nextSeq>=outboundFiles.length+1);
  }finally{selectedAfterRestart.sequences.close();}
  // Pre-Wave-2c v8 installs (no enrollment/activation rows) still open read-only without fabricating a counter.
  await openSQLiteTransaction(freshMetaDb)(true,async tx=>{
   await tx.delete(JSON.stringify(['native-household-enrollment',scope.id]));
   await tx.delete(JSON.stringify(['native-household-activation',scope.id]));
  });
  const legacyOpen=await freshPersistence.selection.openSelected();
  try{
   assert.equal(legacyOpen.recoveredReadOnly,true);
   assert.throws(()=>legacyOpen.sequences.reserve(scope.id,'legacy-ro'),/READ_ONLY_WORKSPACE/);
  }finally{legacyOpen.sequences.close();}
  }finally{
   freshPersistence?.close();freshMetaDb?.close();
   await rm(freshDir,{recursive:true,force:true});
  }
 });
});

test('invited multi-adult household exports verified draft-rotation parent for recovery',async()=>{
 const {openNativeWorkspaceWith}=await import('../native/bootstrap-core.mjs');
 const {prepareInitialPolicy,acceptInitialPolicy}=await import('../disclosure/setup.mjs');
 const {mkdtempSync,rmSync}=await import('node:fs');
 const {join}=await import('node:path');
 const {tmpdir}=await import('node:os');
 const dir=mkdtempSync(join(tmpdir(),'invited-recovery-'));
 const masters=new Map();
 const openMaster=n=>({
  exists:async id=>masters.has(`${n}/${id}`),
  ensure:async id=>{if(!masters.has(`${n}/${id}`))masters.set(`${n}/${id}`,sodium.randombytes_buf(32));},
  provision:async id=>{if(masters.has(`${n}/${id}`))throw Error('LOCKED');masters.set(`${n}/${id}`,sodium.randombytes_buf(32));},
  wrap:async(id,p,a)=>{const k=masters.get(`${n}/${id}`);if(!k)throw Error('LOCKED');const nonce=sodium.randombytes_buf(24);return new Uint8Array([...nonce,...sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(p,a,null,nonce,k)]);},
  unwrap:async(id,p,a)=>{const k=masters.get(`${n}/${id}`);if(!k)throw Error('LOCKED');return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null,p.slice(24),a,p.slice(0,24),k);},
  close(){}
 });
 const openDatabase=name=>{
  const db=new DatabaseSync(join(dir,`${name}.sqlite`));
  return {executeSync:(q,p=[])=>{const s=db.prepare(q);return {rows:q.startsWith('SELECT')?s.all(...p):(s.run(...p),[])};},close:()=>db.close()};
 };
 const open=(name,create=false)=>openNativeWorkspaceWith({name,create,openDatabase,openMaster,sodium,LoroDoc,decodeImportBlobMeta,
  randomUUID:()=>crypto.randomUUID(),sha256:async b=>sodium.to_hex(sodium.crypto_generichash(32,b))});
 let alpha,beta,fresh;
 try{
  alpha=await open('inv-alpha',true);
  beta=await open('inv-beta',true);
  fresh=await open('inv-fresh',true);
  await acceptInitialPolicy({service:alpha.disclosure,provider:alpha.disclosureProvider,deviceId:alpha.deviceId,
   policy:await prepareInitialPolicy({service:alpha.disclosure}),explicit:true});
  await alpha.executeHouseholdAction('seed-basil',[{version:1,kind:'pantry-create',commandId:'seed-basil',effectId:'seed-basil',
   dependencyEffectIds:[],data:{itemId:'basil',name:'Invited basil',preference:3,author:alpha.deviceId,at}}]);
  await alpha.householdContent.createRecipe('seed-soup',{id:'inv-soup',title:'Invited soup',portions:2,ingredients:[],steps:[],stepIds:[],createdAt:at,updatedAt:at});
  const sponsor=alpha.householdPairing,joining=beta.householdPairing,houseScope={kind:'household',id:alpha.household.scope.scopeId};
  const delegation=await sponsor.prepareDelegation({explicit:true});
  const {item,eventHash}=await sponsor.prepareInvite({recipient:joining.identity,explicit:true});
  await sponsor.acceptDelegation({agreement:{...delegation.agreement,acceptances:[delegation.acceptance]},explicit:true});
  const {grant,manifest,seed,policyBundle,documents}=await sponsor.prepareGrant({item,explicit:true});
  const ceremony=await sponsor.prepareCeremony({item,grant,manifest,seed,documents,explicit:true});
  const parent=await sponsor.exportParent();
  await joining.acceptParent({bundle:parent,confirmedRootPin:parent.rootPin,confirmedSelectedHead:parent.selectedHead,explicit:true});
  const verified=await joining.verifyOffer({offer:{scope:houseScope,item,grant,ceremony,manifestVersion:5},confirmedHash:ceremony.oob.hash});
  const initiator=sponsor.session({...ceremony,role:'initiator',confirmedHash:ceremony.oob.hash});
  const responder=joining.session({...verified,role:'responder',confirmedHash:ceremony.oob.hash});
  const [oa,ob]=await Promise.all([initiator.initialize(),responder.initialize()]);
  const [ra,rb]=await Promise.all([initiator.respond(ob,0),responder.respond(oa,0)]);
  const [aa,ab]=await Promise.all([initiator.acknowledge(rb,1),responder.acknowledge(ra,1)]);
  await Promise.all([initiator.finish(ab,2),responder.finish(aa,2)]);
  const selection={from:item.event.parentHead,to:eventHash,deviceId:alpha.deviceId,index:parent.state.selections.length};
  selection.signature=sodium.to_hex(await alpha.disclosureProvider.sign(sponsor.identity.signingKey,domain('select-head',{root:parent.rootPin,householdId:houseScope.id,...selection})));
  const published=await sponsor.transfer.publish({item,grant,manifest,seed,policyBundle,documents,
   ceremonies:[{transcript:ceremony.transcript,guard:ceremony.guard,oob:ceremony.oob,context:ceremony.context,messages:(await initiator.evidence()).messages}],
   existingCeremonies:[],selection});
  const inviteBytes=await sponsor.transfer.seal({operationId:published.operationId,recipientDevice:beta.deviceId});
  await joining.transfer.install({scope:houseScope,bytes:inviteBytes,documentSet:verified.documentSet});
  await joining.selection.select(houseScope);
  alpha.close();beta.close();
  alpha=await open('inv-alpha');
  beta=await open('inv-beta');
  await beta.executeHouseholdAction('beta-mint',[{version:1,kind:'pantry-create',commandId:'beta-mint',effectId:'beta-mint',
   dependencyEffectIds:[],data:{itemId:'mint',name:'Beta mint',preference:3,author:beta.deviceId,at}}]);
  const reports=beta.householdCompromise.selected,{confirmation}=await reports.open();
  const reportPlan=await reports.prepare(confirmation,alpha.deviceId);
  const kept=reportPlan.operations.find(op=>op.effectId==='beta-mint');
  assert.ok(kept);
  const {reportHash}=await reports.sign(reportPlan,{suspectDevice:alpha.deviceId,documentId:kept.documentId,objectId:kept.objectId});
  const {draftId}=await reports.saveDraft(confirmation,reportHash,[kept.effectId]);
  const prepared=await beta.householdPairing.draftRotation.prepare({draftId,bindings:[],explicit:true});
  const approved=await beta.householdPairing.draftRotation.approve({proposal:prepared.proposal,publisherParent:prepared.publisherParent,
   confirmed:prepared.confirmation,explicit:true});
  const rotated=await beta.householdPairing.draftRotation.publish({draftId,proposal:approved.proposal,
   confirmed:approved.confirmation,explicit:true});
  beta.close();
  beta=await open('inv-beta');
  assert.equal(beta.household.scope.branchHead,rotated.head);
  const sponsorParent=await beta.householdPairing.exportParent();
  assert.equal(sponsorParent.selectedHead,rotated.head);
  assert.ok(sponsorParent.state.events.some(e=>e.admission?.ceremonies?.length));
  await fresh.householdPairing.acceptParent({bundle:sponsorParent,confirmedRootPin:sponsorParent.rootPin,
   confirmedSelectedHead:sponsorParent.selectedHead,explicit:true});
  // Single-device v7 household can create a brand-new recipe, link a shopping copy, and query disclosure authority.
  assert.equal(beta.householdContent.canCreateRecipe,true);
  assert.equal(beta.householdContent.canLinkRecipeShopping,true);
  await beta.householdContent.createRecipe('beta-curry-create',{
   id:'beta-curry',title:'Beta curry',portions:2,
   ingredients:[{id:'curry-ing',name:'Ginger',amount:'1 tbsp',needsShopping:true}],
   steps:['Simmer'],stepIds:['curry-step'],createdAt:at,updatedAt:at
  });
  const {doc:betaCurryDoc}=await beta.householdContent.readRecipe('beta-curry');
  const betaCurryRoot=betaCurryDoc.getMap('recipe-index').get('beta-curry');
  const betaCurryTitleHead=betaCurryDoc.getMap('field-head:'+encodeURIComponent(JSON.stringify(['recipe','beta-curry','title']))).get('effect');
  await beta.householdContent.execute('beta-curry-rename',[{version:1,kind:'recipe-field',commandId:'beta-curry-rename',effectId:'beta-curry-rename',
   dependencyEffectIds:[...new Set([betaCurryRoot,betaCurryTitleHead].filter(Boolean))],
   data:{recipeId:'beta-curry',field:'title',value:'Spiced beta curry',author:beta.deviceId,at}}],'beta-curry');
  const {emptyShoppingState,createShoppingList,appendShoppingItems}=await import('../../domain/shopping.ts');
  const betaBeforeShop=await beta.householdContent.readCooking();
  const betaList=createShoppingList(betaBeforeShop.shopping??emptyShoppingState(),{id:'beta-list',cycleId:'beta-cycle',name:'Market',at});
  const betaShop=appendShoppingItems(betaList,'beta-list',[{
   id:'beta-copy',name:'Ginger',recipeId:'beta-curry',ingredientId:'curry-ing',displayQuantity:'1 tbsp',at
  }]);
  await beta.householdContent.saveShoppingCopy({actionId:'beta-shop-link',at,commands:null},betaBeforeShop,betaShop);
  const disclosureAuth=await beta.disclosure.authority();
  assert.equal(disclosureAuth.current.activeHead,rotated.head);
  beta.close();
  beta=await open('inv-beta');
  const betaReopened=await beta.householdContent.readCooking();
  assert.ok(betaReopened.recipes.some(r=>r.id==='beta-curry'&&r.title==='Spiced beta curry'));
  assert.ok(betaReopened.shopping.items.some(item=>item.id==='beta-copy'&&item.recipeId==='beta-curry'&&item.ingredientId==='curry-ing'));
  // Deleting an invited recipe in v7 must block public export so its ID is not exposed.
  const {doc:soupDoc}=await beta.householdContent.readRecipe('inv-soup');
  const soupRoot=soupDoc.getMap('recipe-index').get('inv-soup');
  await beta.householdContent.execute('remove-inv-soup',[{version:1,kind:'recipe-field',commandId:'remove-inv-soup',
   effectId:'remove-inv-soup',dependencyEffectIds:[soupRoot],
   data:{recipeId:'inv-soup',field:'removed',value:true,author:beta.deviceId,at}}],'inv-soup');
  await assert.rejects(()=>beta.householdPairing.exportParent(),/REMOVED_RECIPE_HISTORY/);
 }finally{
  alpha?.close();beta?.close();fresh?.close();
  rmSync(dir,{recursive:true,force:true});
 }
});
