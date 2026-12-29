import {projectCurrentSeed,verifyCurrentSeed} from '../compromise/current-seed.mjs';
import test from 'node:test';import assert from 'node:assert/strict';import {LoroDoc} from 'loro-crdt/nodejs';import {planShoppingAction} from '../app/shopping-actions.mjs';import {apply,checkPreconditions,checkShoppingCompatibility,operations,validate,validateOperations} from './registry.mjs';import {projectCooking} from './app-projection.mjs';import {emptyShoppingState,createShoppingList,appendShoppingItems,updateShoppingItem,setShoppingItemChecked,startNewPurchaseCycle,applyShoppingPurchase,removeShoppingItem,removeShoppingList} from '../../domain/shopping.ts';
const at='2026-01-01T00:00:00.000Z',later='2026-01-02T00:00:00.000Z';
test('shopping field commands retain recipe links and atomically record purchase plus pantry',()=>{const doc=new LoroDoc();doc.setPeerId('17');apply(doc,{version:1,kind:'recipe-create',commandId:'recipe',effectId:'recipe',dependencyEffectIds:[],data:{recipe:{id:'recipe',title:'Soup',portions:1,ingredients:[{id:'ingredient',name:'Carrot'}],steps:[],stepIds:[]},author:'a',at}});let shopping=emptyShoppingState(),pantry=[],i=0;const save=(next,nextPantry=pantry)=>{const cmds=planShoppingAction({doc,before:shopping,after:next,pantryBefore:pantry,pantryAfter:nextPantry,actionId:`a${++i}`,author:'a',at:later});for(const c of cmds){checkPreconditions(doc,c);apply(doc,c)}shopping=next;pantry=nextPantry;return cmds};save(createShoppingList(shopping,{id:'list',cycleId:'cycle',name:'Market',at}));save(appendShoppingItems(shopping,'list',[{id:'item',name:'HIDDEN_ITEM_CANARY',recipeId:'recipe',ingredientId:'ingredient',displayQuantity:'2',displayUnit:'kg',at}]));let projected=projectCooking(doc);assert.equal(projected.shopping.items[0].recipeId,'recipe');assert.equal(projected.shopping.items[0].displayUnit,'kg');save(updateShoppingItem(shopping,'item',{name:'Golden carrot',displayQuantity:'3',displayUnit:'kg'},later));save(setShoppingItemChecked(shopping,'item','cycle',true,later));const purchase=applyShoppingPurchase(shopping,pantry,{id:'purchase',listId:'list',purchaseCycleId:'cycle',purchasedAt:later});const ops=save(purchase.shopping,purchase.pantry);assert.equal(ops.filter(c=>c.kind==='purchase').length,1);assert.equal(ops.find(c=>c.kind==='purchase').effectId,'purchase');projected=projectCooking(doc);assert.equal(projected.shopping.purchases[0].id,'purchase');assert.equal(projected.shopping.items[0].purchasedCycleId,'cycle');assert.equal(projected.pantry[0].name,'Golden carrot');const reopened=new LoroDoc();reopened.import(doc.export({mode:'snapshot'}));assert.deepEqual(projectCooking(reopened),projected);const source=doc.export({mode:'snapshot'});assert.throws(()=>projectCurrentSeed({LoroDoc,source,seedId:'s',peerId:'19'}),/UNSUPPORTED_SEED_SOURCE/);const seed=projectCurrentSeed({LoroDoc,source,seedId:'s',peerId:'19',schemaVersion:4});verifyCurrentSeed({LoroDoc,snapshot:seed.snapshot,seed,schemaVersion:4});assert.throws(()=>verifyCurrentSeed({LoroDoc,snapshot:seed.snapshot,seed}),/INVALID_SEED/);const seeded=new LoroDoc();seeded.import(seed.snapshot);assert.equal(JSON.stringify(seeded.exportJsonUpdates(undefined,undefined,false)).includes('HIDDEN_ITEM_CANARY'),false);const damagedState=seeded.toJSON(),nameHead=`field-head:${encodeURIComponent(JSON.stringify(['shopping-item','item','name']))}`;delete damagedState[nameHead];const forged=new LoroDoc();forged.setPeerId('18');for(const [container,fields] of Object.entries(damagedState))for(const [key,value] of Object.entries(fields))forged.getMap(container).set(key,value);assert.throws(()=>verifyCurrentSeed({LoroDoc,snapshot:forged.export({mode:'snapshot'}),seed,schemaVersion:4}),/INVALID_SEED/);const current=projectCooking(seeded);assert.equal(current.shopping.items[0].recipeId,'recipe');assert.equal(current.shopping.items[0].displayQuantity,'3');assert.equal(current.shopping.items[0].purchasedCycleId,'cycle');assert.equal(current.shopping.purchases[0].id,'purchase');assert.equal(current.shopping.items[0].createdAt,null);save(startNewPurchaseCycle(shopping,'list','cycle2',later));projected=projectCooking(doc);assert.equal(projected.shopping.items[0].purchaseCycleId,'cycle2');assert.equal(projected.shopping.items[0].checked,false);assert.equal(projected.shopping.items[0].purchasedCycleId,undefined);save(setShoppingItemChecked(shopping,'item','cycle2',true,later));const second=applyShoppingPurchase(shopping,pantry,{id:'purchase2',listId:'list',purchaseCycleId:'cycle2',purchasedAt:later});save(second.shopping,second.pantry);assert.deepEqual(projectCooking(doc).shopping.purchases.map(x=>x.id),['purchase','purchase2']);save(removeShoppingItem(shopping,'item',later));save(removeShoppingList(shopping,'list',later));projected=projectCooking(doc);assert.equal(projected.shopping.items[0].removedAt,later);assert.equal(projected.shopping.lists[0].removedAt,later);const removed=projectCurrentSeed({LoroDoc,source:doc.export({mode:'snapshot'}),seedId:'removed',peerId:'20',schemaVersion:4}),clean=new LoroDoc();clean.import(removed.snapshot);assert.deepEqual(projectCooking(clean).shopping.items,[]);assert.deepEqual(projectCooking(clean).shopping.lists,[])});
test('concurrent item name and quantity edits preserve both intentions',()=>{const first=new LoroDoc();first.setPeerId('21');const command=(kind,id,data,deps=[])=>({version:1,kind,commandId:id,effectId:id,dependencyEffectIds:deps,data});const list=command('shopping-list-create','list',{listId:'l',cycleId:'c',name:'Market',at}),item=command('shopping-item-create','item',{listId:'l',cycleId:'c',itemId:'i',name:'Rice',checked:false,recipeId:null,ingredientId:null,displayQuantity:'1',displayUnit:null,author:'a',at},['list']);for(const c of [list,item]){checkPreconditions(first,c);apply(first,c)}const second=first.fork();second.setPeerId('22');const name=command('shopping-item-field','name',{listId:'l',cycleId:'c',itemId:'i',field:'name',value:'Brown rice',author:'a',at},['list','item']),quantity=command('shopping-item-field','quantity',{listId:'l',cycleId:'c',itemId:'i',field:'displayQuantity',value:'2',author:'b',at},['list','item']);for(const [doc,c] of [[first,name],[second,quantity]]){checkPreconditions(doc,c);apply(doc,c)}first.import(second.export({mode:'snapshot'}));second.import(first.export({mode:'snapshot'}));for(const doc of [first,second]){const item=projectCooking(doc).shopping.items[0];assert.equal(item.name,'Brown rice');assert.equal(item.displayQuantity,'2')}});

test('actual planner timestamp commands allow disjoint peer edits through compatibility checks',()=>{
 const first=new LoroDoc();first.setPeerId('31');
 let shopping=createShoppingList(emptyShoppingState(),{id:'list',cycleId:'cycle',name:'Market',at});
 shopping=appendShoppingItems(shopping,'list',[{id:'item',name:'Rice',displayQuantity:'1',at}]);
 for(const c of planShoppingAction({doc:first,before:emptyShoppingState(),after:shopping,pantryBefore:[],pantryAfter:[],actionId:'setup',author:'a',at})){checkPreconditions(first,c);apply(first,c)}
 const second=first.fork();second.setPeerId('32');
 const left=planShoppingAction({doc:first,before:shopping,after:updateShoppingItem(shopping,'item',{name:'Brown rice',displayQuantity:'1'},later),pantryBefore:[],pantryAfter:[],actionId:'name',author:'a',at:later});
 const right=planShoppingAction({doc:second,before:shopping,after:updateShoppingItem(shopping,'item',{name:'Rice',displayQuantity:'2'},'2026-01-03T00:00:00.000Z'),pantryBefore:[],pantryAfter:[],actionId:'quantity',author:'b',at:later});
 assert.ok(left.some(c=>c.data.field==='updatedAt'));assert.ok(right.some(c=>c.data.field==='updatedAt'));
 const admit=(doc,commands)=>{const causal=doc.fork();for(const c of commands){checkPreconditions(causal,c);apply(causal,c)}return causal};
 const leftDoc=admit(first,left),rightDoc=admit(second,right);
 for(const [receiver,commands] of [[leftDoc,right],[rightDoc,left]])for(const c of commands)checkShoppingCompatibility(receiver,c);
 leftDoc.import(rightDoc.export({mode:'snapshot'}));rightDoc.import(leftDoc.export({mode:'snapshot'}));
 for(const doc of [leftDoc,rightDoc]){const row=projectCooking(doc).shopping.items[0];assert.equal(row.name,'Brown rice');assert.equal(row.displayQuantity,'2')}
});

test('shopping field commands cannot remove or replace creation-time recipe links',()=>{
 for(const [field,value] of [['recipeId',null],['recipeId','other'],['ingredientId',null],['ingredientId','other']]){
  const doc=new LoroDoc(),before=doc.export({mode:'snapshot'}),command={version:1,kind:'shopping-item-field',commandId:'change',effectId:'change',dependencyEffectIds:[],data:{listId:'list',cycleId:'cycle',itemId:'item',field,value,author:'a',at}};
  assert.throws(()=>validate(command),/MALFORMED/);
  assert.deepEqual(doc.export({mode:'snapshot'}),before);
 }
});

test('buy again moves a rated pantry item to shopping and a purchase restores the rating',async()=>{
 const {planPantryAction}=await import('../app/pantry-actions.mjs');
 const {projectLocalCooking}=await import('./app-projection.mjs');
 const {buyAgainFromPantry}=await import('../../domain/shopping.ts');
 const doc=new LoroDoc();doc.setPeerId('21');let i=0;
 const commit=cmds=>{for(const c of cmds){checkPreconditions(doc,c);apply(doc,c)}};
 const rated=[{id:'p1',name:'Smoked paprika',preference:5,createdAt:at,updatedAt:at}];
 commit(planPantryAction({doc,before:[],after:rated,actionId:`a${++i}`,author:'a',at}));
 let shopping=emptyShoppingState(),pantry=rated;
 const save=(next,nextPantry)=>{commit(planShoppingAction({doc,before:shopping,after:next,pantryBefore:pantry,pantryAfter:nextPantry,actionId:`a${++i}`,author:'a',at:later}));shopping=next;pantry=nextPantry};
 const moved=buyAgainFromPantry(shopping,pantry,{},{pantryItemId:'p1',itemId:'item',newList:{id:'list',cycleId:'cycle',name:'Shopping list',at:later},at:later});
 assert.equal(moved.listName,'Shopping list');assert.deepEqual(moved.memory,{'smoked paprika':5});
 save(moved.shopping,moved.pantry);
 let local=projectLocalCooking(doc);
 assert.deepEqual(local.pantry,[]);assert.deepEqual(local.shopping.items.map(x=>x.name),['Smoked paprika']);
 assert.deepEqual(local.rememberedPantryPreferences,{'smoked paprika':5});
 assert.equal('rememberedPantryPreferences' in projectCooking(doc),false);
 const again=buyAgainFromPantry(shopping,[{id:'p2',name:'smoked  paprika',preference:3,createdAt:at,updatedAt:at}],moved.memory,{pantryItemId:'p2',itemId:'dup',newList:{id:'unused',cycleId:'unused',name:'x',at:later},at:later});
 assert.equal(again.alreadyListed,true);assert.equal(again.shopping.items.length,1);assert.deepEqual(again.memory,{});
 save(setShoppingItemChecked(shopping,'item','cycle',true,later),pantry);
 const purchase=applyShoppingPurchase(shopping,pantry,{id:'buy',listId:'list',purchaseCycleId:'cycle',purchasedAt:later},local.rememberedPantryPreferences);
 assert.equal(purchase.pantry[0].preference,5);
 save(purchase.shopping,purchase.pantry);
 local=projectLocalCooking(doc);
 assert.deepEqual(local.pantry.map(x=>[x.name,x.preference]),[['Smoked paprika',5]]);
 const reopened=new LoroDoc();reopened.import(doc.export({mode:'snapshot'}));assert.deepEqual(projectLocalCooking(reopened),local);
 assert.throws(()=>planShoppingAction({doc,before:shopping,after:shopping,pantryBefore:pantry,pantryAfter:[{...pantry[0],name:'Paprika'}],actionId:'bad',author:'a',at:later}),/UNSUPPORTED_EDIT/);
});

