import {createShoppingRecipeSourceVerifier} from './shopping-recipe-source.mjs';
import {createSourceVerifier} from './source-proof.mjs';
import {validate} from '../domain/registry.mjs';
import {parseInstant} from '../domain/inventory.mjs';
const MAX_FUTURE_IMPORT_SKEW_MS=24*60*60*1000;
function checkInventoryClock(command,{local=false}={}){
 if(!command?.kind?.startsWith('inventory-'))return;
 if(parseInstant(command.data?.at)>Date.now()+MAX_FUTURE_IMPORT_SKEW_MS){
  throw Error(local?'Check your device clock before saving inventory changes.':'MALFORMED_COMMAND');
 }
}
// Seals real Loro updates with the exact source-policy ancestry authenticated in
// a v2 envelope, then commits document, outbound bytes and provenance together.
const cookingKinds=new Set(['recipe-create','recipe-field','recipe-ingredient-add','recipe-ingredient-field','recipe-step-add','recipe-step-field','pantry-create','pantry-field','inventory-item-create','inventory-count','inventory-item-merge','inventory-transfer','shopping-list-create','shopping-cycle-start','shopping-item-put','shopping-item-create','shopping-item-field','shopping-list-field','purchase','purchase-correction']);
const must=r=>{if(!r.ok)throw Error(typeof r.error==='string'?r.error:r.error.code);return r.value};
async function writeContext(runtime,service){const context=await service.authority(),active=must(await runtime.storage.readDisclosureActive(runtime.scope.scopeId));if(active===null)return {context,record:null,expectedActiveHash:null};const saved=await service.validateStored(active,context);return {context,record:saved.policy.checkpoint===context.current.activeHead?saved:null,expectedActiveHash:active}}
/** Recover only a complete, byte-identical saved action; this never authorizes a new write. */
export async function recoverCookingBatchWithPolicy({runtime,service,operationId,items}) {
 const previous=must(await runtime.storage.getLocalOperation(runtime.scope.scopeId,operationId));if(!previous)return null;
 const registry=await import('../domain/registry.mjs'),commit=previous.commit;if(commit.commands.length!==items.length||commit.outbound.length!==items.length||commit.expectedAuthority?.record?.acceptedParent!==runtime.scope.branchHead)throw Error('CONFLICT');
 const refs=await service.historicalSigningRefs(runtime.scope.branchHead);
 for(let i=0;i<items.length;i++){const command=registry.validate(items[i].command),stored=commit.commands[i],entry=commit.outbound[i],opened=await runtime.codec.openContent(entry.object.bytes,refs),h=opened.header,source=must(await runtime.storage.readDisclosureSource(runtime.scope.scopeId,command.effectId));let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.value))}catch{throw Error('CONFLICT')}if(payload?.version!==1||JSON.stringify(Array.from(registry.bytes(registry.validate(payload.command))))!==JSON.stringify(Array.from(registry.bytes(command))))throw Error('CONFLICT');if(opened.object.id!==entry.object.id||![2,3,4].includes(h.version)||h.deviceSequence!==items[i].deviceSequence||h.authorDevice!==runtime.scope.authorDevice||h.scopeId!==runtime.scope.scopeId||h.documentId!==runtime.scope.documentId||h.documentGeneration!==runtime.scope.documentGeneration||h.branchHead!==runtime.scope.branchHead||h.epochId!==runtime.scope.epochId||h.suiteId!==runtime.scope.suiteId||JSON.stringify(h.policyHashes)!==JSON.stringify(runtime.scope.policyHashes)||JSON.stringify(h.semanticEffectIds)!==JSON.stringify([command.effectId])||JSON.stringify(h.sourceEffectIds)!==JSON.stringify([...command.dependencyEffectIds].sort())||stored.commandId!==command.commandId||stored.effectId!==command.effectId||stored.documentId!==runtime.scope.documentId||JSON.stringify(Array.from(stored.payload))!==JSON.stringify(Array.from(registry.bytes(command)))||!source||source.commandId!==command.commandId||source.objectId!==entry.object.id||JSON.stringify(Array.from(source.envelope))!==JSON.stringify(Array.from(entry.object.bytes))||JSON.stringify(source.policyHashes)!==JSON.stringify(h.disclosurePolicyHashes))throw Error('CONFLICT');}
 return {outcome:previous.outcome,replayed:true};
}
export async function commitCookingWithPolicy({runtime,service,input}) {
 if(runtime.authority?.activatedPolicy||runtime.authority?.draftRotation&&!runtime.draftRotationWritable)throw Error('SOURCE_PROVENANCE_REQUIRED');
 input=structuredClone(input);if(!cookingKinds.has(input?.command?.kind))throw Error('INVALID_AUTHORITY');const previous=await recoverCookingBatchWithPolicy({runtime,service,operationId:input.operationId,items:[{command:input.command,deviceSequence:input.deviceSequence}]});if(previous)return previous;checkInventoryClock(input.command,{local:true});const {context,record,expectedActiveHash}=await writeContext(runtime,service);
 if(runtime.scope.scopeId!==context.resolved.scope.scopeId||runtime.scope.branchHead!==context.resolved.scope.branchHead)throw Error('INVALID_AUTHORITY');
 const verifyRecipeSource=createShoppingRecipeSourceVerifier({runtime,service,context,local:true});
 const linked=await verifyRecipeSource(validate(input.command));
 const sourceEffects=[...input.command.dependencyEffectIds].sort(),policies=new Set(record?[record.policyHash]:[]),verifySource=createSourceVerifier({runtime,service,context,allowIncomplete:true,allowOwnDeviceBaseline:true});let incomplete=!record;
 for(const id of sourceEffects){const source=linked?.sources.get(id)??await verifySource(id);incomplete||=!!source.incomplete;for(const h of source.policies)policies.add(h)}
 const prepared=await runtime.prepare(input,verifyRecipeSource,{withDisclosurePolicy:true});if(prepared.previous)throw Error('CONFLICT');
 const opened=await runtime.codec.openContent(prepared.commit.outbound[0].object.bytes,context.resolved.signingKeyRefs);
 const version=['shopping-item-create','shopping-item-field','shopping-list-field'].includes(input.command.kind)?4:incomplete?3:2;const header={...opened.header,version,disclosurePolicyHash:record?.policyHash??null,disclosurePolicyHashes:[...policies].sort(),sourceEffectIds:sourceEffects,...(version===4?{disclosureIncomplete:incomplete}:incomplete?{disclosureIncomplete:true}:{})};
 const object=await runtime.codec.sealContent(header,opened.value,runtime.keyRef,context.resolved.signingKeyRefs[runtime.scope.authorDevice]);
 prepared.commit.outbound[0].object=object;
 const publication=await runtime.recipePublication(input.command,prepared.commit.expectedAuthority);
 return must(await runtime.storage.commitLocalWithDisclosurePolicy(prepared.commit,record?.policyHash??null,expectedActiveHash,publication,prepared.recipeSourceReceipt?[prepared.recipeSourceReceipt]:[]));
}
/** Complete authenticated cooking header binding, before retaining incoming bytes. */
export function validateCookingHeader(opened,itemId,s){
 const h=opened.header,same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 if(opened.object.id!==itemId||![2,3,4].includes(h.version)||h.scopeId!==s.scopeId||h.documentId!==s.documentId||h.documentGeneration!==s.documentGeneration||h.branchHead!==s.branchHead||h.epochId!==s.epochId||h.suiteId!==s.suiteId||!same(h.policyHashes,s.policyHashes)||!s.acceptedAuthors.includes(h.authorDevice)||h.payloadKind!=='loro-update-v1'||h.semanticEffectIds.length!==1)throw Error('INVALID_AUTHORITY');
}
/** Validate signed command and update identities without reading local state. */
export function decodeCookingPayload({value,header}){
 let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(value))}catch{throw Error('MALFORMED_UPDATE')}
 if(!payload||Object.keys(payload).sort().join(',')!=='command,update,version'||payload.version!==1||!Array.isArray(payload.update)||!payload.update.every(x=>Number.isInteger(x)&&x>=0&&x<=255))throw Error('MALFORMED_UPDATE');
 const command=validate(payload.command);
 if(!cookingKinds.has(command.kind)||command.data.author!==undefined&&command.data.author!==header.authorDevice)throw Error('INVALID_AUTHORITY');
 if(command.effectId!==header.semanticEffectIds[0]||JSON.stringify([...command.dependencyEffectIds].sort())!==JSON.stringify(header.sourceEffectIds))throw Error('MALFORMED_UPDATE');
 return {command,update:payload.update};
}
/** Authenticate, validate and import a v2 source-policy envelope atomically. */
export async function importCookingWithPolicy({runtime,service,item,recipeCatalogVersion=null}) {
 if(runtime.authority?.activatedPolicy||runtime.authority?.draftRotation&&!runtime.draftRotationWritable)throw Error('SOURCE_PROVENANCE_REQUIRED');
 item=structuredClone(item);if(!item||typeof item.itemId!=='string'||!(item.bytes instanceof Uint8Array))throw Error('MALFORMED_UPDATE');
 const registry=await import('../domain/registry.mjs');
 const readSaved=async()=>must(await runtime.storage.getDisclosureImport(runtime.scope.scopeId,item.itemId));
 async function replay(saved){const c=saved.commit,command=c.commands[0],source=saved.source,s=runtime.scope;if(source.objectId!==item.itemId||JSON.stringify(Array.from(source.envelope))!==JSON.stringify(Array.from(item.bytes)))throw Error('CONFLICT');let raw;try{raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(item.bytes))}catch{throw Error('MALFORMED_UPDATE')}const refs=await service.historicalSigningRefs(raw?.header?.branchHead),opened=await runtime.codec.openContent(item.bytes,refs),h=opened.header;let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(opened.value))}catch{throw Error('MALFORMED_UPDATE')}if(opened.object.id!==item.itemId||![2,3,4].includes(h.version)||h.scopeId!==s.scopeId||h.documentId!==s.documentId||h.documentGeneration!==s.documentGeneration||h.branchHead!==s.branchHead||h.epochId!==s.epochId||h.suiteId!==s.suiteId||c.expectedAuthority?.record?.acceptedParent!==h.branchHead||h.payloadKind!=='loro-update-v1'||(payload?.command?.data?.author!==undefined&&payload.command.data.author!==h.authorDevice)||JSON.stringify(h.policyHashes)!==JSON.stringify(s.policyHashes)||JSON.stringify(h.semanticEffectIds)!==JSON.stringify([command.effectId])||JSON.stringify(h.sourceEffectIds)!==JSON.stringify([...command.dependencyEffectIds].sort())||JSON.stringify(h.disclosurePolicyHashes)!==JSON.stringify(source.policyHashes)||payload?.version!==1||JSON.stringify(Array.from(registry.bytes(registry.validate(payload.command))))!==JSON.stringify(Array.from(command.payload)))throw Error('CONFLICT');return {outcome:saved.outcome,replayed:true};}
 const saved=await readSaved();
 if(saved)return replay(saved);
 const {context,record,expectedActiveHash}=await writeContext(runtime,service),auth=await runtime.authorization();
 if(!runtime.storage.compromise)throw Error('QUARANTINE_UNAVAILABLE');
 const opened=await runtime.codec.openContent(item.bytes,auth.signingKeyRefs),h=opened.header,s=runtime.scope;
 if(await runtime.storage.compromise.isQuarantined(s.scopeId,h.authorDevice)){
  const completed=await readSaved();
  if(completed)return replay(completed);
  throw Error('QUARANTINED');
 }
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 validateCookingHeader(opened,item.itemId,s);
 const alreadyApplied=must(await runtime.storage.getInboxApplication(s.scopeId,item.itemId));
 for(const policyHash of h.disclosurePolicyHashes)await service.validateStored(policyHash,context);
 const {command,update:encodedUpdate}=decodeCookingPayload(opened);runtime.assertRecipeCommand(command);
 checkInventoryClock(command);
 if(command.data.recipeSource && recipeCatalogVersion!==1)throw Error('UNSUPPORTED_VERSION');
 if((h.version===2||h.version===4&&!h.disclosureIncomplete)&&(record?.policyHash??null)!==h.disclosurePolicyHash&&!alreadyApplied){const staged=must(await runtime.storage.listStagedInbox(s.scopeId)).find(x=>x.itemId===item.itemId);if(!staged||!same(Array.from(staged.bytes),Array.from(item.bytes)))throw Error('STAGED_BYTES_MISMATCH');must(await runtime.storage.markDisclosurePending(auth.expectedAuthority,item.itemId,item.bytes,h.authorDevice));return {status:'pending',reason:'POLICY_GOVERNANCE_UNPROVEN',itemId:item.itemId};}
 const applied=alreadyApplied;if(applied){const source=must(await runtime.storage.readDisclosureSource(s.scopeId,command.effectId));if(!source||source.commandId!==command.commandId||!same(source.policyHashes,h.disclosurePolicyHashes)||!same(Array.from(source.envelope),Array.from(item.bytes)))throw Error('CORRUPT');return {outcome:applied.outcome,replayed:true};}
 const update=Uint8Array.from(encodedUpdate),meta=runtime.inspectUpdate(update);if(meta.peer!==s.authorPeers[h.authorDevice]||!same(meta.predecessors,h.predecessorRefs))throw Error('MALFORMED_UPDATE');
 const {doc,revision}=await runtime.document();
 let prior;try{prior=doc.forkAt(meta.frontiers)}catch{throw Error('MISSING_DEPENDENCY')}
 const verifier=prior.forkAt(meta.frontiers),start=verifier.oplogVersion(),checked=verifier.import(update);
 if(checked.pending?.size)throw Error('MISSING_DEPENDENCY');
 registry.validateOperations(command,verifier.exportJsonUpdates(start,undefined,false).changes);
 if(['shopping-item-create','shopping-item-field','shopping-list-field'].includes(command.kind)&&h.version!==4)throw Error('UNSUPPORTED_VERSION');
 const linked=await createShoppingRecipeSourceVerifier({runtime,service,context})(command,auth.expectedAuthority);
 registry.checkPreconditions(prior,command,{importing:true,recipeSource:linked?.source});
 registry.checkShoppingCompatibility(doc,command);
 const incomplete=h.version===3||h.version===4&&h.disclosureIncomplete;
 const verifySource=createSourceVerifier({runtime,service,context,allowIncomplete:incomplete,allowOwnDeviceBaseline:true});
 for(const dep of command.dependencyEffectIds){
  const source=linked?.sources.get(dep)??await verifySource(dep);
  if(source.incomplete&&!incomplete)throw Error('INCOMPLETE_PROVENANCE');
  if(source.policies.some(hash=>!h.disclosurePolicyHashes.includes(hash)))throw Error('INVALID_SOURCE_PROOF');
 }
 const imported=doc.import(update);if(imported.pending?.size)throw Error('MISSING_DEPENDENCY');
 if(linked){
  const applied=doc.getMap('domain-effects').get(command.effectId);
  if(!applied?.command||!same(Array.from(registry.bytes(applied.command)),Array.from(registry.bytes(command))))throw Error('CONFLICT');
 }
 const commit={version:2,scopeId:s.scopeId,operationId:`import:${item.itemId}`,expectedAuthority:auth.expectedAuthority,itemId:item.itemId,documents:[{documentId:s.documentId,bytes:doc.export({mode:'snapshot'}),expectedRevision:revision}],commands:[{version:1,commandId:command.commandId,effectId:command.effectId,documentId:s.documentId,kind:command.kind,payload:registry.bytes(command),dependencyEffectIds:command.dependencyEffectIds}],effectIds:h.semanticEffectIds};
 const publication=await runtime.recipePublication(command,auth.expectedAuthority);
 return must(await runtime.storage.commitImportWithDisclosurePolicy(commit,h,{objectId:opened.object.id,bytes:new Uint8Array(item.bytes)},expectedActiveHash,publication,linked?[linked.receipt]:[]));
}
/** Ordered actions in one document retain every command's signed source policy
 * ancestry while the final document and all outbound objects commit together. */
