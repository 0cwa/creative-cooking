import assert from 'node:assert/strict';
import {bindHouseholdContent} from './household-content.mjs';
import {cookingFiles} from './cooking-file.mjs';
import {planRecipeAction} from './recipe-actions.mjs';
import {disclosureService} from '../disclosure/service.mjs';

const must=result=>{
 assert.equal(result.ok,true,JSON.stringify(result.error));
 return result.value;
};
const headerOf=bytes=>JSON.parse(new TextDecoder().decode(bytes)).header;
const recipeId='retention-recipe';
const pantryId='retention-pantry';
const at='2026-03-01T00:00:00Z';

export async function assertWritableDraftRotation({mountSponsor,mountRecipient,staleSponsor,removed,oldUpdate,releaseAgain,policyHash}) {
 const mount=async (open,sequences)=>{
  const runtime=await open();
  const {rootPin,provider,draftRotation}=runtime.authority;
  const scope={kind:'household',id:runtime.scope.scopeId};
  const disclosure=disclosureService({storage:runtime.storage,scope,rootPin,provider,deviceId:runtime.scope.authorDevice,
   draftRotation:{...draftRotation.options,LoroDoc:runtime.LoroDoc}});
  return {runtime,content:bindHouseholdContent({runtime,sequences,disclosure}),
   files:cookingFiles({runtime,service:disclosure,recipeCatalogVersion:1,allowRecipeSources:false})};
 };
 let sponsorSequence=20,recipientSequence=20;
 const sponsorSequences={reserve:async()=>++sponsorSequence},recipientSequences={reserve:async()=>++recipientSequence};
 let sponsor=await mount(mountSponsor,sponsorSequences),recipient=await mount(mountRecipient,recipientSequences);
 const selected=sponsor.runtime.scope,scopeId=selected.scopeId;
 const retained=must(await sponsor.runtime.storage.getLocalOperation(scopeId,pantryId));
 const previousOutbox=must(await sponsor.runtime.storage.listOutboundObjects(scopeId));
 const previousInbox=must(await sponsor.runtime.storage.listStagedInbox(scopeId));
 const staleContent=bindHouseholdContent({runtime:staleSponsor,disclosure:{},
  sequences:{reserve:async()=>assert.fail('stale writer allocated a sequence')}});
 const staleFiles=cookingFiles({runtime:staleSponsor,service:{}});
 assert.equal(sponsor.content.canCreateRecipe,false);
 assert.equal(sponsor.content.canLinkRecipeShopping,false);
 const newItem={version:1,kind:'pantry-create',commandId:'stale-rotation-item',effectId:'stale-rotation-item',
  dependencyEffectIds:[],data:{itemId:'stale-item',name:'Stale item',preference:3,author:selected.authorDevice,at}};
 await assert.rejects(()=>staleContent.execute('stale-rotation-action',[newItem]),/INVALID_ROTATION/);
 await assert.rejects(()=>staleFiles.list(),/INVALID_ROTATION/);
 await assert.rejects(()=>sponsor.runtime.executeBatch({operationId:'raw-v1-bypass',items:[{deviceSequence:99,
  command:{version:1,kind:'pantry-create',commandId:'raw-v1-bypass',effectId:'raw-v1-bypass',dependencyEffectIds:[],
   data:{itemId:'raw-v1-bypass',name:'Bypass',preference:3,author:selected.authorDevice,at}}}]},undefined,{withDisclosurePolicy:true}),/CONFLICT/);
 await assert.rejects(()=>sponsor.files.receive(oldUpdate.bytes),/INVALID_/);
 assert.deepEqual(must(await sponsor.runtime.storage.listOutboundObjects(scopeId)),previousOutbox);
 assert.deepEqual(must(await sponsor.runtime.storage.listStagedInbox(scopeId)),previousInbox);
 assert.deepEqual(await sponsor.files.list(),[]);

 async function editTitle(title,id) {
  const before=(await sponsor.content.readCooking()).recipes.find(row=>row.id===recipeId);
  const {doc}=await sponsor.content.readRecipe(recipeId);
  const commands=planRecipeAction({doc,before,after:{...before,title},actionId:id,author:selected.authorDevice,at});
  await sponsor.content.execute(id,commands,recipeId);
  const saved=must(await sponsor.runtime.storage.getLocalOperation(scopeId,id));
  assert.equal(saved.commit.outbound.length,1);
  return saved.commit.outbound[0].object.id;
 }
 const firstId=await editTitle('Beans and rice','rotated-title-first');
 const secondId=await editTitle('Beans and greens','rotated-title-second');
 const first=await sponsor.files.download(firstId),second=await sponsor.files.download(secondId);
 const recipeDocument=(await sponsor.content.readRecipe(recipeId)).scope.documentId;
 const {signingKeyRefs}=await sponsor.runtime.authorization();
 for(const [bytes,sequence] of [[first,21],[second,22]]){
  const h=headerOf(bytes);
  assert.equal(h.documentId,recipeDocument);
  assert.equal(h.documentGeneration,selected.documentGeneration);
  assert.equal(h.branchHead,selected.branchHead);
  assert.equal(h.epochId,selected.epochId);
  assert.equal(h.deviceSequence,sequence);
  assert.deepEqual(h.disclosurePolicyHashes,[policyHash]);
  assert.equal(h.disclosureIncomplete,true);
  await assert.rejects(()=>removed.codec.openContent(bytes,signingKeyRefs));
 }
 await assert.rejects(()=>recipient.files.receive(second),/MISSING_DEPENDENCY/);
 assert.deepEqual(await recipient.files.pending(),[{itemId:secondId,reason:null}]);
 recipient=await mount(mountRecipient,recipientSequences);
 assert.deepEqual(await recipient.files.pending(),[{itemId:secondId,reason:null}]);
 await recipient.files.receive(first);
 await recipient.files.retry(secondId);
 assert.deepEqual(await recipient.files.pending(),[]);

 const {doc}=await recipient.runtime.document();
 const baseline=doc.getMap('pantry-index').get(pantryId);
 const field=doc.getMap('field-head:'+encodeURIComponent(JSON.stringify(['pantry',pantryId,'name']))).get('effect');
 const pantryEdit={version:1,kind:'pantry-field',commandId:'rotated-pantry-edit',effectId:'rotated-pantry-edit',
  dependencyEffectIds:[...new Set([baseline,field].filter(Boolean))],data:{itemId:pantryId,field:'name',
   value:'Black beans',author:recipient.runtime.scope.authorDevice,at}};
 await recipient.content.execute('rotated-pantry-edit',[pantryEdit]);
 assert.equal((await recipient.content.execute('rotated-pantry-edit',[pantryEdit])).replayed,true);
 const [{objectId}]=await recipient.files.list();
 const rootUpdate=await recipient.files.download(objectId),header=headerOf(rootUpdate);
 assert.equal(header.documentId,selected.documentId);
 assert.equal(header.branchHead,selected.branchHead);
 assert.equal(header.epochId,selected.epochId);
 assert.equal(header.documentGeneration,selected.documentGeneration);
 await sponsor.files.receive(rootUpdate);
 const beforeRejectedLink=must(await sponsor.runtime.storage.listOutboundObjects(scopeId));
 await assert.rejects(()=>sponsor.content.execute('rotated-recipe-link',[
  {version:1,kind:'shopping-list-create',commandId:'rot-list',effectId:'rot-list',dependencyEffectIds:[],
   data:{listId:'rot-list',cycleId:'rot-cycle',name:'Market',at}},
  {version:1,kind:'shopping-item-create',commandId:'rot-link',effectId:'rot-link',dependencyEffectIds:['rot-list'],
   data:{listId:'rot-list',cycleId:'rot-cycle',itemId:'rot-item',name:'Carrot',checked:false,recipeId,ingredientId:null,
    displayQuantity:null,displayUnit:null,author:selected.authorDevice,at}}
 ]),/UNSUPPORTED_VERSION/);
 assert.deepEqual(must(await sponsor.runtime.storage.listOutboundObjects(scopeId)),beforeRejectedLink);

 sponsor=await mount(mountSponsor,sponsorSequences);
 recipient=await mount(mountRecipient,recipientSequences);
 for(const {runtime,content} of [sponsor,recipient]){
  assert.equal(runtime.scope.branchHead,selected.branchHead);
  const cooking=await content.readCooking();
  assert.equal(cooking.recipes.find(row=>row.id===recipeId).title,'Beans and greens');
  assert.equal(cooking.pantry.find(row=>row.id===pantryId).name,'Black beans');
 }
 assert.deepEqual(must(await sponsor.runtime.storage.getLocalOperation(scopeId,pantryId)),retained);
 assert.deepEqual(await sponsor.files.download(secondId),second);
 await releaseAgain();
}