test('area observations, recurring needs and acquisitions remain distinct on reopen', async () => {
 const {planInventoryAction}=await import('../app/inventory-actions.mjs');
 const {projectLocalCooking}=await import('./app-projection.mjs');
 const doc=new LoroDoc();
 doc.setPeerId('51');
 const commit=commands=>{
  for(const command of commands){
   checkPreconditions(doc,command);
   apply(doc,command);
  }
 };
 const seed=schemaVersion=>projectCurrentSeed({LoroDoc,source:doc.export({mode:'snapshot'}),
  seedId:'inventory-seed',peerId:'53',schemaVersion});
 assert.equal(projectLocalCooking(doc).inventory,undefined);
 assert.equal(Object.keys(doc.toJSON()).some(name=>name.startsWith('inventory-')),false);
 for(const version of [1,4])assert.doesNotThrow(()=>seed(version));

 const inventory=[{id:'stock',name:'Batteries',counts:{garage:10,pantry:0}}];
 const counts=planInventoryAction({doc,before:[],after:inventory,actionId:'count',author:'a',at});
 assert.throws(()=>checkPreconditions(doc,counts[1]),/MISSING_DEPENDENCY/);
 assert.throws(()=>validate({...counts[1],data:{...counts[1].data,area:'shed'}}),/MALFORMED/);
 commit(counts);
 assert.throws(()=>seed(1),/UNSUPPORTED_SEED_SOURCE/);
 const inventorySeed=seed(4);
 verifyCurrentSeed({LoroDoc,snapshot:inventorySeed.snapshot,seed:inventorySeed,schemaVersion:4,requireComplete:true});
 const seededCountsDoc=new LoroDoc();
 seededCountsDoc.import(inventorySeed.snapshot);
 assert.deepEqual(projectLocalCooking(seededCountsDoc).inventory,inventory);

 const destination={itemId:'stock',area:'garage'};
 let shopping=emptyShoppingState();
 let pantry=[];
 const plan=(after,pantryAfter,actionId)=>planShoppingAction({doc,before:shopping,after,
  pantryBefore:pantry,pantryAfter,actionId,author:'a',at});
 const save=(next,actionId,nextPantry=pantry)=>{
  commit(plan(next,nextPantry,actionId));
  shopping=next;
  pantry=nextPantry;
 };
 save(appendShoppingItems(createShoppingList(shopping,{id:'list',cycleId:'first',name:'Market',at}),'list',[
  {id:'need',name:'Batteries',displayQuantity:'3',inventory:destination,at},
  {id:'legacy',name:'Carrots',at}
 ]),'needs');
 assert.equal(projectCooking(doc).shopping.purchases.length,0);
 save(setShoppingItemChecked(setShoppingItemChecked(shopping,'need','first',true,at),'legacy','first',true,at),'check');
 const first=applyShoppingPurchase(shopping,pantry,{id:'purchase-one',listId:'list',purchaseCycleId:'first',purchasedAt:at,inventoryQuantities:{need:2}});
 const [purchase]=plan(first.shopping,first.pantry,'purchase-one');
 const {acquisitions:_omitted,...withoutAcquisitions}=purchase.data;
 assert.doesNotThrow(()=>validate({...purchase,data:withoutAcquisitions}));
 assert.throws(()=>checkPreconditions(doc,{...purchase,data:withoutAcquisitions}),/MALFORMED/);
 assert.throws(()=>checkPreconditions(doc,{...purchase,data:{...purchase.data,
  acquisitions:[{shoppingItemId:'need',...destination,area:'pantry',quantity:3}]}}),/MALFORMED/);
 save(first.shopping,'purchase-one',first.pantry);
 save(startNewPurchaseCycle(shopping,'list','second',later),'next-cycle');
 assert.equal(projectCooking(doc).shopping.items.find(item=>item.id==='need').checked,false);
 assert.equal(projectCooking(doc).shopping.items.find(item=>item.id==='need').displayQuantity,'3');
 save(setShoppingItemChecked(shopping,'need','second',true,later),'check-again');
 const second=applyShoppingPurchase(shopping,pantry,{id:'purchase-two',listId:'list',purchaseCycleId:'second',purchasedAt:later,inventoryQuantities:{need:5}});
 save(second.shopping,'purchase-two',second.pantry);

 const reopened=new LoroDoc();
 reopened.import(doc.export({mode:'snapshot'}));
 const result=projectLocalCooking(reopened);
 assert.deepEqual(result.inventory,inventory);
 assert.deepEqual(result.pantry.map(item=>item.name),['Carrots']);
 assert.deepEqual(result.shopping.items.find(item=>item.id==='need').inventory,destination);
 assert.deepEqual(result.shopping.purchases.map(purchase=>[purchase.id,purchase.acquisitions]),[
  ['purchase-one',[{shoppingItemId:'need',...destination,quantity:2}]],
  ['purchase-two',[{shoppingItemId:'need',...destination,quantity:5}]]
 ]);
});

test('buy again ignores same-name inventory recurring needs when replenishing Pantry', async () => {
 const {planInventoryAction}=await import('../app/inventory-actions.mjs');
 const {planPantryAction}=await import('../app/pantry-actions.mjs');
 const {projectLocalCooking}=await import('./app-projection.mjs');
 const {buyAgainFromPantry}=await import('../../domain/shopping.ts');
 const doc=new LoroDoc();doc.setPeerId('61');
 const commit=commands=>{for(const command of commands){checkPreconditions(doc,command);apply(doc,command);}};
 const rated=[{id:'p-rice',name:'Rice',preference:4,createdAt:at,updatedAt:at}];
 commit(planPantryAction({doc,before:[],after:rated,actionId:'pantry-rice',author:'a',at}));
 commit(planInventoryAction({doc,before:[],after:[{id:'inv-rice',name:'Rice',counts:{garage:5}}],actionId:'inv-rice',author:'a',at}));
 let shopping=createShoppingList(emptyShoppingState(),{id:'list',cycleId:'c1',name:'Market',at});
 shopping=appendShoppingItems(shopping,'list',[{id:'need-rice',name:'Rice',displayQuantity:'2',inventory:{itemId:'inv-rice',area:'garage'},at}]);
 commit(planShoppingAction({doc,before:emptyShoppingState(),after:shopping,pantryBefore:rated,pantryAfter:rated,actionId:'need',author:'a',at}));
 let pantry=rated;
 const moved=buyAgainFromPantry(shopping,pantry,{},{pantryItemId:'p-rice',itemId:'buy-rice',newList:{id:'unused',cycleId:'unused',name:'x',at:later},at:later});
 assert.equal(moved.alreadyListed,false);
 assert.equal(moved.shopping.items.length,2);
 commit(planShoppingAction({doc,before:shopping,after:moved.shopping,pantryBefore:pantry,pantryAfter:moved.pantry,actionId:'buy-again',author:'a',at:later}));
 shopping=moved.shopping;pantry=moved.pantry;
 shopping=setShoppingItemChecked(setShoppingItemChecked(shopping,'need-rice','c1',true,later),'buy-rice','c1',true,later);
 commit(planShoppingAction({doc,before:moved.shopping,after:shopping,pantryBefore:pantry,pantryAfter:pantry,actionId:'check',author:'a',at:later}));
 const localBefore=projectLocalCooking(doc);
 const purchase=applyShoppingPurchase(shopping,pantry,{id:'buy-both',listId:'list',purchaseCycleId:'c1',purchasedAt:later,inventoryQuantities:{'need-rice':3}},localBefore.rememberedPantryPreferences);
 commit(planShoppingAction({doc,before:shopping,after:purchase.shopping,pantryBefore:pantry,pantryAfter:purchase.pantry,actionId:'purchase-both',author:'a',at:later}));
 const local=projectLocalCooking(doc);
 assert.deepEqual(local.pantry.map(item=>[item.name,item.preference]),[['Rice',4]]);
 assert.deepEqual(local.shopping.purchases[0].acquisitions,[{shoppingItemId:'need-rice',itemId:'inv-rice',area:'garage',quantity:3}]);
});