export async function commitCookingBatchWithPolicy({runtime,service,operationId,items}) {
 if(runtime.authority?.activatedPolicy||runtime.authority?.draftRotation&&!runtime.draftRotationWritable)throw Error('SOURCE_PROVENANCE_REQUIRED');
 const {OfflineRuntime}=await import('../engine/runtime.mjs'),registry=await import('../domain/registry.mjs');items=structuredClone(items);
 if(!Array.isArray(items)||!items.length||items.some(i=>!cookingKinds.has(i?.command?.kind)))throw Error('INVALID_AUTHORITY');
 const previous=await recoverCookingBatchWithPolicy({runtime,service,operationId,items});if(previous)return previous;for(const item of items)checkInventoryClock(item.command,{local:true});const {context,record,expectedActiveHash}=await writeContext(runtime,service);
 const verifyRecipeSource=createShoppingRecipeSourceVerifier({runtime,service,context,local:true});
 const staged=new Map(),verifySource=createSourceVerifier({runtime,service,context,allowIncomplete:true,allowOwnDeviceBaseline:true});
 const codec={...runtime.codec,sealContent:async(header,payload,keyRef,signingKeyRef)=>{
  let decoded;try{decoded=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(payload))}catch{throw Error('MALFORMED_UPDATE')}
  const command=registry.validate(decoded.command);
  if(!cookingKinds.has(command.kind)||command.effectId!==header.semanticEffectIds[0])throw Error('INVALID_AUTHORITY');
  const linked=await verifyRecipeSource(command);
  const policies=new Set(record?[record.policyHash]:[]),deps=[...command.dependencyEffectIds].sort();
  let incomplete=!record;
  for(const id of deps){
   const source=linked?.sources.get(id)??staged.get(id)??await verifySource(id);
   incomplete||=!!source.incomplete;
   for(const hash of source.policies)policies.add(hash);
  }
  const values=[...policies].sort();
  staged.set(command.effectId,{policies:values,incomplete});
  const version=['shopping-item-create','shopping-item-field','shopping-list-field'].includes(command.kind)?4:incomplete?3:2;
  return runtime.codec.sealContent({...header,version,disclosurePolicyHash:record?.policyHash??null,
   disclosurePolicyHashes:values,sourceEffectIds:deps,
   ...(version===4?{disclosureIncomplete:incomplete}:incomplete?{disclosureIncomplete:true}:{})},payload,keyRef,signingKeyRef);
 }};
 const storage=Object.create(runtime.storage);
 storage.commitLocal=async (commit,recipeSourceReceipts)=>{
  const publication=await runtime.recipePublication(items[0].command,commit.expectedAuthority);
  return runtime.storage.commitLocalWithDisclosurePolicy(commit,record?.policyHash??null,expectedActiveHash,publication,recipeSourceReceipts);
 };
 const worker=new OfflineRuntime({storage,codec,LoroDoc:runtime.LoroDoc,decodeImportBlobMeta:runtime.decodeImportBlobMeta,scope:runtime.scope,keyRef:runtime.keyRef,authority:runtime.authority,recipeId:runtime.recipeId,recipeCreation:runtime.recipeCreation});return worker.executeBatch({operationId,items},verifyRecipeSource,{withDisclosurePolicy:true});
}
