import {MAX_OBJECT} from '../transport/adapter.mjs';
import {decodeCookingPayload,importCookingWithPolicy,validateCookingHeader} from '../disclosure/cooking.mjs';
import {commandRecipeId} from '../domain/recipe-document.mjs';
import {openSelectedRecipeCatalog} from './selected-recipe-catalog.mjs';
import {hasRecipeDelivery} from './installed-recipe-delivery.mjs';
const must=r=>{if(!r.ok)throw Error(typeof r.error==='string'?r.error:r.error.code);return r.value};
/** A user-selected encrypted object is staged durably before the authorized
 * runtime applies it. Staged bytes survive missing dependencies and failures. */
export function cookingFiles({runtime,service,recipeCatalogVersion=/** @type {1|null} */ (null),allowRecipeSources=recipeCatalogVersion===1}){
 if(recipeCatalogVersion!==null && recipeCatalogVersion!==1)throw Error('UNSUPPORTED_VERSION');
 const {scopeId,branchHead,epochId,documentId}=runtime.scope;
 const delivery=runtime.authority?.recipeDelivery;
 const onBranch=value=>value?.branchHead===branchHead&&value?.epochId===epochId;
 const onRoute=(header,members)=>recipeCatalogVersion===null
  ? header?.documentId===documentId
  : !members||members.some(member=>member.documentId===header?.documentId);
 const decoder=new TextDecoder('utf-8',{fatal:true});
 const outbound=async members=>must(await runtime.storage.listOutboundObjects(scopeId)).filter(row=>
  onBranch(row)&&(recipeCatalogVersion===1&&!members||onRoute(JSON.parse(decoder.decode(row.bytes)).header,members)));
 async function authorizedMembers(includeCreated=true){
  if(runtime.authority?.installedSet||runtime.authority?.draftRotation){
   const {members}=await runtime.authorization();
   if(!delivery||!includeCreated)return members;
   const {entries}=await openSelectedRecipeCatalog(runtime);
   return [...members,...entries];
  }
  await runtime.authorize();
 }
 const cookingSource=({source,cursor})=>source===`file:${cursor}`||source===`direct:${cursor}`;
 async function list(){return (await outbound(await authorizedMembers())).map(x=>({objectId:x.objectId}));}
 async function download(objectId){
  if(typeof objectId!=='string'||!objectId)throw Error('MALFORMED');
  const row=(await outbound(await authorizedMembers())).find(x=>x.objectId===objectId);
  if(!row)throw Error('INVALID_AUTHORITY');
  if(delivery&&hasRecipeDelivery(row.bytes))await delivery.authorizeDownload(runtime,row.bytes,row.objectId,await runtime.authorization());
  return new Uint8Array(row.bytes);
 }
 async function verifyRoute(bytes,expectedId,expectedAuthor){
  if(runtime.authority?.draftRotation&&!runtime.draftRotationWritable)throw Error('READ_ONLY_WORKSPACE');
  if(!(bytes instanceof Uint8Array))throw Error('MALFORMED');
  if(bytes.length>MAX_OBJECT)throw Error('TOO_LARGE');
  const auth=await runtime.authorization(),opened=await runtime.codec.openContent(bytes,auth.signingKeyRefs);
  if(auth.members&&expectedAuthor!==undefined&&
     !auth.members.some(member=>member.documentId===opened.header.documentId))throw Error('UNSUPPORTED_VERSION');
  let target=runtime,recipe=null,command;
  if(recipeCatalogVersion===1&&opened.header.documentId!==runtime.scope.documentId){
   ({command}=decodeCookingPayload(opened));
   const recipeId=commandRecipeId(command);
   if(!recipeId||command.data.author!==opened.header.authorDevice)throw Error('INVALID_RECIPE_DOCUMENT');
   target=await runtime.forRecipe(recipeId);
   recipe={id:recipeId,create:command.kind==='recipe-create'};
  }
  validateCookingHeader(opened,expectedId??opened.object.id,target.scope);
  if(!allowRecipeSources||auth.members||expectedAuthor!==undefined){
   command??=decodeCookingPayload(opened).command;
   if((!allowRecipeSources||expectedAuthor!==undefined)&&command.data.recipeSource)throw Error('UNSUPPORTED_VERSION');
   target.assertRecipeCommand(command);
  }
  if(expectedAuthor!==undefined&&opened.header.authorDevice!==expectedAuthor)throw Error('INVALID_AUTHORITY');
  return {target,recipe,members:auth.members,object:{...opened.object,authorDevice:opened.header.authorDevice,expectedAuthority:auth.expectedAuthority}};
 }
 const verifyUnderAuthority=async(...args)=>(await verifyRoute(...args)).object;
 const applyStaged=async item=>{
  if(recipeCatalogVersion===null)return importCookingWithPolicy({runtime,service,item});
  const {target,recipe,members}=await verifyRoute(item.bytes,item.itemId);
  if(recipe&&!recipe.create&&!members){
   const selected=await openSelectedRecipeCatalog(runtime,recipe.id);
   if(!selected.children.has(recipe.id))throw Error('MISSING_DEPENDENCY');
  }
  return importCookingWithPolicy({runtime:target,service,item,recipeCatalogVersion:allowRecipeSources?recipeCatalogVersion:null});
 };
 async function stage(bytes,id,expectedAuthority,authorDevice){
  const source=`file:${id}`,cursors=must(await runtime.storage.listCursors(scopeId));
  const expectedCursor=cursors.find(x=>x.source===source)?.cursor??null;
  must(await runtime.storage.stageInbox({scopeId,object:{id,bytes},source,expectedCursor,cursor:id},expectedAuthority,authorDevice));
 }
 const applyCreation=(bytes,stageFile,itemId)=>delivery.receive(runtime,bytes,async(target,opened,auth,verifyRetained)=>{
  const {id}=opened.object;
  if(itemId!==undefined&&id!==itemId)throw Error('INVALID_PROOF');
  if(stageFile)await stage(bytes,id,auth.expectedAuthority,opened.header.authorDevice);
  const result=await importCookingWithPolicy({runtime:target,service,item:{itemId:id,bytes}});
  if(result.replayed)await verifyRetained();
  return result;
 });
 async function receive(raw){
  if(!(raw instanceof Uint8Array))throw Error('MALFORMED');
  if(raw.length>MAX_OBJECT)throw Error('TOO_LARGE');
  const bytes=new Uint8Array(raw);
  if(delivery&&hasRecipeDelivery(bytes))return applyCreation(bytes,true);
  const {id,expectedAuthority,authorDevice}=await verifyUnderAuthority(bytes);
  await stage(bytes,id,expectedAuthority,authorDevice);
  return applyStaged({itemId:id,bytes});
 }
 async function pending(){
  const members=await authorizedMembers();
  const [cursors,items,policyPending]=await Promise.all([runtime.storage.listCursors(scopeId),runtime.storage.listStagedInbox(scopeId),runtime.storage.listDisclosurePending(scopeId)]);
  const reasons=new Map(must(policyPending).map(x=>[x.objectId,x.reason])),sources=new Set(must(cursors).filter(cookingSource).map(x=>x.cursor)),pending=[];
  for(const item of must(items)){
   if(!sources.has(item.itemId))continue;
   const {header}=JSON.parse(decoder.decode(item.bytes));
   if(!onBranch(header)||(!onRoute(header,members)&&!(delivery&&hasRecipeDelivery(item.bytes)))||
      must(await runtime.storage.getInboxApplication(scopeId,item.itemId)))continue;
   const quarantined=await runtime.storage.compromise.isQuarantined(scopeId,header.authorDevice);
   pending.push({itemId:item.itemId,reason:quarantined?'QUARANTINED':reasons.get(item.itemId)??null});
  }
  return pending;
 }
 async function retry(itemId){await runtime.authorize();const items=must(await runtime.storage.listStagedInbox(scopeId)),item=items.find(x=>x.itemId===itemId);if(!item)throw Error('MISSING_UPDATE');const sources=must(await runtime.storage.listCursors(scopeId));if(!sources.some(x=>x.cursor===itemId&&cookingSource(x)))throw Error('INVALID_AUTHORITY');return delivery&&hasRecipeDelivery(item.bytes)?applyCreation(item.bytes,false,itemId):applyStaged(item);}
 async function directBatch(peerId,limit,attempts) {
  const members=await authorizedMembers(false);
  const [rows,states]=await Promise.all([outbound(members),runtime.storage.listReceiptStates(scopeId)]);
  const receipts=new Map(must(states).filter(x=>x.destination==='peer'&&x.recipientId===peerId).map(x=>[x.objectId,x.state]));
  const queued=rows.filter(row=>receipts.get(row.objectId)!=='applied');
  if(allowRecipeSources){
   const refs=(await runtime.authorization()).signingKeyRefs;
   for(let i=queued.length-1;i>=0;i--){
    const row=queued[i];
    if(JSON.parse(decoder.decode(row.bytes)).header.version!==4)continue;
    const opened=await runtime.codec.openContent(row.bytes,refs);
    if(decodeCookingPayload(opened).command.data.recipeSource)queued.splice(i,1);
   }
  }
  const pending=queued.map(row=>{
   const {header}=JSON.parse(decoder.decode(row.bytes));
   if(header.authorDevice!==runtime.scope.authorDevice||!Number.isSafeInteger(header.deviceSequence))throw Error('CORRUPT');
   return {...row,sequence:header.deviceSequence,attempts:attempts.get(row.objectId)??(receipts.get(row.objectId)==='stored'?1:0)};
  });
  // Keep each pass in writer order while giving untried updates a turn.
  pending.sort((a,b)=>a.attempts-b.attempts||a.sequence-b.sequence);
  return {objects:pending.slice(0,limit),more:pending.length>limit};
 }
 return {list,download,receive,pending,retry,verify:verifyUnderAuthority,applyStaged,directBatch};
}