test('offline duplicate inventory items can be merged while preserving purchase links and resolving concurrent cycles', async () => {
 const {planInventoryAction}=await import('../app/inventory-actions.mjs');
 const {projectLocalCooking}=await import('./app-projection.mjs');
 const peerA=new LoroDoc();peerA.setPeerId('71');
 const peerB=new LoroDoc();peerB.setPeerId('72');
 const commit=(doc,commands,options={})=>{for(const command of commands){checkPreconditions(doc,command,options);apply(doc,command);}};
 commit(peerA,planInventoryAction({doc:peerA,before:[],after:[{id:'item-a',name:'Batteries',counts:{garage:10}}],actionId:'a-create',author:'a',at}));
 commit(peerB,planInventoryAction({doc:peerB,before:[],after:[{id:'item-b',name:'Batteries',counts:{pantry:4}}],actionId:'b-create',author:'b',at}));
 let shopB=createShoppingList(emptyShoppingState(),{id:'list-b',cycleId:'c1',name:'Hardware',at});
 shopB=appendShoppingItems(shopB,'list-b',[{id:'need-b',name:'Batteries',displayQuantity:'2',inventory:{itemId:'item-b',area:'garage'},at}]);
 commit(peerB,planShoppingAction({doc:peerB,before:emptyShoppingState(),after:shopB,pantryBefore:[],pantryAfter:[],actionId:'b-need',author:'b',at}));
 const checkedB=setShoppingItemChecked(shopB,'need-b','c1',true,later);
 commit(peerB,planShoppingAction({doc:peerB,before:shopB,after:checkedB,pantryBefore:[],pantryAfter:[],actionId:'b-check',author:'b',at:later}));
 const boughtB=applyShoppingPurchase(checkedB,[],{id:'buy-b',listId:'list-b',purchaseCycleId:'c1',purchasedAt:later,inventoryQuantities:{'need-b':6}});
 commit(peerB,planShoppingAction({doc:peerB,before:checkedB,after:boughtB.shopping,pantryBefore:[],pantryAfter:[],actionId:'b-buy',author:'b',at:later}));
 peerA.import(peerB.export({mode:'snapshot'}));
 peerB.import(peerA.export({mode:'snapshot'}));
 const beforeMerge=projectLocalCooking(peerA).inventory;
 assert.equal(beforeMerge.length,2);
 assert.throws(()=>planInventoryAction({doc:peerA,before:beforeMerge,after:[beforeMerge[0]],actionId:'drop',author:'a',at:later}),/UNSUPPORTED_EDIT/);
 const mergedState=[{id:'item-a',name:'Batteries',counts:{garage:10,pantry:4},mergedIds:['item-b']}];
 const mergeCmds=planInventoryAction({doc:peerA,before:beforeMerge,after:mergedState,actionId:'merge-ab',author:'a',at:later});
 assert.ok(mergeCmds.some(c=>c.kind==='inventory-item-merge'&&c.data.fromItemId==='item-b'&&c.data.intoItemId==='item-a'));
 commit(peerA,mergeCmds);
 const reopened=new LoroDoc();reopened.import(peerA.export({mode:'snapshot'}));
 const afterA=projectLocalCooking(reopened);
 assert.deepEqual(afterA.inventory,mergedState);
 assert.deepEqual(afterA.shopping.purchases[0].acquisitions,[{shoppingItemId:'need-b',itemId:'item-b',area:'garage',quantity:6}]);
 // Concurrent reverse merge (item-a -> item-b) on peerB converges deterministically without cycles.
 const reverseCmds=planInventoryAction({doc:peerB,before:projectLocalCooking(peerB).inventory,after:[{id:'item-b',name:'Batteries',counts:{garage:10,pantry:4},mergedIds:['item-a']}],actionId:'merge-ba',author:'b',at:later});
 commit(peerB,reverseCmds);
 peerA.import(peerB.export({mode:'snapshot'}));
 peerB.import(peerA.export({mode:'snapshot'}));
 assert.deepEqual(projectLocalCooking(peerA).inventory,projectLocalCooking(peerB).inventory);
 assert.equal(projectLocalCooking(peerA).inventory.length,1);
 assert.deepEqual(projectLocalCooking(peerA).inventory[0].mergedIds,['item-b']);

 // S8: cycle representative (item-a) can still absorb another duplicate (item-c) and be merged into an earlier ID (item-0).
 commit(peerA,planInventoryAction({doc:peerA,before:projectLocalCooking(peerA).inventory,after:[...projectLocalCooking(peerA).inventory,{id:'item-c',name:'Batteries',counts:{}}],actionId:'c-create',author:'a',at:later}));
 const withC=projectLocalCooking(peerA).inventory;
 const mergeCIntoA=planInventoryAction({doc:peerA,before:withC,after:[{id:'item-a',name:'Batteries',counts:{garage:10,pantry:4},mergedIds:['item-b','item-c']}],actionId:'merge-ca',author:'a',at:later});
 commit(peerA,mergeCIntoA);
 assert.deepEqual(projectLocalCooking(peerA).inventory,[{id:'item-a',name:'Batteries',counts:{garage:10,pantry:4},mergedIds:['item-b','item-c']}]);
 commit(peerA,planInventoryAction({doc:peerA,before:projectLocalCooking(peerA).inventory,after:[{id:'item-0',name:'Batteries',counts:{}},...projectLocalCooking(peerA).inventory],actionId:'0-create',author:'a',at:later}));
 const withZero=projectLocalCooking(peerA).inventory;
 const mergeAIntoZero=planInventoryAction({doc:peerA,before:withZero,after:[{id:'item-0',name:'Batteries',counts:{},mergedIds:['item-a','item-b','item-c']}],actionId:'merge-a0',author:'a',at:later});
 commit(peerA,mergeAIntoZero);
 // S7 fallback also preserves counts from absorbed items when target has no direct count yet.
 assert.deepEqual(projectLocalCooking(peerA).inventory,[{id:'item-0',name:'Batteries',counts:{garage:10,pantry:4},mergedIds:['item-a','item-b','item-c']}]);
});

test('offline count on a merged duplicate remains visible, updatable, and unrelated merges are rejected', async () => {
 const {planInventoryAction}=await import('../app/inventory-actions.mjs');
 const {projectLocalCooking}=await import('./app-projection.mjs');
 const peerA=new LoroDoc();peerA.setPeerId('81');
 const peerB=new LoroDoc();peerB.setPeerId('82');
 const commit=(doc,commands,options={})=>{for(const command of commands){checkPreconditions(doc,command,options);apply(doc,command);}};
 commit(peerA,planInventoryAction({doc:peerA,before:[],after:[{id:'item-a',name:'Batteries',counts:{pantry:4}}],actionId:'a-init',author:'a',at}));
 commit(peerB,planInventoryAction({doc:peerB,before:[],after:[{id:'item-b',name:'Batteries',counts:{}}],actionId:'b-init',author:'b',at}));
 peerA.import(peerB.export({mode:'snapshot'}));
 peerB.import(peerA.export({mode:'snapshot'}));
 // Offline: peerA merges item-b -> item-a while peerB records garage: 8 on item-b.
 commit(peerA,planInventoryAction({doc:peerA,before:projectLocalCooking(peerA).inventory,after:[{id:'item-a',name:'Batteries',counts:{pantry:4},mergedIds:['item-b']}],actionId:'a-merge',author:'a',at:later}));
 commit(peerB,planInventoryAction({doc:peerB,before:projectLocalCooking(peerB).inventory,after:[{id:'item-a',name:'Batteries',counts:{pantry:4}},{id:'item-b',name:'Batteries',counts:{garage:8}}],actionId:'b-count',author:'b',at:later}));
 peerA.import(peerB.export({mode:'snapshot'}));
 peerB.import(peerA.export({mode:'snapshot'}));
 assert.deepEqual(projectLocalCooking(peerA).inventory,[{id:'item-a',name:'Batteries',counts:{pantry:4,garage:8},mergedIds:['item-b']}]);
 assert.deepEqual(projectLocalCooking(peerB).inventory,projectLocalCooking(peerA).inventory);
 // Subsequent count update on the fallback-projected area succeeds cleanly.
 commit(peerA,planInventoryAction({doc:peerA,before:projectLocalCooking(peerA).inventory,after:[{id:'item-a',name:'Batteries',counts:{pantry:4,garage:12},mergedIds:['item-b']}],actionId:'a-recount',author:'a',at:later}));
 assert.deepEqual(projectLocalCooking(peerA).inventory,[{id:'item-a',name:'Batteries',counts:{pantry:4,garage:12},mergedIds:['item-b']}]);

 // S9: merging unrelated items (Flour into Batteries) is rejected locally and on import.
 commit(peerA,planInventoryAction({doc:peerA,before:projectLocalCooking(peerA).inventory,after:[...projectLocalCooking(peerA).inventory,{id:'item-flour',name:'Flour',counts:{pantry:2}}],actionId:'flour',author:'a',at:later}));
 const itemsMap=peerA.getMap('inventory-items');
 const unrelatedMerge={version:1,kind:'inventory-item-merge',commandId:'bad-merge',effectId:'bad-merge',dependencyEffectIds:[itemsMap.get('item-flour').effectId,itemsMap.get('item-a').effectId],data:{fromItemId:'item-flour',intoItemId:'item-a',author:'a',at:later}};
 assert.throws(()=>checkPreconditions(peerA,unrelatedMerge),/MALFORMED_COMMAND/);
 assert.throws(()=>checkPreconditions(peerA,unrelatedMerge,{importing:true}),/MALFORMED_COMMAND/);

 // S13: importing a merge targeting an already-absorbed item at the sender's causal snapshot is rejected.
 commit(peerA,planInventoryAction({doc:peerA,before:projectLocalCooking(peerA).inventory,after:[...projectLocalCooking(peerA).inventory,{id:'item-d',name:'Batteries',counts:{}}],actionId:'d-create',author:'a',at:later}));
 const mergesMap=peerA.getMap('inventory-merges');
 const hijackAbsorbed={version:1,kind:'inventory-item-merge',commandId:'hijack',effectId:'hijack',dependencyEffectIds:[itemsMap.get('item-b').effectId,itemsMap.get('item-d').effectId,mergesMap.get('item-b').effectId],data:{fromItemId:'item-b',intoItemId:'item-d',author:'a',at:later}};
 assert.throws(()=>checkPreconditions(peerA,hijackAbsorbed,{importing:true}),/CONFLICT/);
});

