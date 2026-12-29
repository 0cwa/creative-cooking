import {openHouseholdTools} from './settings-navigation.mjs';
import {test,expect} from './browser-fixture.mjs';

test('fresh preview keeps cooking and private data separate and reports failed saves',async({page,baseURL})=>{
 const origin=new URL(baseURL).origin;
 const external=[];page.on('request',request=>{if(new URL(request.url()).origin!==origin)external.push(request.url())});
 await page.goto('./');await page.getByRole('button',{name:'Start cooking'}).click();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');const policyRecords=async()=>page.evaluate(async()=>{const name=localStorage.getItem('creative-cooking-local-workspace-v1');const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(`${name}-records`);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});const tx=db.transaction('records','readonly'),store=tx.objectStore('records'),keys=await new Promise((resolve,reject)=>{const r=store.getAllKeys();r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});const policyKeys=keys.filter(k=>String(k).startsWith('[\"disclosure-policy\",'));const records=await Promise.all(policyKeys.map(key=>new Promise((resolve,reject)=>{const r=store.get(key);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)})));db.close();return records});await expect.poll(async()=>(await policyRecords()).length).toBe(1);const accepted=(await policyRecords())[0];expect(accepted.policy.version).toBe(2);expect(accepted.approvals).toHaveLength(1);expect(accepted.approvals[0].signature).toMatch(/^[0-9a-f]{128}$/);
 await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
 await page.getByLabel('Ingredient and details').fill('Golden beet');await page.getByLabel('Add ingredient').click();
 await expect(page.getByText('Golden beet',{exact:true})).toBeVisible();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
 await page.getByText('Recipes',{exact:true}).last().click();await page.getByLabel('Add recipe').click();
 await page.getByLabel('New recipe title').fill('Beet soup');await page.getByLabel('New recipe ingredients').fill('Golden beet');await page.getByLabel('New recipe steps').fill('Simmer gently');await page.getByLabel('Save new recipe').click();
 await expect(page.getByText('Beet soup',{exact:true})).toBeVisible();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
 await page.getByText('Chef',{exact:true}).last().click();await expect(page.getByText('Messages stay private',{exact:false})).toBeVisible();await page.waitForTimeout(600);await page.getByLabel('Private cooking note').fill('Private dinner idea');await expect(page.getByLabel('Private cooking note')).toHaveValue('Private dinner idea');await page.getByLabel('Save note').click();await expect(page.getByText('Saved on this device',{exact:true})).toBeVisible();
 await page.goto('./');await expect(page.getByText('Golden beet',{exact:true})).toBeVisible();await page.getByText('Recipes',{exact:true}).last().click();await expect(page.getByText('Beet soup',{exact:true})).toBeVisible();await page.getByText('Chef',{exact:true}).last().click();await expect(page.getByText('Private dinner idea',{exact:true})).toBeVisible();
 await page.goto('./');await page.evaluate(()=>navigator.serviceWorker.ready);await page.context().setOffline(true);await page.reload();await expect(page.getByText('Golden beet',{exact:true})).toBeVisible();await page.context().setOffline(false);
 await page.goto('./');await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');await page.getByLabel('Open settings').first().click();await openHouseholdTools(page);await page.getByLabel('City').fill('Stockholm');await expect(page.getByText('Household processing policy',{exact:true})).toBeVisible();await page.getByRole('button',{name:'Review policy change'}).click();await page.getByRole('button',{name:'Accept policy change'}).click();await expect.poll(async()=>(await policyRecords()).length).toBe(2);await expect(page.getByText('Recovery is not configured',{exact:true})).toBeVisible();await page.getByLabel('Dismiss recovery reminder').click();await expect(page.getByText('Recovery is not configured',{exact:true})).toHaveCount(0);await page.goto('./');await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');await page.getByLabel('Open settings').first().click();await openHouseholdTools(page);await expect(page.getByLabel('City')).toHaveValue('Stockholm');await expect(page.getByText('Recovery is not configured',{exact:true})).toHaveCount(0);await page.goto('./');await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
 await page.getByText('Pantry',{exact:true}).last().click();await page.evaluate(()=>{const old=IDBObjectStore.prototype.put;IDBObjectStore.prototype.put=function(value,key){if(typeof key==='string'&&key.startsWith('["document",')){IDBObjectStore.prototype.put=old;throw Error('injected IO')}return old.call(this,value,key)}});
 await page.getByLabel('Ingredient and details').fill('Unsaved carrot');await page.getByLabel('Add ingredient').click();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Local save failed');await expect(page.getByText('Unsaved carrot',{exact:true})).toBeVisible();
 await page.goto('./');await expect(page.getByText('Golden beet',{exact:true})).toBeVisible();await expect(page.getByText('Unsaved carrot',{exact:true})).toHaveCount(0);expect(external).toEqual([]);
});

