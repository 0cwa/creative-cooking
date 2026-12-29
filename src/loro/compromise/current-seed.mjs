// Current-state seed codec. Old operation payloads never enter output.
import {validate} from '../domain/registry.mjs';
import {inventoryAreas,isInventoryArea,parseInventoryQuantity} from '../../domain/inventory.mjs';
import {
  collectInventoryObservations,compareCodeUnits,compareEvents,inventoryCountKey,inventoryCounts,inventoryItems,inventoryMerges,
  inventoryObservations,inventoryTransfers,ISO_INSTANT,parseInstant,projectInventory,selectWinningCount
} from '../domain/inventory.mjs';

const own=(x,k)=>Object.hasOwn(x,k),isObject=x=>x&&typeof x==='object'&&!Array.isArray(x);
const canonical=x=>Array.isArray(x)?x.map(canonical):isObject(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const pick=(x,keys)=>Object.fromEntries(keys.filter(k=>own(x,k)).map(k=>[k,structuredClone(x[k])]));
const mapName=(kind,id)=>`${kind}:${encodeURIComponent(id)}`;
const validId=x=>typeof x==='string'&&x.length>0&&new TextEncoder().encode(x).length<=256;
const text=x=>typeof x==='string';
const nonemptyText=x=>text(x)&&x.trim().length>0;
const date=x=>text(x)&&Number.isFinite(Date.parse(x));
const isoInstant=x=>text(x)&&ISO_INSTANT.test(x)&&Number.isFinite(Date.parse(x));
const integer=x=>Number.isSafeInteger(x)&&x>=0;
const ids=x=>Array.isArray(x)&&x.every(nonemptyText)&&new Set(x).size===x.length;
const positiveQuantity=x=>text(x)&&(parseInventoryQuantity(x)??0)>0;
const validInventoryRef=(ref,itemsMap)=>isObject(ref)&&Object.keys(ref).sort().join(',')==='area,itemId'&&own(itemsMap,ref.itemId)&&isInventoryArea(ref.area);
const validAcquisitions=(entries,itemIds,itemsMap)=>Array.isArray(entries)&&entries.length>0&&
  entries.every(entry=>isObject(entry)&&Object.keys(entry).sort().join(',')==='area,itemId,quantity,shoppingItemId'&&
    itemIds.includes(entry.shoppingItemId)&&own(itemsMap,entry.itemId)&&isInventoryArea(entry.area)&&integer(entry.quantity)&&entry.quantity>0)&&
  new Set(entries.map(entry=>entry.shoppingItemId)).size===entries.length;
const scalarMaps=[
 ['recipe:',{title:nonemptyText,description:text,portions:x=>integer(x)&&x>0,notes:x=>Array.isArray(x)&&x.every(text),createdAt:date,updatedAt:date}],
 ['recipe-ingredient:',{name:nonemptyText,amount:text,needsShopping:x=>typeof x==='boolean',position:integer}],
 ['recipe-step:',{text:nonemptyText,position:integer}],
 ['pantry:',{name:nonemptyText,preference:x=>integer(x)&&x>=1&&x<=5,createdAt:date,updatedAt:date}],
 ['shopping-list:',{name:nonemptyText,currentCycleId:nonemptyText}],
];
/** Input must be an authenticated local draft. Reject unknown schema rather than copying it. */
export function projectCurrentSeed({LoroDoc,source,seedId,peerId,includeLocalMapping=false,schemaVersion=1,
 omittedRecipeIds=[],childRecipeIngredients=new Map()}){
 if(typeof LoroDoc!=='function'||!(source instanceof Uint8Array)||source.length>1024*1024||!validId(seedId)||!/^([1-9][0-9]*)$/.test(peerId)||BigInt(peerId)>18446744073709551615n)throw Error('INVALID_SEED');
 if(![1,4].includes(schemaVersion))throw Error('UNSUPPORTED_VERSION');const old=new LoroDoc();old.import(source);if(old.oplogVersion().toJSON().has(peerId))throw Error('INVALID_SEED_PEER');const state=old.toJSON(),markers=old.getMap('domain-effects').toJSON(),ops=[],required=new Map(),purchaseIds=new Set(),live=new Set();
 const invItemsMap=state[inventoryItems]??{},invCountsMap=state[inventoryCounts]??{},invObsMap=state[inventoryObservations]??{},invMergesMap=state[inventoryMerges]??{},invTransfersMap=state[inventoryTransfers]??{};
 if(!isObject(invItemsMap)||!isObject(invCountsMap)||!isObject(invObsMap)||!isObject(invMergesMap)||!isObject(invTransfersMap))throw Error('INVALID_SEED_SOURCE');
 const hasInventory=Object.keys(invItemsMap).length>0||Object.keys(invCountsMap).length>0||Object.keys(invObsMap).length>0||Object.keys(invMergesMap).length>0||Object.keys(invTransfersMap).length>0;
 if(schemaVersion<4&&hasInventory)throw Error('UNSUPPORTED_SEED_SOURCE');
 const marker=(oldEffect,preserve=false)=>{if(!validId(oldEffect)||!markers[oldEffect])throw Error('MISSING_SEED_IDENTITY');let m=required.get(oldEffect);if(!m){const original=markers[oldEffect];const originalCommand=original.version===2&&original.command?.effectId===oldEffect?original.command.commandId:original.version===3&&original.effectId===oldEffect?original.commandId:null;if(!validId(originalCommand))throw Error('UNSUPPORTED_SEED_SOURCE');m={oldEffect,commandId:preserve?originalCommand:null,preserve};required.set(oldEffect,m)}else if(preserve){m.preserve=true;m.commandId=markers[oldEffect].version===2?markers[oldEffect].command.commandId:markers[oldEffect].commandId}return oldEffect};
 const put=(container,key,value)=>{if(!validId(container)||!validId(key)||value===undefined)throw Error('INVALID_SEED');ops.push({container,key,value:structuredClone(value)});if(ops.length>16384)throw Error('TOO_LARGE')};
 if(isObject(state.recipe)&&Object.keys(state.recipe).length)throw Error('UNSUPPORTED_SOURCE_SCHEMA');
 const recipeIndex=state['recipe-index']??{};if(!isObject(recipeIndex))throw Error('INVALID_SEED');for(const id of Object.keys(recipeIndex).sort()){const map=state[mapName('recipe',id)];if(!isObject(map))throw Error('INVALID_SEED_SOURCE');if(map.removed===true||map.removedAt)continue;live.add(JSON.stringify(['recipe',id]));put('recipe-index',id,{seedRef:marker(recipeIndex[id])});for(const [k,v]of Object.entries(pick(map,['title','description','portions','notes','createdAt','updatedAt'])))put(mapName('recipe',id),k,v);
  for(const [kind,fields] of [['ingredient',['name','amount','needsShopping','position']],['step',['text','position']]]){const indexName=mapName('recipe-'+kind+'-index',id),index=state[indexName]??{};if(!isObject(index))throw Error('INVALID_SEED');for(const memberId of Object.keys(index).sort()){const pair=JSON.stringify([id,memberId]),member=state[mapName('recipe-'+kind,pair)];if(!isObject(member))throw Error('INVALID_SEED_SOURCE');if(member.removed===true||member.removedAt)continue;live.add(JSON.stringify([kind,pair]));put(indexName,memberId,{seedRef:marker(index[memberId])});for(const [k,v]of Object.entries(pick(member,fields)))put(mapName('recipe-'+kind,pair),k,v)}}
 }
 const pantryIndex=state['pantry-index']??{};if(!isObject(pantryIndex))throw Error('INVALID_SEED');for(const id of Object.keys(pantryIndex).sort()){const p=state[mapName('pantry',id)];if(!isObject(p))throw Error('INVALID_SEED_SOURCE');if(p.removed===true||p.removedAt)continue;live.add(JSON.stringify(['pantry',id]));put('pantry-index',id,{seedRef:marker(pantryIndex[id])});for(const [k,v]of Object.entries(pick(p,['name','preference','createdAt','updatedAt'])))put(mapName('pantry',id),k,v)}
 for(const [name,value] of Object.entries(state)){if(!isObject(value)||Object.keys(value).length===0)continue;if(name.startsWith('recipe:')){let entity;try{entity=decodeURIComponent(name.slice(7))}catch{throw Error('INVALID_SEED_SOURCE')}if(!own(recipeIndex,entity))throw Error('INVALID_SEED_SOURCE')}if(name.startsWith('pantry:')){let entity;try{entity=decodeURIComponent(name.slice(7))}catch{throw Error('INVALID_SEED_SOURCE')}if(!own(pantryIndex,entity))throw Error('INVALID_SEED_SOURCE')}}
 if(schemaVersion===4&&hasInventory){
  for(const id of Object.keys(invItemsMap).sort(compareCodeUnits)){
   const item=invItemsMap[id];
   if(!isObject(item)||!nonemptyText(item.name)||!validId(item.effectId))throw Error('INVALID_SEED_SOURCE');
   put(inventoryItems,id,{name:item.name,effectId:{seedRef:marker(item.effectId)}});
  }
  for(const fromId of Object.keys(invMergesMap).sort(compareCodeUnits)){
   const merge=invMergesMap[fromId];
   if(!isObject(merge)||!own(invItemsMap,fromId)||!own(invItemsMap,merge.intoItemId)||fromId===merge.intoItemId||!validId(merge.effectId))throw Error('INVALID_SEED_SOURCE');
   put(inventoryMerges,fromId,{intoItemId:merge.intoItemId,effectId:{seedRef:marker(merge.effectId)}});
  }
  for(const [txKey,tx] of Object.entries(invTransfersMap)){
   if(!isObject(tx)||tx.effectId!==txKey||!own(invItemsMap,tx.itemId)||!isInventoryArea(tx.fromArea)||!isInventoryArea(tx.toArea)||tx.fromArea===tx.toArea||!integer(tx.quantity)||tx.quantity<1||!isoInstant(tx.at))throw Error('INVALID_SEED_SOURCE');
  }
  for(const [obsKey,obs] of Object.entries(invObsMap)){
   if(!isObject(obs)||obs.effectId!==obsKey||!own(invItemsMap,obs.itemId)||!isInventoryArea(obs.area)||!integer(obs.quantity)||!(obs.at===null||isoInstant(obs.at)))throw Error('INVALID_SEED_SOURCE');
  }
  for(const [countKey,entry] of Object.entries(invCountsMap)){
   let tuple;try{tuple=JSON.parse(countKey)}catch{throw Error('INVALID_SEED_SOURCE')}
   if(!Array.isArray(tuple)||tuple.length!==2||!own(invItemsMap,tuple[0])||!isInventoryArea(tuple[1])||countKey!==inventoryCountKey(tuple[0],tuple[1])||!isObject(entry)||!integer(entry.quantity)||!validId(entry.effectId))throw Error('INVALID_SEED_SOURCE');
  }
  const projectedInventory=projectInventory(state);
  const emittedObs=new Map(),emittedCounts=new Map(),emittedTransfers=new Set();
  for(const canon of projectedInventory){
   const groupIds=[canon.id,...(canon.mergedIds??[])],groupSet=new Set(groupIds);
   const groupTransfers=Object.values(invTransfersMap).filter(tx=>groupSet.has(tx.itemId));
   const groupObs=collectInventoryObservations(state,groupIds);
   const obsByEffect=new Map(groupObs.map(obs=>[obs.effectId,obs]));
   if(!groupTransfers.length){
    for(const area of inventoryAreas){
     const win=selectWinningCount(state,canon.id,canon.mergedIds??[],area);
     if(!win)continue;
     emittedCounts.set(inventoryCountKey(win.itemId,area),{quantity:win.entry.quantity,effectId:win.entry.effectId});
     const obs=obsByEffect.get(win.entry.effectId);
     emittedObs.set(win.entry.effectId,{
      itemId:win.itemId,area,quantity:win.entry.quantity,
      at:obs&&isoInstant(obs.at)?obs.at:null,
      effectId:win.entry.effectId
     });
    }
    continue;
   }
   // Build the exact sorted event timeline and find the latest clean all-area
   // recount barrier (where every area was physically counted with zero transfers
   // interleaved). Anything before that barrier cannot affect state at or after it.
   const timeline=[
    ...groupObs.map(obs=>({kind:'count',kindOrder:0,itemId:obs.itemId,area:obs.area,quantity:obs.quantity,at:isoInstant(obs.at)?obs.at:null,epoch:obs.epoch,effectId:obs.effectId})),
    ...groupTransfers.map(tx=>({kind:'transfer',kindOrder:1,itemId:tx.itemId,fromArea:tx.fromArea,toArea:tx.toArea,quantity:tx.quantity,at:tx.at,epoch:parseInstant(tx.at),effectId:tx.effectId}))
   ].sort(compareEvents);
   const lastCountIdx=Object.fromEntries(inventoryAreas.map(area=>[area,-1]));
   let barrierIdx=-1;
   for(let idx=0;idx<timeline.length;idx++){
    const ev=timeline[idx];
    if(ev.kind==='transfer'){
     for(const area of inventoryAreas)lastCountIdx[area]=-1;
    }else{
     lastCountIdx[ev.area]=idx;
     if(inventoryAreas.every(area=>lastCountIdx[area]!==-1)){
      barrierIdx=Math.min(...inventoryAreas.map(area=>lastCountIdx[area]));
     }
    }
   }
   const suffix=barrierIdx===-1?timeline:timeline.slice(barrierIdx);
   const firstTxIdx=suffix.findIndex(ev=>ev.kind==='transfer');
   if(firstTxIdx===-1){
    for(const area of inventoryAreas){
     const areaCounts=suffix.filter(ev=>ev.kind==='count'&&ev.area===area);
     const latest=areaCounts[areaCounts.length-1];
     if(!latest)continue;
     emittedCounts.set(inventoryCountKey(latest.itemId,area),{quantity:latest.quantity,effectId:latest.effectId});
     emittedObs.set(latest.effectId,{itemId:latest.itemId,area,quantity:latest.quantity,at:latest.at,effectId:latest.effectId});
    }
    continue;
   }
   for(const ev of suffix)if(ev.kind==='transfer')emittedTransfers.add(ev.effectId);
   for(const area of inventoryAreas){
    const beforeTx=suffix.slice(0,firstTxIdx).filter(ev=>ev.kind==='count'&&ev.area===area);
    const afterTx=suffix.slice(firstTxIdx+1).filter(ev=>ev.kind==='count'&&ev.area===area);
    const retained=[...(beforeTx.length?[beforeTx[beforeTx.length-1]]:[]),...afterTx];
    for(const obs of retained){
     emittedObs.set(obs.effectId,{itemId:obs.itemId,area,quantity:obs.quantity,at:obs.at,effectId:obs.effectId});
    }
    const latest=retained[retained.length-1];
    if(latest)emittedCounts.set(inventoryCountKey(latest.itemId,area),{quantity:latest.quantity,effectId:latest.effectId});
   }
  }
  for(const [countKey,entry] of [...emittedCounts.entries()].sort(([a],[b])=>compareCodeUnits(a,b))){
   put(inventoryCounts,countKey,{quantity:entry.quantity,effectId:{seedRef:marker(entry.effectId)}});
  }
  for(const [obsId,obs] of [...emittedObs.entries()].sort(([a],[b])=>compareCodeUnits(a,b))){
   put(inventoryObservations,obsId,{itemId:obs.itemId,area:obs.area,quantity:obs.quantity,at:obs.at,effectId:{seedRef:marker(obsId)},oldKey:obsId});
  }
  for(const txId of [...emittedTransfers].sort(compareCodeUnits)){
   const tx=invTransfersMap[txId];
   put(inventoryTransfers,txId,{itemId:tx.itemId,fromArea:tx.fromArea,toArea:tx.toArea,quantity:tx.quantity,at:tx.at,effectId:{seedRef:marker(txId)},oldKey:txId});
  }
 }
 if(schemaVersion<4&&Object.keys(state).some(name=>name.startsWith('shopping-item-fields:')&&Object.keys(state[name]??{}).length||name.startsWith('shopping-list:')&&Object.keys(state[name]??{}).some(k=>!['name','currentCycleId'].includes(k))))throw Error('UNSUPPORTED_SEED_SOURCE');const cycles=state['shopping-cycles']??{},currentCycles=new Set();if(!isObject(cycles))throw Error('INVALID_SEED');for(const name of Object.keys(state).sort())if(name.startsWith('shopping-list:')){const list=state[name];if(isObject(list)&&Object.keys(list).length===0)continue;if(!isObject(list)||!validId(list.currentCycleId)||typeof list.name!=='string')throw Error('INVALID_SEED_SOURCE');if(schemaVersion===4&&list.removedAt)continue;const cycle=cycles[list.currentCycleId];if(!isObject(cycle)||!validId(cycle.effectId))throw Error('INVALID_SEED');let listId;try{listId=decodeURIComponent(name.slice('shopping-list:'.length))}catch{throw Error('INVALID_SEED')}if(cycle.listId!==listId)throw Error('INVALID_SEED');if(schemaVersion===4)live.add(JSON.stringify(['shopping-list',listId]));currentCycles.add(list.currentCycleId);put(name,'name',list.name);put(name,'currentCycleId',list.currentCycleId);put('shopping-cycles',list.currentCycleId,{...pick(cycle,['listId','startedAt']),effectId:{seedRef:marker(cycle.effectId)}})}
 const omitted=new Set(omittedRecipeIds),projectedShoppingFields=new Map();
 for(const name of Object.keys(state).sort())if(name.startsWith('shopping-item:')){
  const v=state[name]?.value;
  if(!isObject(v))continue;
  const extra=state[mapName('shopping-item-fields',v.itemId)]??{},list=state[mapName('shopping-list',v.listId)];
  const cycle=schemaVersion===4?list?.currentCycleId:v.cycleId;
  if(!currentCycles.has(cycle)||schemaVersion===4&&extra.removedAt)continue;
  if(v.inventory!==undefined){
   if(schemaVersion<4)throw Error('UNSUPPORTED_SEED_SOURCE');
   if(!validInventoryRef(v.inventory,invItemsMap))throw Error('INVALID_SEED_SOURCE');
  }
  const copy=pick(v,['listId','cycleId','itemId','name','checked','at']);
  if(schemaVersion===4&&v.inventory!==undefined)copy.inventory={itemId:v.inventory.itemId,area:v.inventory.area};
  let baseEffect=v.effectId;
  if(schemaVersion===4){
   copy.cycleId=cycle;
   if(v.cycleId!==cycle)copy.checked=false;
   if(typeof extra.name==='string'){
    copy.name=extra.name;
    const head=state[mapName('field-head',JSON.stringify(['shopping-item',v.itemId,'name']))]?.effect;
    if(!head)throw Error('INVALID_SEED_SOURCE');
    baseEffect=head;
   }
   if(extra.checked?.cycleId===cycle)copy.checked=extra.checked.value;
   if(typeof extra.updatedAt==='string')copy.at=extra.updatedAt;
   live.add(JSON.stringify(['shopping-item',v.itemId]));
   const fields=pick(extra,['name','checked','recipeId','ingredientId','displayQuantity','displayUnit','updatedAt']);
   if(fields.checked?.cycleId!==cycle)delete fields.checked;
   const {recipeId,ingredientId}=fields;
   const localRecipe=own(recipeIndex,recipeId),childIngredients=childRecipeIngredients.get(recipeId);
   if(validId(recipeId)&&(omitted.has(recipeId)||localRecipe&&!live.has(JSON.stringify(['recipe',recipeId])))){
    delete fields.recipeId;
    delete fields.ingredientId;
   }else if(nonemptyText(ingredientId)&&(childIngredients&&!childIngredients.has(ingredientId)||
     localRecipe&&!live.has(JSON.stringify(['ingredient',JSON.stringify([recipeId,ingredientId])])))){
    delete fields.ingredientId;
   }
   projectedShoppingFields.set(v.itemId,fields);
   for(const [field,value] of Object.entries(fields))put(mapName('shopping-item-fields',v.itemId),field,value);
  }
  copy.effectId={seedRef:marker(baseEffect)};
  put(name,'value',copy);
  put('shopping-item-versions',baseEffect,{...copy,oldKey:baseEffect});
 }
 const purchases=state.purchases??{};if(!isObject(purchases))throw Error('INVALID_SEED');for(const id of Object.keys(purchases).sort()){const p=purchases[id];if(!isObject(p)||p.id!==id||!validId(p.purchaseCycleId))throw Error('INVALID_SEED_SOURCE');if(!currentCycles.has(p.purchaseCycleId))continue;if(p.acquisitions!==undefined){if(schemaVersion<4)throw Error('UNSUPPORTED_SEED_SOURCE');if(!validAcquisitions(p.acquisitions,p.itemIds??[],invItemsMap))throw Error('INVALID_SEED_SOURCE')}purchaseIds.add(id);marker(id,true);const currentPurchase=pick(p,['id','listId','purchaseCycleId','itemIds','pantryItemIds','purchasedAt','author']);if(schemaVersion===4&&p.acquisitions!==undefined)currentPurchase.acquisitions=structuredClone(p.acquisitions);if(Array.isArray(currentPurchase.pantryItemIds))currentPurchase.pantryItemIds=currentPurchase.pantryItemIds.filter(pantryId=>live.has(JSON.stringify(['pantry',pantryId])));put('purchases',id,currentPurchase)}
 for(const name of Object.keys(state).sort())if(name.startsWith('field-head:')){
  let tuple;try{tuple=JSON.parse(decodeURIComponent(name.slice('field-head:'.length)))}catch{throw Error('INVALID_SEED')}
  if(!Array.isArray(tuple)||tuple.length!==3||!live.has(JSON.stringify(tuple.slice(0,2))))continue;
  const [kind,id,field]=tuple;
  if(schemaVersion===4&&(kind==='shopping-list'||kind==='shopping-item'&&!own(projectedShoppingFields.get(id)??{},field)))continue;
  const effect=state[name]?.effect;
  if(effect)put(name,'effect',{seedRef:marker(effect)});
 }
 if(required.size>256)throw Error('TOO_LARGE');
 const sorted=[...required.values()].sort((a,b)=>includeLocalMapping?(a.oldEffect<b.oldEffect?-1:a.oldEffect>b.oldEffect?1:0):a.oldEffect.localeCompare(b.oldEffect)),ids=new Map(),reserved=[];for(let i=0;i<sorted.length;i++){const m=sorted[i],effectId=m.preserve?m.oldEffect:`seed:${seedId}:${i}`,commandId=m.preserve?m.commandId:`seed-command:${seedId}:${i}`;if(!validId(effectId)||!validId(commandId))throw Error('INVALID_SEED');ids.set(m.oldEffect,effectId);reserved.push({effectId,commandId})}
 if(new Set(reserved.map(x=>x.effectId)).size!==reserved.length||new Set(reserved.map(x=>x.commandId)).size!==reserved.length)throw Error('SEED_ID_CONFLICT');
 const rewrite=x=>Array.isArray(x)?x.map(rewrite):isObject(x)?(Object.keys(x).length===1&&own(x,'seedRef')?ids.get(x.seedRef):Object.fromEntries(Object.entries(x).map(([k,v])=>[k,rewrite(v)]))):x;
 const remapKeyContainers=new Set(['shopping-item-versions',inventoryObservations,inventoryTransfers]);
 const doc=new LoroDoc();doc.setPeerId(peerId);for(const o of ops.sort((a,b)=>includeLocalMapping?((a.container<b.container?-1:a.container>b.container?1:0)||(a.key<b.key?-1:a.key>b.key?1:0)):(a.container.localeCompare(b.container)||a.key.localeCompare(b.key)))){const key=remapKeyContainers.has(o.container)?ids.get(o.value.oldKey):o.key,value=rewrite(o.value);if(remapKeyContainers.has(o.container))delete value.oldKey;doc.getMap(o.container).set(key,canonical(value))}for(const x of reserved)doc.getMap('domain-effects').set(x.effectId,{version:3,seedId,commandId:x.commandId,effectId:x.effectId});
 const snapshot=doc.export({mode:'snapshot'});if(snapshot.length>1024*1024)throw Error('TOO_LARGE');return {version:1,seedId,peerId,snapshot,identities:reserved,purchaseIds:[...purchaseIds].sort(),...(includeLocalMapping?{localMapping:sorted.map(m=>({oldEffectId:m.oldEffect,effectId:ids.get(m.oldEffect)}))}:{})};
}
/** Verify a stored seed has exactly one insert per visible field and no hidden history. */
export function verifyCurrentSeed({LoroDoc,snapshot,seed,schemaVersion=1,requireComplete=false}){
 if(![1,4].includes(schemaVersion))throw Error('UNSUPPORTED_VERSION');
 if(typeof LoroDoc!=='function'||!(snapshot instanceof Uint8Array)||snapshot.length>1024*1024||!seed||!validId(seed.seedId)||!Array.isArray(seed.identities)||seed.identities.length>256)throw Error('INVALID_SEED');
 const doc=new LoroDoc();const imported=doc.import(snapshot);if(requireComplete&&imported.pending?.size)throw Error('INVALID_SEED');const state=doc.toJSON(),changes=doc.exportJsonUpdates(undefined,undefined,false).changes,seen=new Set(),peers=new Set(),eq=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
 const identities=new Map(),commandIds=new Set();for(const x of seed.identities){if(!isObject(x)||Object.keys(x).sort().join(',')!=='commandId,effectId'||!validId(x.commandId)||!validId(x.effectId)||identities.has(x.effectId)||commandIds.has(x.commandId))throw Error('INVALID_SEED');identities.set(x.effectId,x.commandId);commandIds.add(x.commandId)}
 const invItemsMap=state[inventoryItems]??{};
 if(!isObject(invItemsMap))throw Error('INVALID_SEED');
 const cycleIds=new Set(),cycleOwners=new Map();
 for(const [name,list] of Object.entries(state))if(name.startsWith('shopping-list:')){
  if(!isObject(list)||Object.keys(list).some(k=>!['name','currentCycleId'].includes(k))||!validId(list.currentCycleId))throw Error('INVALID_SEED');
  const cycleId=list.currentCycleId;
  if(schemaVersion===4){
   let listId;
   try { listId=decodeURIComponent(name.slice('shopping-list:'.length)); }
   catch { throw Error('INVALID_SEED'); }
   if(!nonemptyText(listId)||name!==mapName('shopping-list',listId)||cycleOwners.has(cycleId)||
     state['shopping-cycles']?.[cycleId]?.listId!==listId)throw Error('INVALID_SEED');
   cycleOwners.set(cycleId,listId);
  }
  cycleIds.add(cycleId);
 }
 const v4InventoryMaps=[inventoryItems,inventoryCounts,inventoryObservations,inventoryMerges,inventoryTransfers];
 for(const [name,map] of Object.entries(state)){
  if(!isObject(map))throw Error('INVALID_SEED');let fields=null;
  if(name.startsWith('recipe:'))fields=['title','description','portions','notes','createdAt','updatedAt'];else if(name.startsWith('recipe-ingredient:'))fields=['name','amount','needsShopping','position'];else if(name.startsWith('recipe-step:'))fields=['text','position'];else if(name.startsWith('pantry:'))fields=['name','preference','createdAt','updatedAt'];else if(name.startsWith('shopping-list:'))fields=['name','currentCycleId'];else if(name.startsWith('shopping-item:'))fields=['value'];else if(schemaVersion===4&&name.startsWith('shopping-item-fields:'))fields=['name','checked','recipeId','ingredientId','displayQuantity','displayUnit','updatedAt'];else if(name.startsWith('field-head:'))fields=['effect'];else if(!['recipe-index','pantry-index','shopping-cycles','shopping-item-versions','purchases','domain-effects',...(schemaVersion===4?v4InventoryMaps:[])].includes(name)&&!name.startsWith('recipe-ingredient-index:')&&!name.startsWith('recipe-step-index:'))throw Error('INVALID_SEED');
  if(fields&&Object.keys(map).some(k=>!fields.includes(k)))throw Error('INVALID_SEED');
  if(schemaVersion===4){
   const scalar=scalarMaps.find(([prefix])=>name.startsWith(prefix))?.[1];
   if(scalar&&Object.entries(map).some(([field,value])=>!scalar[field](value)))throw Error('INVALID_SEED');
   if(name===inventoryItems&&Object.entries(map).some(([id,v])=>!nonemptyText(id)||!isObject(v)||Object.keys(v).sort().join(',')!=='effectId,name'||!nonemptyText(v.name)||!identities.has(v.effectId)))throw Error('INVALID_SEED');
   if(name===inventoryMerges&&Object.entries(map).some(([fromId,v])=>!own(invItemsMap,fromId)||!isObject(v)||Object.keys(v).sort().join(',')!=='effectId,intoItemId'||!own(invItemsMap,v.intoItemId)||fromId===v.intoItemId||!identities.has(v.effectId)))throw Error('INVALID_SEED');
   if(name===inventoryCounts&&Object.entries(map).some(([countKey,v])=>{let tuple;try{tuple=JSON.parse(countKey)}catch{return true}return !Array.isArray(tuple)||tuple.length!==2||!own(invItemsMap,tuple[0])||!isInventoryArea(tuple[1])||countKey!==inventoryCountKey(tuple[0],tuple[1])||!isObject(v)||Object.keys(v).sort().join(',')!=='effectId,quantity'||!integer(v.quantity)||!identities.has(v.effectId)}))throw Error('INVALID_SEED');
   if(name===inventoryObservations&&Object.entries(map).some(([id,v])=>!isObject(v)||Object.keys(v).sort().join(',')!=='area,at,effectId,itemId,quantity'||v.effectId!==id||!identities.has(id)||!own(invItemsMap,v.itemId)||!isInventoryArea(v.area)||!integer(v.quantity)||!(v.at===null||isoInstant(v.at))))throw Error('INVALID_SEED');
   if(name===inventoryTransfers&&Object.entries(map).some(([id,v])=>!isObject(v)||Object.keys(v).sort().join(',')!=='at,effectId,fromArea,itemId,quantity,toArea'||v.effectId!==id||!identities.has(id)||!own(invItemsMap,v.itemId)||!isInventoryArea(v.fromArea)||!isInventoryArea(v.toArea)||v.fromArea===v.toArea||!integer(v.quantity)||v.quantity<1||!isoInstant(v.at)))throw Error('INVALID_SEED');
  }
  if((name==='recipe-index'||name==='pantry-index'||name.startsWith('recipe-ingredient-index:')||name.startsWith('recipe-step-index:'))&&Object.values(map).some(v=>!identities.has(v)))throw Error('INVALID_SEED');
  if(name.startsWith('field-head:')&&(!identities.has(map.effect)||Object.keys(map).length!==1))throw Error('INVALID_SEED');
  if(name==='shopping-cycles'&&Object.values(map).some(c=>!isObject(c)||Object.keys(c).sort().join(',')!=='effectId,listId,startedAt'||!identities.has(c.effectId)))throw Error('INVALID_SEED');
  if(schemaVersion===4&&name.startsWith('shopping-item-fields:')){
   const id=decodeURIComponent(name.slice('shopping-item-fields:'.length)),base=state[mapName('shopping-item',id)]?.value;
   if(!base||map.ingredientId!=null&&!nonemptyText(map.recipeId))throw Error('INVALID_SEED');
   if(base.inventory&&(map.recipeId!=null||map.ingredientId!=null||map.displayUnit!=null||map.displayQuantity!=null&&!positiveQuantity(map.displayQuantity)))throw Error('INVALID_SEED');
   for(const [field,value] of Object.entries(map)){
    const fieldEffect=state[mapName('field-head',JSON.stringify(['shopping-item',id,field]))]?.effect;
    const valid=field==='checked'?isObject(value)&&Object.keys(value).sort().join(',')==='cycleId,value'&&value.cycleId===base.cycleId&&typeof value.value==='boolean':
     field==='updatedAt'?date(value):field==='name'?nonemptyText(value):
     value===null||(['recipeId','ingredientId'].includes(field)?nonemptyText(value):text(value));
    if(!identities.has(fieldEffect)||!valid)throw Error('INVALID_SEED');
   }
  }
  if(name.startsWith('shopping-item:')){
   const allowedKeys=schemaVersion===4&&map.value?.inventory!==undefined?'at,checked,cycleId,effectId,inventory,itemId,listId,name':'at,checked,cycleId,effectId,itemId,listId,name';
   if(!isObject(map.value)||Object.keys(map.value).sort().join(',')!==allowedKeys||!cycleIds.has(map.value.cycleId)||!identities.has(map.value.effectId))throw Error('INVALID_SEED');
   if(map.value.inventory!==undefined&&!validInventoryRef(map.value.inventory,invItemsMap))throw Error('INVALID_SEED');
  }
  if(name==='shopping-item-versions'&&Object.entries(map).some(([id,v])=>!isObject(v)||v.effectId!==id||!cycleIds.has(v.cycleId)||!identities.has(id)||!Object.values(state).some(m=>isObject(m)&&isObject(m.value)&&eq(m.value,v))))throw Error('INVALID_SEED');

  if(name==='shopping-cycles'&&Object.keys(map).some(k=>!cycleIds.has(k)))throw Error('INVALID_SEED');
  if(name==='purchases'&&Object.entries(map).some(([id,p])=>!isObject(p)||p.id!==id||!cycleIds.has(p.purchaseCycleId)||!identities.has(id)||Object.keys(p).some(k=>!['id','listId','purchaseCycleId','itemIds','pantryItemIds','purchasedAt','author',...(schemaVersion===4?['acquisitions']:[])].includes(k))))throw Error('INVALID_SEED');
  if(schemaVersion===4){
   if(name==='shopping-cycles'&&Object.values(map).some(c=>!nonemptyText(c.listId)||!date(c.startedAt)))throw Error('INVALID_SEED');
   if(name.startsWith('shopping-item:')){
    const {effectId,inventory:_inv,...data}=map.value;
    if(cycleOwners.get(data.cycleId)!==data.listId)throw Error('INVALID_SEED');
    try { validate({version:1,kind:'shopping-item-put',commandId:'seed-validation',effectId,dependencyEffectIds:[],data}); }
    catch { throw Error('INVALID_SEED'); }
   }
   // Current purchase records retain IDs without the command's pantry payload.
   if(name==='purchases'&&Object.values(map).some(p=>cycleOwners.get(p.purchaseCycleId)!==p.listId||!ids(p.itemIds)||!p.itemIds.length||
      !ids(p.pantryItemIds)||!date(p.purchasedAt)||!nonemptyText(p.author)||(p.acquisitions!==undefined&&!validAcquisitions(p.acquisitions,p.itemIds,invItemsMap))))throw Error('INVALID_SEED');
  }
  if(name==='domain-effects'&&(Object.keys(map).length!==identities.size||Object.entries(map).some(([id,m])=>!isObject(m)||Object.keys(m).sort().join(',')!=='commandId,effectId,seedId,version'||m.version!==3||m.seedId!==seed.seedId||m.effectId!==id||m.commandId!==identities.get(id))))throw Error('INVALID_SEED');
 }
 if((schemaVersion===1&&!isObject(state['domain-effects']))||Object.keys(state['domain-effects']??{}).length!==identities.size)throw Error('INVALID_SEED');
 for(const change of changes){if(change.msg!==undefined&&change.msg!==null)throw Error('INVALID_SEED');const peer=String(change.id).split('@')[1];if(!peer)throw Error('INVALID_SEED');peers.add(peer);for(const op of change.ops){const prefix='cid:root-',suffix=':Map';if(typeof op.container!=='string'||!op.container.startsWith(prefix)||!op.container.endsWith(suffix)||op.content?.type!=='insert'||typeof op.content.key!=='string')throw Error('INVALID_SEED');const name=op.container.slice(prefix.length,-suffix.length),key=op.content.key,identity=JSON.stringify([name,key]);if(seen.has(identity)||!state[name]||!own(state[name],key)||!eq(state[name][key],op.content.value))throw Error('INVALID_SEED');seen.add(identity)}}
 const count=Object.values(state).reduce((n,m)=>n+Object.keys(m).length,0);if(seen.size!==count||peers.size>1)throw Error('INVALID_SEED');return {state,peers:[...peers]};
}