test('confirming an inherited count during a second merge writes it directly, and fallback compares UTC timestamps', async () => {
 const {planInventoryAction}=await import('../app/inventory-actions.mjs');
 const {projectLocalCooking}=await import('./app-projection.mjs');
 // S11: item-a has inherited garage: 4 from item-b; merging newer item-c (garage: 8) while confirming 4 persists 4 directly.
 const doc=new LoroDoc();doc.setPeerId('91');
 const commit=(d,cmds)=>{for(const c of cmds){checkPreconditions(d,c);apply(d,c);}};
 commit(doc,planInventoryAction({doc,before:[],after:[{id:'item-a',name:'Batteries',counts:{}}],actionId:'a',author:'a',at:'2026-01-01T10:00:00.000Z'}));
 commit(doc,planInventoryAction({doc,before:projectLocalCooking(doc).inventory,after:[{id:'item-a',name:'Batteries',counts:{}},{id:'item-b',name:'Batteries',counts:{garage:4}}],actionId:'b',author:'a',at:'2026-01-01T11:00:00.000Z'}));
 // Merge item-b into item-a without writing direct count on item-a.
 const items=doc.getMap('inventory-items');
 commit(doc,[{version:1,kind:'inventory-item-merge',commandId:'m-ba',effectId:'m-ba',dependencyEffectIds:[items.get('item-b').effectId,items.get('item-a').effectId],data:{fromItemId:'item-b',intoItemId:'item-a',author:'a',at:'2026-01-01T11:30:00.000Z'}}]);
 assert.deepEqual(projectLocalCooking(doc).inventory,[{id:'item-a',name:'Batteries',counts:{garage:4},mergedIds:['item-b']}]);
 commit(doc,planInventoryAction({doc,before:projectLocalCooking(doc).inventory,after:[...projectLocalCooking(doc).inventory,{id:'item-c',name:'Batteries',counts:{garage:8}}],actionId:'c',author:'a',at:'2026-01-01T12:00:00.000Z'}));
 const beforeSecond=projectLocalCooking(doc).inventory;
 const secondMerge=planInventoryAction({doc,before:beforeSecond,after:[{id:'item-a',name:'Batteries',counts:{garage:4},mergedIds:['item-b','item-c']}],actionId:'m-ca',author:'a',at:'2026-01-01T13:00:00.000Z'});
 assert.ok(secondMerge.some(c=>c.kind==='inventory-count'&&c.data.itemId==='item-a'&&c.data.area==='garage'&&c.data.quantity===4));
 commit(doc,secondMerge);
 assert.deepEqual(projectLocalCooking(doc).inventory,[{id:'item-a',name:'Batteries',counts:{garage:4},mergedIds:['item-b','item-c']}]);

 // S12: fallback timestamp comparison uses UTC instant, not raw string order (+02:00 12:00 = 10:00Z < 11:00Z).
 const tzDoc=new LoroDoc();tzDoc.setPeerId('92');
 commit(tzDoc,planInventoryAction({doc:tzDoc,before:[],after:[{id:'tz-a',name:'Tape',counts:{}}],actionId:'tza',author:'a',at:'2026-01-01T09:00:00Z'}));
 commit(tzDoc,planInventoryAction({doc:tzDoc,before:projectLocalCooking(tzDoc).inventory,after:[{id:'tz-a',name:'Tape',counts:{}},{id:'tz-b',name:'Tape',counts:{garage:1}}],actionId:'tzb',author:'a',at:'2026-01-01T12:00:00+02:00'}));
 commit(tzDoc,planInventoryAction({doc:tzDoc,before:projectLocalCooking(tzDoc).inventory,after:[...projectLocalCooking(tzDoc).inventory,{id:'tz-c',name:'Tape',counts:{garage:2}}],actionId:'tzc',author:'a',at:'2026-01-01T11:00:00Z'}));
 const tzItems=tzDoc.getMap('inventory-items');
 commit(tzDoc,[
  {version:1,kind:'inventory-item-merge',commandId:'tzm1',effectId:'tzm1',dependencyEffectIds:[tzItems.get('tz-b').effectId,tzItems.get('tz-a').effectId],data:{fromItemId:'tz-b',intoItemId:'tz-a',author:'a',at:'2026-01-01T13:00:00Z'}},
  {version:1,kind:'inventory-item-merge',commandId:'tzm2',effectId:'tzm2',dependencyEffectIds:[tzItems.get('tz-c').effectId,tzItems.get('tz-a').effectId],data:{fromItemId:'tz-c',intoItemId:'tz-a',author:'a',at:'2026-01-01T13:01:00Z'}}
 ]);
 assert.equal(projectLocalCooking(tzDoc).inventory[0].counts.garage,2);

 // S12: zoneless timestamps are rejected by inventory command validation.
 for(const bad of [
  {version:1,kind:'inventory-item-create',commandId:'z1',effectId:'z1',dependencyEffectIds:[],data:{itemId:'z',name:'Tape',author:'a',at:'2026-01-01T12:00:00'}},
  {version:1,kind:'inventory-count',commandId:'z2',effectId:'z2',dependencyEffectIds:[],data:{itemId:'z',area:'garage',quantity:1,author:'a',at:'2026-01-01T12:00:00'}},
  {version:1,kind:'inventory-item-merge',commandId:'z3',effectId:'z3',dependencyEffectIds:[],data:{fromItemId:'z',intoItemId:'y',author:'a',at:'2026-01-01T12:00:00'}}
 ])assert.throws(()=>validate(bad),/MALFORMED_COMMAND/);

 // S13: shared-draft reconstruction accepts concurrent reverse merges via isCausalEffect while still rejecting causal hijacks.
 const recDoc=new LoroDoc();recDoc.setPeerId('93');
 commit(recDoc,planInventoryAction({doc:recDoc,before:[],after:[{id:'ra',name:'Batteries',counts:{}}],actionId:'ra',author:'a',at}));
 commit(recDoc,planInventoryAction({doc:recDoc,before:projectLocalCooking(recDoc).inventory,after:[{id:'ra',name:'Batteries',counts:{}},{id:'rb',name:'Batteries',counts:{}}],actionId:'rb',author:'b',at}));
 commit(recDoc,planInventoryAction({doc:recDoc,before:projectLocalCooking(recDoc).inventory,after:[...projectLocalCooking(recDoc).inventory,{id:'rc',name:'Batteries',counts:{}}],actionId:'rc',author:'c',at}));
 const recItems=recDoc.getMap('inventory-items');
 const m1={version:1,kind:'inventory-item-merge',commandId:'m1',effectId:'m1',dependencyEffectIds:[recItems.get('rb').effectId,recItems.get('ra').effectId],data:{fromItemId:'rb',intoItemId:'ra',author:'a',at:later}};
 const m2={version:1,kind:'inventory-item-merge',commandId:'m2',effectId:'m2',dependencyEffectIds:[recItems.get('ra').effectId,recItems.get('rb').effectId],data:{fromItemId:'ra',intoItemId:'rb',author:'b',at:later}};
 const hijack={version:1,kind:'inventory-item-merge',commandId:'m3',effectId:'m3',dependencyEffectIds:[recItems.get('rb').effectId,recItems.get('rc').effectId,'m1'],data:{fromItemId:'rb',intoItemId:'rc',author:'c',at:later}};
 commit(recDoc,[m1]);
 // m1 is concurrent with m2 (not a causal ancestor of m2) -> allowed in shared draft reconstruction.
 assert.doesNotThrow(()=>checkPreconditions(recDoc,m2,{importing:true,isCausalEffect:id=>id!=='m1'}));
 // m1 IS a causal ancestor of hijack -> still rejected in shared draft reconstruction.
 assert.throws(()=>checkPreconditions(recDoc,hijack,{importing:true,isCausalEffect:()=>true}),/CONFLICT/);
});

test('pilot-off purchase option buys ordinary checked groceries without touching checked inventory needs', () => {
 let shopping=createShoppingList(emptyShoppingState(),{id:'list',cycleId:'c1',name:'Market',at});
 shopping=appendShoppingItems(shopping,'list',[
  {id:'inv-need',name:'Batteries',displayQuantity:'2',inventory:{itemId:'stock',area:'garage'},at},
  {id:'pantry-item',name:'Carrots',at}
 ]);
 shopping=setShoppingItemChecked(setShoppingItemChecked(shopping,'inv-need','c1',true,later),'pantry-item','c1',true,later);
 const result=applyShoppingPurchase(shopping,[],{id:'buy-ordinary',listId:'list',purchaseCycleId:'c1',purchasedAt:later},{},{includeInventory:false});
 assert.equal(result.applied,true);
 assert.deepEqual(result.pantry.map(item=>item.name),['Carrots']);
 assert.equal(result.shopping.purchases[0].acquisitions,undefined);
 assert.deepEqual(result.shopping.purchases[0].itemIds,['pantry-item']);
 assert.equal(result.shopping.items.find(item=>item.id==='inv-need')?.purchasedCycleId,undefined);
 assert.equal(result.shopping.items.find(item=>item.id==='inv-need')?.checked,true);
});