test('starting Loro preserves archived workspace data on the device',async({page})=>{
 await page.addInitScript(()=>{
  if(!localStorage.getItem('creative-cooking-storage-choice-v1'))localStorage.setItem('creative-cooking-storage-choice-v1','legacy');
  if(!localStorage.getItem('creative-cooking-state-v1'))localStorage.setItem('creative-cooking-state-v1',JSON.stringify({pantry:[{name:'Archived parsnip'}]}));
 });
 await page.goto('./');
 const archived=await page.evaluate(()=>localStorage.getItem('creative-cooking-state-v1'));
 await page.getByRole('button',{name:'Start cooking'}).click();

 
 await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
 await expect(page.getByText('Archived parsnip',{exact:true})).toHaveCount(0);
 await page.reload();
 await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
 expect(await page.evaluate(()=>localStorage.getItem('creative-cooking-state-v1'))).toBe(archived);
});

test('review every shared Chef request, keep private chat and allergies out of provider bodies, and enforce historical policies',async({page})=>{
 const endpoint='https://openrouter.ai/api/v1/chat/completions',sent=[];
 const unsafeRecipe=JSON.stringify({title:'Butter pasta',portions:2,ingredients:[{name:'butter',amount:'2 tbsp'},{name:'carrot',amount:'1'}],steps:['Cook with butter.']});
 const safePantry=JSON.stringify({items:['garlic'],propose:true});
 await page.route(endpoint,async route=>{const request=route.request();if(request.method()==='OPTIONS')return route.fulfill({status:204,headers:{'access-control-allow-origin':'*','access-control-allow-methods':'POST, OPTIONS','access-control-allow-headers':'*'}});const body=request.postData();sent.push(body);const payload=sent.length===1?`data: ${JSON.stringify({choices:[{delta:{tool_calls:[{index:0,id:'call-1',type:'function',function:{name:'recipe_save',arguments:unsafeRecipe}},{index:1,id:'call-2',type:'function',function:{name:'pantry_add',arguments:safePantry}}]}}]})}\n\ndata: [DONE]\n\n`:`data: ${JSON.stringify({choices:[{delta:{content:'Try carrot soup.'}}]})}\n\ndata: [DONE]\n\n`;await route.fulfill({status:200,headers:{'content-type':'text/event-stream','access-control-allow-origin':'*'},body:payload})});
 await page.goto('./');await page.getByRole('button',{name:'Start cooking'}).click();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
 await page.getByLabel('Ingredient and details').fill('Old carrot');await page.getByLabel('Add ingredient').click();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
 await page.getByLabel('Open settings').first().click();
 await page.getByRole('textbox',{name:'Add allergies'}).fill('Allergic to dairy');await page.getByRole('button',{name:'Add allergies'}).click();await expect(page.getByText('Allergic to dairy ×',{exact:true})).toBeVisible();
 await openHouseholdTools(page);await page.getByLabel('Permitted external recipient endpoint').fill(endpoint);await page.getByRole('button',{name:'Review policy change'}).click();await page.getByRole('button',{name:'Accept policy change'}).click();await expect(page.getByRole('button',{name:'Accept policy change'})).toHaveCount(0);await expect(page.getByText(`On-device plus ${endpoint}`)).toBeVisible();await page.goto('./');await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
 await page.getByLabel('Ingredient and details').fill('Carrot');await page.getByLabel('Add ingredient').click();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');await page.getByText('Chef',{exact:true}).last().click();await page.getByLabel('Private cooking note').fill('Private family detail');await page.getByLabel('Save note').click();await expect(page.getByText('Saved on this device',{exact:true})).toBeVisible();await page.evaluate(()=>localStorage.setItem('creative-cooking-openrouter-key','fixture-key'));
 await page.getByRole('button',{name:'Cloud Chef (reviewed shared request)',exact:true}).click();await page.getByRole('button',{name:'Ask Chef using selected shared ingredients'}).click();
 await page.getByLabel('Share Old carrot').click();await page.getByRole('button',{name:'Prepare shared Chef request'}).click();
 await expect(page.getByRole('alert')).toContainText('Earlier restrictions stay in effect');expect(sent).toHaveLength(0);
 await page.getByLabel('Share Old carrot').click();await page.getByLabel('Share Carrot').click();await page.getByRole('button',{name:'Prepare shared Chef request'}).click();await expect(page.getByText('Exact request body:',{exact:true})).toBeVisible();expect(sent).toHaveLength(0);const firstShown=await page.getByText('Exact request body:',{exact:true}).evaluate(node=>node.nextElementSibling?.textContent);await page.getByRole('button',{name:'Approve and send this exact request'}).click();await expect.poll(()=>sent.length).toBe(1);expect(sent[0]).toBe(firstShown);await expect(page.getByText('Exact request body:',{exact:true})).toBeVisible();expect(sent).toHaveLength(1);const followShown=await page.getByText('Exact request body:',{exact:true}).evaluate(node=>node.nextElementSibling?.textContent);await page.getByRole('button',{name:'Approve and send this exact request'}).click();await expect.poll(()=>sent.length).toBe(2);expect(sent[1]).toBe(followShown);await expect(page.getByText('Try carrot soup.',{exact:true})).toBeVisible();
 await expect(page.getByText(/hidden locally by your allergy settings/)).toBeVisible();
 await expect(page.getByText('Butter pasta',{exact:true})).toHaveCount(0);
 await expect(page.getByText('Suggestion only — add this manually in Pantry or Recipes.',{exact:true})).toBeVisible();
 for(const body of sent){expect(body).toContain('Carrot');expect(body).not.toContain('Private family detail');expect(body).not.toContain('fixture-key');expect(body.toLowerCase()).not.toContain('dairy')}expect(sent[1]).toContain('tool_call_id');
});

test('external shared requests fail closed until the household policy permits the endpoint',async({page,baseURL})=>{
 const origin=new URL(baseURL).origin,external=[];
 page.on('request',request=>{if(new URL(request.url()).origin!==origin)external.push(request.url())});
 await page.goto('./');await page.getByRole('button',{name:'Start cooking'}).click();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
 await page.getByLabel('Ingredient and details').fill('Carrot');await page.getByLabel('Add ingredient').click();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
 await page.getByText('Chef',{exact:true}).last().click();
 await expect(page.getByRole('button',{name:'Ask Chef using selected shared ingredients'})).toHaveCount(0);
 await page.getByRole('button',{name:'Cloud Chef (reviewed shared request)',exact:true}).click();
 await page.getByRole('button',{name:'Ask Chef using selected shared ingredients'}).click();
 await page.getByLabel('Share Carrot').click();
 await page.getByRole('button',{name:'Prepare shared Chef request'}).click();
 await expect(page.getByRole('alert')).toContainText('not permitted in your household processing policy');
 await expect(page.getByText('Exact request body:',{exact:true})).toHaveCount(0);
 expect(external).toEqual([]);
});