test('concurrent offline area transfers converge deterministically with conservation, reconciliation, replay dedup, and v4 seed projection', async () => {
 const {planInventoryAction}=await import('../app/inventory-actions.mjs');
 const {projectLocalCooking}=await import('./app-projection.mjs');
 const commit=(doc,commands,options={})=>{for(const command of commands){checkPreconditions(doc,command,options);apply(doc,command);}};

 const peerA=new LoroDoc();peerA.setPeerId('101');
 commit(peerA,planInventoryAction({doc:peerA,before:[],after:[{id:'stock-bat',name:'Batteries',counts:{garage:10,pantry:0}}],actionId:'init',author:'PRIVATE_AUTHOR_CANARY',at:'2026-01-01T10:00:00.000Z'}));
 // Record a separate purchase acquisition so we verify acquisition history remains distinct from transfers.
 let shop=createShoppingList(emptyShoppingState(),{id:'list-1',cycleId:'c1',name:'Hardware',at:'2026-01-01T10:01:00.000Z'});
 shop=appendShoppingItems(shop,'list-1',[{id:'need-1',name:'Batteries',displayQuantity:'2',inventory:{itemId:'stock-bat',area:'garage'},at:'2026-01-01T10:01:00.000Z'}]);
 commit(peerA,planShoppingAction({doc:peerA,before:emptyShoppingState(),after:shop,pantryBefore:[],pantryAfter:[],actionId:'shop-init',author:'a',at:'2026-01-01T10:01:00.000Z'}));
 const checkedShop=setShoppingItemChecked(shop,'need-1','c1',true,'2026-01-01T10:02:00.000Z');
 commit(peerA,planShoppingAction({doc:peerA,before:shop,after:checkedShop,pantryBefore:[],pantryAfter:[],actionId:'shop-chk',author:'a',at:'2026-01-01T10:02:00.000Z'}));
 const bought=applyShoppingPurchase(checkedShop,[],{id:'buy-1',listId:'list-1',purchaseCycleId:'c1',purchasedAt:'2026-01-01T10:03:00.000Z',inventoryQuantities:{'need-1':4}});
 commit(peerA,planShoppingAction({doc:peerA,before:checkedShop,after:bought.shopping,pantryBefore:[],pantryAfter:[],actionId:'shop-buy',author:'a',at:'2026-01-01T10:03:00.000Z'}));

 const peerB=new LoroDoc();peerB.setPeerId('102');
 peerB.import(peerA.export({mode:'snapshot'}));

 // Peer A offline moves 7 Garage -> Pantry; Peer B offline moves 6 Garage -> Pantry.
 const beforeA=projectLocalCooking(peerA).inventory;
 const txACmds=planInventoryAction({doc:peerA,before:beforeA,after:[{...beforeA[0],counts:{garage:3,pantry:7},transfers:[{id:'tx-a',itemId:'stock-bat',fromArea:'garage',toArea:'pantry',quantity:7,at:'2026-01-01T11:00:00.000Z',status:'applied'}]}],actionId:'move-a',author:'a',at:'2026-01-01T11:00:00.000Z'});
 commit(peerA,txACmds);

 const beforeB=projectLocalCooking(peerB).inventory;
 const txBCmds=planInventoryAction({doc:peerB,before:beforeB,after:[{...beforeB[0],counts:{garage:4,pantry:6},transfers:[{id:'tx-b',itemId:'stock-bat',fromArea:'garage',toArea:'pantry',quantity:6,at:'2026-01-01T11:05:00.000Z',status:'applied'}]}],actionId:'move-b',author:'b',at:'2026-01-01T11:05:00.000Z'});
 commit(peerB,txBCmds);

 // Check BOTH delivery orders (A-then-B and B-then-A) plus replay deduplication!
 const orderAB=new LoroDoc();orderAB.setPeerId('103');
 orderAB.import(peerA.export({mode:'snapshot'}));
 orderAB.import(peerB.export({mode:'snapshot'}));
 orderAB.import(peerA.export({mode:'snapshot'})); // duplicate replay

 const orderBA=new LoroDoc();orderBA.setPeerId('104');
 orderBA.import(peerB.export({mode:'snapshot'}));
 orderBA.import(peerA.export({mode:'snapshot'}));
 orderBA.import(peerB.export({mode:'snapshot'})); // duplicate replay

 const projAB=projectLocalCooking(orderAB),projBA=projectLocalCooking(orderBA);
 assert.deepEqual(projAB,projBA);
 assert.deepEqual(projAB.inventory[0].counts,{garage:3,pantry:7});
 assert.equal(projAB.inventory[0].counts.garage+projAB.inventory[0].counts.pantry,10);
 assert.deepEqual(projAB.inventory[0].reconciliations,[{
  transferId:'tx-b',itemId:'stock-bat',fromArea:'garage',toArea:'pantry',
  requested:6,available:3,reason:'insufficient-stock',at:'2026-01-01T11:05:00.000Z'
 }]);
 assert.deepEqual(projAB.shopping.purchases[0].acquisitions,[{shoppingItemId:'need-1',itemId:'stock-bat',area:'garage',quantity:4}]);

 // Schema v4 current-only seed preserves 3/7, reconciliation, recurring need, and acquisition without author canary leakage.
 const conflictSeed=projectCurrentSeed({LoroDoc,source:orderAB.export({mode:'snapshot'}),seedId:'s-conflict',peerId:'105',includeLocalMapping:true,schemaVersion:4});
 verifyCurrentSeed({LoroDoc,snapshot:conflictSeed.snapshot,seed:conflictSeed,schemaVersion:4,requireComplete:true});
 const seededConflictDoc=new LoroDoc();
 seededConflictDoc.import(conflictSeed.snapshot);
 assert.equal(JSON.stringify(seededConflictDoc.exportJsonUpdates(undefined,undefined,false)).includes('PRIVATE_AUTHOR_CANARY'),false);
 const seededProj=projectLocalCooking(seededConflictDoc);
 assert.deepEqual(seededProj.inventory[0].counts,{garage:3,pantry:7});
 assert.equal(seededProj.inventory[0].reconciliations.length,1);
 assert.equal(seededProj.inventory[0].reconciliations[0].requested,6);
 assert.equal(seededProj.inventory[0].reconciliations[0].available,3);
 assert.deepEqual(seededProj.shopping.items[0].inventory,{itemId:'stock-bat',area:'garage'});
 assert.deepEqual(seededProj.shopping.purchases[0].acquisitions,[{shoppingItemId:'need-1',itemId:'stock-bat',area:'garage',quantity:4}]);

 // Physical recount on Garage (even confirming 3) clears the reconciliation while keeping Pantry = 7.
 const recountGarage=planInventoryAction({doc:orderAB,before:projAB.inventory,after:[{...projAB.inventory[0],counts:{garage:3,pantry:7},reconciliations:undefined}],actionId:'recount-g',author:'a',at:'2026-01-01T12:00:00.000Z'});
 assert.equal(recountGarage.length,1);
 assert.equal(recountGarage[0].kind,'inventory-count');
 commit(orderAB,recountGarage);
 const afterGarageRecount=projectLocalCooking(orderAB);
 assert.deepEqual(afterGarageRecount.inventory[0].counts,{garage:3,pantry:7});
 assert.equal(afterGarageRecount.inventory[0].reconciliations,undefined);

 // Recounting Pantry too supersedes all historical transfers so a subsequent v4 seed prunes inventory-transfers cleanly.
 const recountPantry=planInventoryAction({doc:orderAB,before:afterGarageRecount.inventory,after:[{...afterGarageRecount.inventory[0],counts:{garage:3,pantry:8}}],actionId:'recount-p',author:'a',at:'2026-01-01T12:05:00.000Z'});
 commit(orderAB,recountPantry);
 const settledSeed=projectCurrentSeed({LoroDoc,source:orderAB.export({mode:'snapshot'}),seedId:'s-settled',peerId:'106',includeLocalMapping:true,schemaVersion:4});
 verifyCurrentSeed({LoroDoc,snapshot:settledSeed.snapshot,seed:settledSeed,schemaVersion:4,requireComplete:true});
 const settledDoc=new LoroDoc();settledDoc.import(settledSeed.snapshot);
 assert.equal(Object.keys(settledDoc.toJSON()['inventory-transfers']??{}).length,0);
 assert.deepEqual(projectLocalCooking(settledDoc).inventory[0].counts,{garage:3,pantry:8});

 // Backwards compatibility: inventory-count retains exact 1-op layout (inventory-counts + domain-effects only).
 const compatDoc=new LoroDoc();compatDoc.setPeerId('107');
 const [createCmd,countCmd]=planInventoryAction({doc:compatDoc,before:[],after:[{id:'compat',name:'Tape',counts:{garage:5}}],actionId:'compat',author:'a',at:'2026-01-01T09:00:00.000Z'});
 commit(compatDoc,[createCmd]);
 const beforeCountVersion=compatDoc.oplogVersion();
 commit(compatDoc,[countCmd]);
 assert.equal(operations(countCmd).length,2); // 1 inventory-counts op + 1 domain-effects marker
 validateOperations(countCmd,compatDoc.exportJsonUpdates(beforeCountVersion,undefined,false).changes);

 // Follow-up transfer provenance: moving stock supplied by a prior transfer includes that prior transfer in dependencyEffectIds.
 const chainDoc=new LoroDoc();chainDoc.setPeerId('108');
 commit(chainDoc,planInventoryAction({doc:chainDoc,before:[],after:[{id:'chain',name:'Flour',counts:{garage:10}}],actionId:'ch-init',author:'a',at:'2026-01-01T10:00:00.000Z'}));
 const ch1Before=projectLocalCooking(chainDoc).inventory;
 const [tx1]=planInventoryAction({doc:chainDoc,before:ch1Before,after:[{...ch1Before[0],counts:{garage:4,pantry:6},transfers:[{id:'ch-tx1',itemId:'chain',fromArea:'garage',toArea:'pantry',quantity:6,at:'2026-01-01T11:00:00.000Z',status:'applied'}]}],actionId:'ch-m1',author:'a',at:'2026-01-01T11:00:00.000Z'});
 commit(chainDoc,[tx1]);
 const ch2Before=projectLocalCooking(chainDoc).inventory;
 const [tx2]=planInventoryAction({doc:chainDoc,before:ch2Before,after:[{...ch2Before[0],counts:{garage:6,pantry:4},transfers:[...ch2Before[0].transfers,{id:'ch-tx2',itemId:'chain',fromArea:'pantry',toArea:'garage',quantity:2,at:'2026-01-01T12:00:00.000Z',status:'applied'}]}],actionId:'ch-m2',author:'a',at:'2026-01-01T12:00:00.000Z'});
 assert.ok(tx2.dependencyEffectIds.includes('ch-tx1'));
 commit(chainDoc,[tx2]);
 assert.deepEqual(projectLocalCooking(chainDoc).inventory[0].counts,{garage:6,pantry:4});

 // Seed pruning must NOT drop tx1 when an interleaved Garage recount (T2.5) and later Pantry recount (T4) bracket tx2 (T3).
 const interleaved=new LoroDoc();interleaved.setPeerId('109');
 commit(interleaved,planInventoryAction({doc:interleaved,before:[],after:[{id:'il',name:'Flour',counts:{garage:10}}],actionId:'il-0',author:'a',at:'2026-01-01T10:00:00.000Z'}));
 commit(interleaved,planInventoryAction({doc:interleaved,before:projectLocalCooking(interleaved).inventory,after:[{...projectLocalCooking(interleaved).inventory[0],counts:{garage:4,pantry:6},transfers:[{id:'il-tx1',itemId:'il',fromArea:'garage',toArea:'pantry',quantity:6,at:'2026-01-01T11:00:00.000Z',status:'applied'}]}],actionId:'il-1',author:'a',at:'2026-01-01T11:00:00.000Z'}));
 commit(interleaved,planInventoryAction({doc:interleaved,before:projectLocalCooking(interleaved).inventory,after:[{...projectLocalCooking(interleaved).inventory[0],counts:{garage:5,pantry:6}}],actionId:'il-g',author:'a',at:'2026-01-01T11:30:00.000Z'}));
 commit(interleaved,planInventoryAction({doc:interleaved,before:projectLocalCooking(interleaved).inventory,after:[{...projectLocalCooking(interleaved).inventory[0],counts:{garage:7,pantry:4},transfers:[...projectLocalCooking(interleaved).inventory[0].transfers,{id:'il-tx2',itemId:'il',fromArea:'pantry',toArea:'garage',quantity:2,at:'2026-01-01T12:00:00.000Z',status:'applied'}]}],actionId:'il-2',author:'a',at:'2026-01-01T12:00:00.000Z'}));
 commit(interleaved,planInventoryAction({doc:interleaved,before:projectLocalCooking(interleaved).inventory,after:[{...projectLocalCooking(interleaved).inventory[0],counts:{garage:7,pantry:3}}],actionId:'il-p',author:'a',at:'2026-01-01T13:00:00.000Z'}));
 assert.deepEqual(projectLocalCooking(interleaved).inventory[0].counts,{garage:7,pantry:3});
 const ilSeed=projectCurrentSeed({LoroDoc,source:interleaved.export({mode:'snapshot'}),seedId:'s-il',peerId:'110',includeLocalMapping:true,schemaVersion:4});
 verifyCurrentSeed({LoroDoc,snapshot:ilSeed.snapshot,seed:ilSeed,schemaVersion:4,requireComplete:true});
 const ilSeeded=new LoroDoc();ilSeeded.import(ilSeed.snapshot);
 assert.deepEqual(projectLocalCooking(ilSeeded).inventory[0].counts,{garage:7,pantry:3});

 // Two-generation seed + transfer + recount keeps seeded baselines intact.
 const gen1Doc=new LoroDoc();gen1Doc.setPeerId('111');
 commit(gen1Doc,planInventoryAction({doc:gen1Doc,before:[],after:[{id:'g1',name:'Oats',counts:{garage:10}}],actionId:'g1-0',author:'a',at:'2026-01-01T08:00:00.000Z'}));
 const s1=projectCurrentSeed({LoroDoc,source:gen1Doc.export({mode:'snapshot'}),seedId:'s-g1',peerId:'112',includeLocalMapping:true,schemaVersion:4});
 const g1Seeded=new LoroDoc();g1Seeded.setPeerId('113');g1Seeded.import(s1.snapshot);
 commit(g1Seeded,planInventoryAction({doc:g1Seeded,before:projectLocalCooking(g1Seeded).inventory,after:[{...projectLocalCooking(g1Seeded).inventory[0],counts:{garage:3,pantry:7},transfers:[{id:'g1-tx1',itemId:'g1',fromArea:'garage',toArea:'pantry',quantity:7,at:'2026-01-01T09:00:00.000Z',status:'applied'}]}],actionId:'g1-tx',author:'a',at:'2026-01-01T09:00:00.000Z'}));
 commit(g1Seeded,planInventoryAction({doc:g1Seeded,before:projectLocalCooking(g1Seeded).inventory,after:[{...projectLocalCooking(g1Seeded).inventory[0],counts:{garage:5,pantry:7}}],actionId:'g1-rec',author:'a',at:'2026-01-01T10:00:00.000Z'}));
 assert.deepEqual(projectLocalCooking(g1Seeded).inventory[0].counts,{garage:5,pantry:7});
 assert.deepEqual(projectLocalCooking(g1Seeded).inventory[0].estimatedAreas,['pantry']);
 const s2=projectCurrentSeed({LoroDoc,source:g1Seeded.export({mode:'snapshot'}),seedId:'s-g2',peerId:'114',includeLocalMapping:true,schemaVersion:4});
 verifyCurrentSeed({LoroDoc,snapshot:s2.snapshot,seed:s2,schemaVersion:4,requireComplete:true});
 const g2Seeded=new LoroDoc();g2Seeded.import(s2.snapshot);
 assert.deepEqual(projectLocalCooking(g2Seeded).inventory[0].counts,{garage:5,pantry:7});
 assert.deepEqual(projectLocalCooking(g2Seeded).inventory[0].estimatedAreas,['pantry']);
});

test('S1: skewed clocks and far-future timestamps cannot break conservation or recount clearing', async () => {
 const {planInventoryAction}=await import('../app/inventory-actions.mjs');
 const {projectLocalCooking}=await import('./app-projection.mjs');
 const commit=(doc,commands,options={})=>{for(const command of commands){checkPreconditions(doc,command,options);apply(doc,command);}};

 // Case 1: Count pantry 10 at 10:10, then move 3 on a device whose clock says 10:05 -> 7/3, clean.
 const d1=new LoroDoc();d1.setPeerId('121');
 commit(d1,planInventoryAction({doc:d1,before:[],after:[{id:'i1',name:'Beans',counts:{pantry:10}}],actionId:'c1',author:'a',at:'2026-01-01T10:10:00.000Z'}));
 const b1=projectLocalCooking(d1).inventory;
 const [tx1]=planInventoryAction({doc:d1,before:b1,after:[{...b1[0],counts:{pantry:7,garage:3},transfers:[{id:'t1',itemId:'i1',fromArea:'pantry',toArea:'garage',quantity:3,at:'2026-01-01T10:05:00.000Z',status:'applied'}]}],actionId:'m1',author:'a',at:'2026-01-01T10:05:00.000Z'});
 // Remote un-clamped skewed transfer is rejected at preconditions; clamped transfer succeeds cleanly.
 assert.throws(()=>checkPreconditions(d1,{...tx1,data:{...tx1.data,at:'2026-01-01T10:05:00.000Z'}},{importing:true}),/MALFORMED_COMMAND/);
 commit(d1,[tx1]);
 assert.deepEqual(projectLocalCooking(d1).inventory[0].counts,{pantry:7,garage:3});
 assert.equal(projectLocalCooking(d1).inventory[0].reconciliations,undefined);
 // Even if injected directly with inverted clock, causal topo sort still orders count before transfer.
 const d1Raw=new LoroDoc();d1Raw.setPeerId('122');
 commit(d1Raw,planInventoryAction({doc:d1Raw,before:[],after:[{id:'i1',name:'Beans',counts:{pantry:10}}],actionId:'c1',author:'a',at:'2026-01-01T10:10:00.000Z'}));
 apply(d1Raw,{...tx1,data:{...tx1.data,at:'2026-01-01T10:05:00.000Z'}});
 assert.deepEqual(projectLocalCooking(d1Raw).inventory[0].counts,{pantry:7,garage:3});
 assert.equal(projectLocalCooking(d1Raw).inventory[0].reconciliations,undefined);

 // Case 2: Count 10 (10:20), recount 5 (10:10), then move 3 -> 2/3 (conservation holds).
 const d2=new LoroDoc();d2.setPeerId('123');
 commit(d2,planInventoryAction({doc:d2,before:[],after:[{id:'i2',name:'Beans',counts:{pantry:10}}],actionId:'c2a',author:'a',at:'2026-01-01T10:20:00.000Z'}));
 const r2=planInventoryAction({doc:d2,before:projectLocalCooking(d2).inventory,after:[{...projectLocalCooking(d2).inventory[0],counts:{pantry:5}}],actionId:'c2b',author:'a',at:'2026-01-01T10:10:00.000Z'});
 // Local skewed recount is rejected; legacy count-only import is tolerated and ordered causally.
 assert.throws(()=>checkPreconditions(d2,{...r2[0],data:{...r2[0].data,at:'2026-01-01T10:10:00.000Z'}}),/MALFORMED_COMMAND/);
 commit(d2,r2);
 const b2=projectLocalCooking(d2).inventory;
 commit(d2,planInventoryAction({doc:d2,before:b2,after:[{...b2[0],counts:{pantry:2,garage:3},transfers:[{id:'t2',itemId:'i2',fromArea:'pantry',toArea:'garage',quantity:3,at:'2026-01-01T10:11:00.000Z',status:'applied'}]}],actionId:'m2',author:'a',at:'2026-01-01T10:11:00.000Z'}));
 assert.deepEqual(projectLocalCooking(d2).inventory[0].counts,{pantry:2,garage:3});

 // Case 3: Move at 10:20, then recount pantry to 2 at 10:15 -> 2, clean (no reconciliation).
 const d3=new LoroDoc();d3.setPeerId('124');
 commit(d3,planInventoryAction({doc:d3,before:[],after:[{id:'i3',name:'Beans',counts:{pantry:10,garage:0}}],actionId:'c3',author:'a',at:'2026-01-01T10:00:00.000Z'}));
 const b3=projectLocalCooking(d3).inventory;
 commit(d3,planInventoryAction({doc:d3,before:b3,after:[{...b3[0],counts:{pantry:7,garage:3},transfers:[{id:'t3',itemId:'i3',fromArea:'pantry',toArea:'garage',quantity:3,at:'2026-01-01T10:20:00.000Z',status:'applied'}]}],actionId:'m3',author:'a',at:'2026-01-01T10:20:00.000Z'}));
 const rec3=planInventoryAction({doc:d3,before:projectLocalCooking(d3).inventory,after:[{...projectLocalCooking(d3).inventory[0],counts:{pantry:2,garage:3}}],actionId:'r3',author:'a',at:'2026-01-01T10:15:00.000Z'});
 assert.throws(()=>checkPreconditions(d3,{...rec3[0],data:{...rec3[0].data,at:'2026-01-01T10:15:00.000Z'}},{importing:true}),/MALFORMED_COMMAND/);
 commit(d3,rec3);
 assert.deepEqual(projectLocalCooking(d3).inventory[0].counts,{pantry:2,garage:3});
 assert.equal(projectLocalCooking(d3).inventory[0].reconciliations,undefined);

 // Case 4: Year 9999 transfer rejected by validate(); valid future date overridden cleanly by subsequent recounts of 5/0.
 assert.throws(()=>validate({version:1,kind:'inventory-transfer',commandId:'f9999',effectId:'f9999',dependencyEffectIds:['c3:1'],data:{itemId:'i3',fromArea:'pantry',toArea:'garage',quantity:1,author:'a',at:'9999-12-31T23:59:59.000Z'}}),/MALFORMED_COMMAND/);
 const d4=new LoroDoc();d4.setPeerId('125');
 commit(d4,planInventoryAction({doc:d4,before:[],after:[{id:'i4',name:'Beans',counts:{pantry:5,garage:0}}],actionId:'c4',author:'a',at:'2026-01-01T10:00:00.000Z'}));
 const b4=projectLocalCooking(d4).inventory;
 commit(d4,planInventoryAction({doc:d4,before:b4,after:[{...b4[0],counts:{pantry:2,garage:3},transfers:[{id:'t4',itemId:'i4',fromArea:'pantry',toArea:'garage',quantity:3,at:'2099-01-01T00:00:00.000Z',status:'applied'}]}],actionId:'m4',author:'a',at:'2099-01-01T00:00:00.000Z'}));
 commit(d4,planInventoryAction({doc:d4,before:projectLocalCooking(d4).inventory,after:[{...projectLocalCooking(d4).inventory[0],counts:{pantry:5,garage:0}}],actionId:'r4',author:'a',at:'2026-01-02T10:00:00.000Z'}));
 assert.deepEqual(projectLocalCooking(d4).inventory[0].counts,{pantry:5,garage:0});
});

test('S2, S3, S4, S6, S7: merges preserve counts, transfer deps stay bounded past 64, 260+ transfers seed cleanly, ties survive re-seeding, and uncounted destinations stay estimated', async () => {
 const {planInventoryAction}=await import('../app/inventory-actions.mjs');
 const {projectLocalCooking}=await import('./app-projection.mjs');
 const commit=(doc,commands,options={})=>{for(const command of commands){checkPreconditions(doc,command,options);apply(doc,command);}};

 // S2: A has pantry 10 -> moves 2 to garage (8/2); B has pantry 3 counted later; merge B into A confirming 8/2 -> stays 8/2!
 const mergeDoc=new LoroDoc();mergeDoc.setPeerId('131');
 commit(mergeDoc,planInventoryAction({doc:mergeDoc,before:[],after:[{id:'a',name:'Pasta',counts:{pantry:10,garage:0}}],actionId:'a0',author:'a',at:'2026-01-01T10:00:00.000Z'}));
 const ma1=projectLocalCooking(mergeDoc).inventory;
 commit(mergeDoc,planInventoryAction({doc:mergeDoc,before:ma1,after:[{...ma1[0],counts:{pantry:8,garage:2},transfers:[{id:'tx-a',itemId:'a',fromArea:'pantry',toArea:'garage',quantity:2,at:'2026-01-01T10:10:00.000Z',status:'applied'}]}],actionId:'a1',author:'a',at:'2026-01-01T10:10:00.000Z'}));
 commit(mergeDoc,planInventoryAction({doc:mergeDoc,before:projectLocalCooking(mergeDoc).inventory,after:[...projectLocalCooking(mergeDoc).inventory,{id:'b',name:'Pasta',counts:{pantry:3}}],actionId:'b0',author:'b',at:'2026-01-01T12:00:00.000Z'}));
 const beforeMerge=projectLocalCooking(mergeDoc).inventory;
 commit(mergeDoc,planInventoryAction({doc:mergeDoc,before:beforeMerge,after:[{...beforeMerge[0],counts:{pantry:8,garage:2},mergedIds:['b']}],actionId:'merge-ba',author:'a',at:'2026-01-01T11:00:00.000Z'}));
 assert.deepEqual(projectLocalCooking(mergeDoc).inventory[0].counts,{pantry:8,garage:2});

 // S3 & N4: 50 sequential moves keep dependencyEffectIds <= 3, the 51st prompts a full recount,
 // and recounting both areas resets the counter cleanly.
 const longDoc=new LoroDoc();longDoc.setPeerId('132');
 commit(longDoc,planInventoryAction({doc:longDoc,before:[],after:[{id:'long',name:'Flour',counts:{pantry:10,garage:10}}],actionId:'l-init',author:'a',at:'2026-01-01T00:00:00.000Z'}));
 for(let step=1;step<=50;step++){
  const cur=projectLocalCooking(longDoc).inventory;
  const fromArea=step%2===1?'pantry':'garage',toArea=step%2===1?'garage':'pantry';
  const nextCounts={...cur[0].counts,[fromArea]:cur[0].counts[fromArea]-1,[toArea]:cur[0].counts[toArea]+1};
  const txAt=new Date(Date.UTC(2026,0,1,0,0,step)).toISOString();
  const cmds=planInventoryAction({doc:longDoc,before:cur,after:[{...cur[0],counts:nextCounts,transfers:[...(cur[0].transfers??[]),{id:`tx-${step}`,itemId:'long',fromArea,toArea,quantity:1,at:txAt,status:'applied'}]}],actionId:`l-${step}`,author:'a',at:txAt});
  assert.equal(cmds.length,1);
  assert.ok(cmds[0].dependencyEffectIds.length<=3,`step ${step} had ${cmds[0].dependencyEffectIds.length} deps`);
  commit(longDoc,cmds);
 }
 assert.equal(projectLocalCooking(longDoc).inventory[0].transfersSinceRecount,50);
 // 51st move before recounting both areas is rejected with a clear prompt.
 {
  const cur=projectLocalCooking(longDoc).inventory;
  const txAt=new Date(Date.UTC(2026,0,1,0,0,51)).toISOString();
  assert.throws(()=>planInventoryAction({doc:longDoc,before:cur,after:[{...cur[0],counts:{pantry:9,garage:11},transfers:[...cur[0].transfers,{id:'tx-51',itemId:'long',fromArea:'pantry',toArea:'garage',quantity:1,at:txAt,status:'applied'}]}],actionId:'l-51',author:'a',at:txAt}),/Record fresh Pantry and Garage counts/);
 }
 // R2: confirming the EXACT same displayed counts (10/10) via explicit recount intent clears the 50-move limit!
 const sameRecountP=planInventoryAction({doc:longDoc,before:projectLocalCooking(longDoc).inventory,after:[{...projectLocalCooking(longDoc).inventory[0],recountedAt:{pantry:'2026-01-01T00:02:00.000Z#p'}}],actionId:'l-rec-p',author:'a',at:'2026-01-01T00:02:00.000Z'});
 assert.equal(sameRecountP.length,1);
 assert.equal(sameRecountP[0].kind,'inventory-count');
 assert.equal(sameRecountP[0].data.quantity,10);
 commit(longDoc,sameRecountP);
 assert.equal(projectLocalCooking(longDoc).inventory[0].transfersSinceRecount,50);
 const sameRecountG=planInventoryAction({doc:longDoc,before:projectLocalCooking(longDoc).inventory,after:[{...projectLocalCooking(longDoc).inventory[0],recountedAt:{garage:'2026-01-01T00:02:01.000Z#g'}}],actionId:'l-rec-g',author:'a',at:'2026-01-01T00:02:01.000Z'});
 assert.equal(sameRecountG.length,1);
 assert.equal(sameRecountG[0].kind,'inventory-count');
 assert.equal(sameRecountG[0].data.quantity,10);
 commit(longDoc,sameRecountG);
 assert.equal(projectLocalCooking(longDoc).inventory[0].transfersSinceRecount,undefined);
 // Move 51 now succeeds cleanly!
 {
  const cur=projectLocalCooking(longDoc).inventory;
  const txAt='2026-01-01T00:03:00.000Z';
  const cmds=planInventoryAction({doc:longDoc,before:cur,after:[{...cur[0],counts:{pantry:9,garage:11},transfers:[...cur[0].transfers,{id:'tx-51',itemId:'long',fromArea:'pantry',toArea:'garage',quantity:1,at:txAt,status:'applied'}]}],actionId:'l-51-ok',author:'a',at:txAt});
  assert.equal(cmds.length,1);
  commit(longDoc,cmds);
  assert.equal(projectLocalCooking(longDoc).inventory[0].transfersSinceRecount,1);
 }
 // S4 seed collapse: even a 260-transfer chain without a recount collapses cleanly in v4 seed without TOO_LARGE.
 const seedLongDoc=new LoroDoc();seedLongDoc.setPeerId('140');
 commit(seedLongDoc,planInventoryAction({doc:seedLongDoc,before:[],after:[{id:'sl',name:'Flour',counts:{pantry:10,garage:10}}],actionId:'sl-init',author:'a',at:'2026-01-01T00:00:00.000Z'}));
 let prevDep='sl-init:3';
 for(let step=1;step<=260;step++){
  const fromArea=step%2===1?'pantry':'garage',toArea=step%2===1?'garage':'pantry';
  const txAt=new Date(Date.UTC(2026,0,1,0,0,step)).toISOString();
  const tx={version:1,kind:'inventory-transfer',commandId:`sl-tx-${step}`,effectId:`sl-tx-${step}`,dependencyEffectIds:step===1?['sl-init:1','sl-init:2','sl-init:3']:['sl-init:1',prevDep],data:{itemId:'sl',fromArea,toArea,quantity:1,author:'a',at:txAt}};
  commit(seedLongDoc,[tx]);
  prevDep=tx.effectId;
 }
 assert.deepEqual(projectLocalCooking(seedLongDoc).inventory[0].counts,{pantry:10,garage:10});
 const longSeed=projectCurrentSeed({LoroDoc,source:seedLongDoc.export({mode:'snapshot'}),seedId:'s-long',peerId:'133',includeLocalMapping:true,schemaVersion:4});
 verifyCurrentSeed({LoroDoc,snapshot:longSeed.snapshot,seed:longSeed,schemaVersion:4,requireComplete:true});
 assert.ok(longSeed.identities.length<=3);
 assert.ok(longSeed.localMapping.some(m=>Array.isArray(m.sourceEffectIds)&&m.sourceEffectIds.includes('sl-tx-260')));
 const longSeeded=new LoroDoc();longSeeded.import(longSeed.snapshot);
 assert.equal(Object.keys(longSeeded.toJSON()['inventory-transfers']??{}).length,0);
 assert.deepEqual(projectLocalCooking(longSeeded).inventory[0].counts,{pantry:10,garage:10});

 // S3 compromise recovery barrier: after a suspect transfer and honest full recounts of both areas, a later transfer does NOT depend on the suspect transfer.
 const barrierDoc=new LoroDoc();barrierDoc.setPeerId('134');
 commit(barrierDoc,planInventoryAction({doc:barrierDoc,before:[],after:[{id:'bar',name:'Sugar',counts:{pantry:10,garage:0}}],actionId:'bar-0',author:'honest',at:'2026-01-01T08:00:00.000Z'}));
 const bBefore=projectLocalCooking(barrierDoc).inventory;
 commit(barrierDoc,planInventoryAction({doc:barrierDoc,before:bBefore,after:[{...bBefore[0],counts:{pantry:7,garage:3},transfers:[{id:'suspect-tx',itemId:'bar',fromArea:'pantry',toArea:'garage',quantity:3,at:'2026-01-01T09:00:00.000Z',status:'applied'}]}],actionId:'bar-sus',author:'suspect',at:'2026-01-01T09:00:00.000Z'}));
 const recountCmds=planInventoryAction({doc:barrierDoc,before:projectLocalCooking(barrierDoc).inventory,after:[{...projectLocalCooking(barrierDoc).inventory[0],counts:{pantry:6,garage:4}}],actionId:'bar-rec',author:'honest',at:'2026-01-01T10:00:00.000Z'});
 assert.ok(recountCmds.every(c=>!c.dependencyEffectIds.includes('suspect-tx')));
 commit(barrierDoc,recountCmds);
 const afterRec=projectLocalCooking(barrierDoc).inventory;
 const [postRecTx]=planInventoryAction({doc:barrierDoc,before:afterRec,after:[{...afterRec[0],counts:{pantry:5,garage:5},transfers:[...afterRec[0].transfers,{id:'honest-tx',itemId:'bar',fromArea:'pantry',toArea:'garage',quantity:1,at:'2026-01-01T11:00:00.000Z',status:'applied'}]}],actionId:'bar-after',author:'honest',at:'2026-01-01T11:00:00.000Z'});
 assert.equal(postRecTx.dependencyEffectIds.includes('suspect-tx'),false);
 commit(barrierDoc,[postRecTx]);
 assert.deepEqual(projectLocalCooking(barrierDoc).inventory[0].counts,{pantry:5,garage:5});

 // S6: zero-padded v4 inventory seed IDs preserve tie-break order across generations when >10 identities exist.
 const tieDocA=new LoroDoc();tieDocA.setPeerId('135');
 for(let n=1;n<=12;n++){
  commit(tieDocA,planInventoryAction({doc:tieDocA,before:projectLocalCooking(tieDocA).inventory??[],after:[...(projectLocalCooking(tieDocA).inventory??[]),{id:`pad-${String(n).padStart(2,'0')}`,name:`Item ${n}`,counts:{pantry:10,garage:0}}],actionId:`pad-${n}`,author:'a',at:'2026-01-01T01:00:00.000Z'}));
 }
 const tieDocB=tieDocA.fork();tieDocB.setPeerId('136');
 const tieBefore=projectLocalCooking(tieDocA).inventory;
 // Concurrent tied transfers on pad-12 at identical timestamp: A moves 7 (id 'tx-02'), B moves 6 (id 'tx-10') -> tx-02 applies, tx-10 open!
 commit(tieDocA,planInventoryAction({doc:tieDocA,before:tieBefore,after:tieBefore.map(x=>x.id==='pad-12'?{...x,counts:{pantry:3,garage:7},transfers:[{id:'tx-02',itemId:'pad-12',fromArea:'pantry',toArea:'garage',quantity:7,at:'2026-01-01T05:00:00.000Z',status:'applied'}]}:x),actionId:'tie-a',author:'a',at:'2026-01-01T05:00:00.000Z'}));
 commit(tieDocB,planInventoryAction({doc:tieDocB,before:tieBefore,after:tieBefore.map(x=>x.id==='pad-12'?{...x,counts:{pantry:4,garage:6},transfers:[{id:'tx-10',itemId:'pad-12',fromArea:'pantry',toArea:'garage',quantity:6,at:'2026-01-01T05:00:00.000Z',status:'applied'}]}:x),actionId:'tie-b',author:'b',at:'2026-01-01T05:00:00.000Z'}));
 tieDocA.import(tieDocB.export({mode:'snapshot'}));
 const expectedPad12=projectLocalCooking(tieDocA).inventory.find(x=>x.id==='pad-12');
 assert.deepEqual(expectedPad12.counts,{pantry:3,garage:7});
 const tieS1=projectCurrentSeed({LoroDoc,source:tieDocA.export({mode:'snapshot'}),seedId:'tie1',peerId:'137',schemaVersion:4});
 verifyCurrentSeed({LoroDoc,snapshot:tieS1.snapshot,seed:tieS1,schemaVersion:4,requireComplete:true});
 assert.ok(tieS1.identities.every(x=>/^seed:tie1:\d{4}$/.test(x.effectId)));
 const tieS2=projectCurrentSeed({LoroDoc,source:tieS1.snapshot,seedId:'tie2',peerId:'138',schemaVersion:4});
 verifyCurrentSeed({LoroDoc,snapshot:tieS2.snapshot,seed:tieS2,schemaVersion:4,requireComplete:true});
 const tieG2=new LoroDoc();tieG2.import(tieS2.snapshot);
 assert.deepEqual(projectLocalCooking(tieG2).inventory.find(x=>x.id==='pad-12').counts,{pantry:3,garage:7});

 // S7: moving into an uncounted destination marks estimatedAreas; confirming the exact same count clears estimatedAreas.
 const estDoc=new LoroDoc();estDoc.setPeerId('139');
 commit(estDoc,planInventoryAction({doc:estDoc,before:[],after:[{id:'est',name:'Oats',counts:{pantry:10}}],actionId:'e0',author:'a',at:'2026-01-01T08:00:00.000Z'}));
 const eBefore=projectLocalCooking(estDoc).inventory;
 commit(estDoc,planInventoryAction({doc:estDoc,before:eBefore,after:[{...eBefore[0],counts:{pantry:7,garage:3},transfers:[{id:'e-tx',itemId:'est',fromArea:'pantry',toArea:'garage',quantity:3,at:'2026-01-01T09:00:00.000Z',status:'applied'}]}],actionId:'e1',author:'a',at:'2026-01-01T09:00:00.000Z'}));
 const afterEst=projectLocalCooking(estDoc).inventory;
 assert.deepEqual(afterEst[0].counts,{pantry:7,garage:3});
 assert.deepEqual(afterEst[0].estimatedAreas,['garage']);
 const confirmCmds=planInventoryAction({doc:estDoc,before:afterEst,after:[{...afterEst[0],estimatedAreas:undefined}],actionId:'e2',author:'a',at:'2026-01-01T10:00:00.000Z'});
 assert.equal(confirmCmds.length,1);
 assert.equal(confirmCmds[0].kind,'inventory-count');
 assert.equal(confirmCmds[0].data.quantity,3);
 commit(estDoc,confirmCmds);
 assert.equal(projectLocalCooking(estDoc).inventory[0].estimatedAreas,undefined);

 // N1: old-format (4ee8129) merge batch where two counts share the exact same timestamp imports cleanly,
 // and subsequent recounts, transfers, and v4 seeding succeed.
 const legacyDoc=new LoroDoc();legacyDoc.setPeerId('141');
 const legacyMergeAt='2026-01-01T10:05:00.000Z';
 const legacyCmds=[
  {version:1,kind:'inventory-item-create',commandId:'leg-a',effectId:'leg-a',dependencyEffectIds:[],data:{itemId:'rice-a',name:'Rice',author:'a',at:'2026-01-01T10:00:00.000Z'}},
  {version:1,kind:'inventory-count',commandId:'leg-a-p',effectId:'leg-a-p',dependencyEffectIds:['leg-a'],data:{itemId:'rice-a',area:'pantry',quantity:5,author:'a',at:'2026-01-01T10:00:00.000Z'}},
  {version:1,kind:'inventory-item-create',commandId:'leg-b',effectId:'leg-b',dependencyEffectIds:[],data:{itemId:'rice-b',name:'Rice',author:'b',at:'2026-01-01T10:01:00.000Z'}},
  {version:1,kind:'inventory-count',commandId:'leg-b-g',effectId:'leg-b-g',dependencyEffectIds:['leg-b'],data:{itemId:'rice-b',area:'garage',quantity:2,author:'b',at:'2026-01-01T10:01:00.000Z'}},
  {version:1,kind:'inventory-count',commandId:'leg-m-p',effectId:'leg-m-p',dependencyEffectIds:['leg-a','leg-a-p'],data:{itemId:'rice-a',area:'pantry',quantity:6,author:'a',at:legacyMergeAt}},
  {version:1,kind:'inventory-count',commandId:'leg-m-g',effectId:'leg-m-g',dependencyEffectIds:['leg-a'],data:{itemId:'rice-a',area:'garage',quantity:2,author:'a',at:legacyMergeAt}},
  {version:1,kind:'inventory-item-merge',commandId:'leg-m',effectId:'leg-m',dependencyEffectIds:['leg-b','leg-a'],data:{fromItemId:'rice-b',intoItemId:'rice-a',author:'a',at:legacyMergeAt}}
 ];
 for(const c of legacyCmds){checkPreconditions(legacyDoc,c,{importing:true});apply(legacyDoc,c);}
 assert.deepEqual(projectLocalCooking(legacyDoc).inventory[0].counts,{pantry:6,garage:2});
 const legacyRecount=planInventoryAction({doc:legacyDoc,before:projectLocalCooking(legacyDoc).inventory,after:[{...projectLocalCooking(legacyDoc).inventory[0],counts:{pantry:6,garage:4}}],actionId:'leg-r',author:'a',at:'2026-01-01T10:06:00.000Z'});
 commit(legacyDoc,legacyRecount);
 const legBeforeTx=projectLocalCooking(legacyDoc).inventory;
 commit(legacyDoc,planInventoryAction({doc:legacyDoc,before:legBeforeTx,after:[{...legBeforeTx[0],counts:{pantry:7,garage:3},transfers:[{id:'leg-tx',itemId:'rice-a',fromArea:'garage',toArea:'pantry',quantity:1,at:'2026-01-01T10:07:00.000Z',status:'applied'}]}],actionId:'leg-t',author:'a',at:'2026-01-01T10:07:00.000Z'}));
 assert.deepEqual(projectLocalCooking(legacyDoc).inventory[0].counts,{pantry:7,garage:3});
 const legSeed=projectCurrentSeed({LoroDoc,source:legacyDoc.export({mode:'snapshot'}),seedId:'s-leg',peerId:'142',includeLocalMapping:true,schemaVersion:4});
 verifyCurrentSeed({LoroDoc,snapshot:legSeed.snapshot,seed:legSeed,schemaVersion:4,requireComplete:true});

 // N2: concurrent counts from peer 9 (10 @ 00:10) and peer 2 (4 @ 00:20) show 4 before any move,
 // and moving 1 from garage (3) -> pantry yields 5/2 with zero stock jump!
 const p9=new LoroDoc();p9.setPeerId('9');
 commit(p9,planInventoryAction({doc:p9,before:[],after:[{id:'n2',name:'Sugar',counts:{garage:3}}],actionId:'n2-init',author:'a',at:'2026-01-01T00:01:00.000Z'}));
 const p2=p9.fork();p2.setPeerId('2');
 commit(p9,planInventoryAction({doc:p9,before:projectLocalCooking(p9).inventory,after:[{...projectLocalCooking(p9).inventory[0],counts:{pantry:10,garage:3}}],actionId:'n2-p9',author:'a',at:'2026-01-01T00:10:00.000Z'}));
 commit(p2,planInventoryAction({doc:p2,before:projectLocalCooking(p2).inventory,after:[{...projectLocalCooking(p2).inventory[0],counts:{pantry:4,garage:3}}],actionId:'n2-p2',author:'b',at:'2026-01-01T00:20:00.000Z'}));
 p9.import(p2.export({mode:'snapshot'}));
 p2.import(p9.export({mode:'snapshot'}));
 assert.deepEqual(projectLocalCooking(p9).inventory[0].counts,{pantry:4,garage:3});
 assert.deepEqual(projectLocalCooking(p2).inventory[0].counts,{pantry:4,garage:3});
 const n2Before=projectLocalCooking(p9).inventory;
 commit(p9,planInventoryAction({doc:p9,before:n2Before,after:[{...n2Before[0],counts:{pantry:5,garage:2},transfers:[{id:'n2-tx',itemId:'n2',fromArea:'garage',toArea:'pantry',quantity:1,at:'2026-01-01T00:30:00.000Z',status:'applied'}]}],actionId:'n2-move',author:'a',at:'2026-01-01T00:30:00.000Z'}));
 assert.deepEqual(projectLocalCooking(p9).inventory[0].counts,{pantry:5,garage:2});
 assert.equal(projectLocalCooking(p9).inventory[0].reconciliations,undefined);

 // R1: old (4ee8129) merge-only batch where target A had pantry 5 @ 10:00 and absorbed B had pantry 3 @ 10:01
 // merged at 10:05 with NO new count keeps 5 (without transfers, with subsequent transfers, and across v4 seed).
 const oldMerge=new LoroDoc();oldMerge.setPeerId('143');
 for(const c of [
  {version:1,kind:'inventory-item-create',commandId:'om-a',effectId:'om-a',dependencyEffectIds:[],data:{itemId:'r-a',name:'Rice',author:'a',at:'2026-01-01T10:00:00.000Z'}},
  {version:1,kind:'inventory-count',commandId:'om-ap',effectId:'om-ap',dependencyEffectIds:['om-a'],data:{itemId:'r-a',area:'pantry',quantity:5,author:'a',at:'2026-01-01T10:00:00.000Z'}},
  {version:1,kind:'inventory-item-create',commandId:'om-b',effectId:'om-b',dependencyEffectIds:[],data:{itemId:'r-b',name:'Rice',author:'b',at:'2026-01-01T10:01:00.000Z'}},
  {version:1,kind:'inventory-count',commandId:'om-bp',effectId:'om-bp',dependencyEffectIds:['om-b'],data:{itemId:'r-b',area:'pantry',quantity:3,author:'b',at:'2026-01-01T10:01:00.000Z'}},
  {version:1,kind:'inventory-item-merge',commandId:'om-m',effectId:'om-m',dependencyEffectIds:['om-b','om-a'],data:{fromItemId:'r-b',intoItemId:'r-a',author:'a',at:'2026-01-01T10:05:00.000Z'}}
 ]){checkPreconditions(oldMerge,c,{importing:true});apply(oldMerge,c);}
 assert.deepEqual(projectLocalCooking(oldMerge).inventory[0].counts,{pantry:5});
 const oldMergeSeed=projectCurrentSeed({LoroDoc,source:oldMerge.export({mode:'snapshot'}),seedId:'s-om',peerId:'144',schemaVersion:4});
 verifyCurrentSeed({LoroDoc,snapshot:oldMergeSeed.snapshot,seed:oldMergeSeed,schemaVersion:4,requireComplete:true});
 const oldMergeSeeded=new LoroDoc();oldMergeSeeded.import(oldMergeSeed.snapshot);
 assert.deepEqual(projectLocalCooking(oldMergeSeeded).inventory[0].counts,{pantry:5});
 // Moving 1 from pantry -> garage after old merge-only batch conserves 5 -> 4/1!
 const omBefore=projectLocalCooking(oldMerge).inventory;
 commit(oldMerge,planInventoryAction({doc:oldMerge,before:omBefore,after:[{...omBefore[0],counts:{pantry:4,garage:1},transfers:[{id:'om-tx',itemId:'r-a',fromArea:'pantry',toArea:'garage',quantity:1,at:'2026-01-01T10:10:00.000Z',status:'applied'}]}],actionId:'om-move',author:'a',at:'2026-01-01T10:10:00.000Z'}));
 assert.deepEqual(projectLocalCooking(oldMerge).inventory[0].counts,{pantry:4,garage:1});

 // R3: an item saved while the local clock was 400 days fast remains editable after the clock is corrected (no lockout).
 const fastDoc=new LoroDoc();fastDoc.setPeerId('145');
 const futureAt=new Date(Date.now()+400*24*60*60*1000).toISOString();
 const nowAt=new Date().toISOString();
 commit(fastDoc,planInventoryAction({doc:fastDoc,before:[],after:[{id:'fast',name:'Salt',counts:{pantry:5}}],actionId:'f-init',author:'a',at:futureAt}));
 const afterCorrected=planInventoryAction({doc:fastDoc,before:projectLocalCooking(fastDoc).inventory,after:[{...projectLocalCooking(fastDoc).inventory[0],counts:{pantry:7}}],actionId:'f-fix',author:'a',at:nowAt});
 commit(fastDoc,afterCorrected);
 assert.deepEqual(projectLocalCooking(fastDoc).inventory[0].counts,{pantry:7});

 // B1: v4 seed preserves a post-merge offline count on an absorbed alias when an open reconciliation exists.
 const b1Base=new LoroDoc();b1Base.setPeerId('146');
 commit(b1Base,planInventoryAction({doc:b1Base,before:[],after:[{id:'b1-a',name:'Rice',counts:{pantry:5,garage:1}}],actionId:'b1-a0',author:'a',at:'2026-01-01T10:00:00.000Z'}));
 commit(b1Base,planInventoryAction({doc:b1Base,before:projectLocalCooking(b1Base).inventory,after:[...projectLocalCooking(b1Base).inventory,{id:'b1-b',name:'Rice',counts:{pantry:3}}],actionId:'b1-b0',author:'b',at:'2026-01-01T10:01:00.000Z'}));
 // Peer 3 forks BEFORE the merge and later counts B pantry = 9 at 10:10.
 const b1Peer3=b1Base.fork();b1Peer3.setPeerId('149');
 // Merge B -> A at 10:05 (keeping 5/1).
 const b1BeforeMerge=projectLocalCooking(b1Base).inventory;
 commit(b1Base,planInventoryAction({doc:b1Base,before:b1BeforeMerge,after:[{...b1BeforeMerge[0],counts:{pantry:5,garage:1},mergedIds:['b1-b']}],actionId:'b1-m',author:'a',at:'2026-01-01T10:05:00.000Z'}));
 // Two offline peers each move 1 from garage -> pantry (one applies, one stays open insufficient-stock).
 const b1Peer1=b1Base.fork();b1Peer1.setPeerId('147');
 const b1Peer2=b1Base.fork();b1Peer2.setPeerId('148');
 const b1m1=projectLocalCooking(b1Peer1).inventory;
 commit(b1Peer1,planInventoryAction({doc:b1Peer1,before:b1m1,after:[{...b1m1[0],counts:{pantry:6,garage:0},transfers:[{id:'b1-tx1',itemId:'b1-a',fromArea:'garage',toArea:'pantry',quantity:1,at:'2026-01-01T10:06:00.000Z',status:'applied'}]}],actionId:'b1-t1',author:'a',at:'2026-01-01T10:06:00.000Z'}));
 const b1m2=projectLocalCooking(b1Peer2).inventory;
 commit(b1Peer2,planInventoryAction({doc:b1Peer2,before:b1m2,after:[{...b1m2[0],counts:{pantry:6,garage:0},transfers:[{id:'b1-tx2',itemId:'b1-a',fromArea:'garage',toArea:'pantry',quantity:1,at:'2026-01-01T10:07:00.000Z',status:'applied'}]}],actionId:'b1-t2',author:'b',at:'2026-01-01T10:07:00.000Z'}));
 // Peer 3 counts B pantry = 9 at 10:10 (after merge and transfers).
 const b1m3=projectLocalCooking(b1Peer3).inventory;
 commit(b1Peer3,planInventoryAction({doc:b1Peer3,before:b1m3,after:b1m3.map(x=>x.id==='b1-b'?{...x,counts:{pantry:9}}:x),actionId:'b1-c3',author:'c',at:'2026-01-01T10:10:00.000Z'}));
 b1Base.import(b1Peer1.export({mode:'snapshot'}));
 b1Base.import(b1Peer2.export({mode:'snapshot'}));
 b1Base.import(b1Peer3.export({mode:'snapshot'}));
 const b1Live=projectLocalCooking(b1Base).inventory[0];
 assert.deepEqual(b1Live.counts,{pantry:9,garage:0});
 assert.equal(b1Live.reconciliations?.length,1);
 const b1Seed=projectCurrentSeed({LoroDoc,source:b1Base.export({mode:'snapshot'}),seedId:'s-b1',peerId:'150',includeLocalMapping:true,schemaVersion:4});
 verifyCurrentSeed({LoroDoc,snapshot:b1Seed.snapshot,seed:b1Seed,schemaVersion:4,requireComplete:true});
 const b1SeededDoc=new LoroDoc();b1SeededDoc.import(b1Seed.snapshot);
 const b1Seeded=projectLocalCooking(b1SeededDoc).inventory[0];
 assert.deepEqual(b1Seeded.counts,b1Live.counts);
 assert.equal(b1Seeded.reconciliations?.length,1);
});
