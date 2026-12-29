import {openHouseholdTools} from './settings-navigation.mjs';
import {test,expect} from './browser-fixture.mjs';
test('explicit household selection opens shared cooking and returns to original',async({page})=>{test.setTimeout(60000);page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(String(e)));let created;try{await page.goto('/');created=await page.evaluate(async()=> (await import('/src/loro/app/admission-bootstrap-browser.mjs')).run({ui:true}));await page.goto('/creative-cooking/');await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');await expect(page.getByText('Proof onion',{exact:true})).toHaveCount(0);await page.getByRole('button',{name:'Open settings'}).click();await openHouseholdTools(page);await page.getByRole('button',{name:'Show device identity'}).click();await expect(page.getByRole('button',{name:'Open this shared household'})).toBeVisible({timeout:5000}).catch(async error=>{console.error('Selection status:',await page.locator('[role=alert]').allTextContents());throw error});await page.getByRole('button',{name:'Open this shared household'}).click();await expect(page.getByText('Proof onion',{exact:true})).toBeVisible();await page.getByLabel('Ingredient and details').fill('Shared mint');await page.getByLabel('Add ingredient').click();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');await page.reload();await expect(page.getByText('Shared mint',{exact:true})).toBeVisible();await page.getByRole('button',{name:'Open settings'}).click();await openHouseholdTools(page);await expect(page.getByText('A household change requires a new disclosure policy before external sharing can be approved.')).toBeVisible();await page.getByRole('button',{name:'Show device identity'}).click();await page.getByRole('button',{name:'Return to original local household'}).click();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');await expect(page.getByText('Proof onion',{exact:true})).toHaveCount(0);await expect(page.getByText('Shared mint',{exact:true})).toHaveCount(0);await page.getByRole('button',{name:'Open settings'}).click();await openHouseholdTools(page);await page.getByRole('button',{name:'Show device identity'}).click();await page.getByRole('button',{name:'Open this shared household'}).click();await expect(page.getByText('Shared mint',{exact:true})).toBeVisible();expect(errors).toEqual([])}finally{if(created){await page.goto('/');await page.evaluate(async(name)=>{localStorage.clear();const names=(await indexedDB.databases()).map(x=>x.name).filter(x=>x&&(x.startsWith(name)||x.startsWith('joined-')&&x.endsWith('-sequences')));await Promise.all(names.map(n=>new Promise((resolve,reject)=>{const q=indexedDB.deleteDatabase(n);q.onsuccess=resolve;q.onerror=()=>reject(q.error);q.onblocked=()=>reject(Error('blocked'))})))},created.name)}}});
test('household switch freezes edits and releases them if selection fails',async({page})=>{
 test.setTimeout(90000);page.setDefaultTimeout(10000);let created;try{await page.goto('/');created=await page.evaluate(async()=> (await import('/src/loro/app/admission-bootstrap-browser.mjs')).run({ui:true}));await page.goto('/creative-cooking/');await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');await page.getByLabel('Ingredient and details').fill('Before switch');await page.getByLabel('Add ingredient').click();await page.getByRole('button',{name:'Open settings'}).click();await openHouseholdTools(page);await page.getByRole('button',{name:'Show device identity'}).click();await expect(page.getByRole('button',{name:'Open this shared household'})).toBeVisible();await page.evaluate(()=>{const old=navigator.locks.request.bind(navigator.locks);navigator.locks.request=(name,...args)=>String(name).startsWith('creative-cooking/bootstrap/v1/')&&args[0]?.mode==='exclusive'?new Promise((resolve,reject)=>{window.__rejectSelection=()=>reject(Error('injected selection failure'))}):old(name,...args)});await page.getByRole('button',{name:'Open this shared household'}).click();await expect.poll(()=>page.evaluate(()=>typeof window.__rejectSelection)).toBe('function');const city=page.getByLabel('City'),before=await city.inputValue();await city.fill('Denied city');await expect(city).toHaveValue(before);await page.getByRole('button',{name:'Back',exact:true}).click();await expect(page.getByLabel('Ingredient and details')).not.toBeEditable();await expect(page.getByLabel('Add ingredient')).toBeDisabled();await expect(page.getByText('Denied ingredient',{exact:true})).toHaveCount(0);await page.evaluate(()=>window.__rejectSelection());await page.getByRole('button',{name:'Open settings'}).click();await openHouseholdTools(page);await page.getByLabel('City').fill('Allowed city');await expect(page.getByLabel('City')).toHaveValue('Allowed city');await page.getByRole('button',{name:'Back',exact:true}).click();await expect(page.getByText('Before switch',{exact:true})).toBeVisible();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');await page.reload();await expect(page.getByText('Before switch',{exact:true})).toBeVisible();await expect(page.getByText('Denied ingredient',{exact:true})).toHaveCount(0)}finally{if(created){await page.goto('/');await page.evaluate(async(name)=>{localStorage.clear();const names=(await indexedDB.databases()).map(x=>x.name).filter(x=>x&&(x.startsWith(name)||x.startsWith('joined-')&&x.endsWith('-sequences')));await Promise.all(names.map(n=>new Promise((resolve,reject)=>{const q=indexedDB.deleteDatabase(n);q.onsuccess=resolve;q.onerror=()=>reject(q.error);q.onblocked=()=>reject(Error('blocked'))})))},created.name)}}
});
test('other open tabs retain their visible household and reject saves after a switch',async({page,context})=>{
 test.setTimeout(90000);page.setDefaultTimeout(10000);let created,other;try{await page.goto('/');created=await page.evaluate(async()=> (await import('/src/loro/app/admission-bootstrap-browser.mjs')).run({ui:true}));await page.goto('/creative-cooking/');other=await context.newPage();other.setDefaultTimeout(10000);await other.goto('/creative-cooking/');await expect(other.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');await page.getByRole('button',{name:'Open settings'}).click();await openHouseholdTools(page);await expect(page.getByLabel('Open household')).toContainText('Original local household');await page.getByRole('button',{name:'Show device identity'}).click();await page.getByRole('button',{name:'Open this shared household'}).click();await expect(page.getByText('Proof onion',{exact:true})).toBeVisible();await other.getByLabel('Ingredient and details').fill('Other tab original basil');await other.getByLabel('Add ingredient').click();await expect(other.getByTestId('pantry-local-persistence-status')).toHaveText('Local save failed');await expect(page.getByText('Other tab original basil',{exact:true})).toHaveCount(0);await other.getByRole('button',{name:'Open settings'}).click();await openHouseholdTools(other);await expect(other.getByLabel('Open household')).toContainText('Original local household');await page.getByRole('button',{name:'Open settings'}).click();await openHouseholdTools(page);await expect(page.getByLabel('Open household')).toContainText('Shared household');await page.getByRole('button',{name:'Show device identity'}).click();await page.getByRole('button',{name:'Return to original local household'}).click();await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');await expect(page.getByText('Other tab original basil',{exact:true})).toHaveCount(0)}finally{await other?.close();if(created){await page.goto('/');await page.evaluate(async(name)=>{localStorage.clear();const names=(await indexedDB.databases()).map(x=>x.name).filter(x=>x&&(x.startsWith(name)||x.startsWith('joined-')&&x.endsWith('-sequences')));await Promise.all(names.map(n=>new Promise((resolve,reject)=>{const q=indexedDB.deleteDatabase(n);q.onsuccess=resolve;q.onerror=()=>reject(q.error);q.onblocked=()=>reject(Error('blocked'))})))},created.name)}}
});

test('joined counter compatibility preserves active sequences and rejects enrollment downgrade', async ({page}) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const {run} = await import('/src/loro/app/admission-bootstrap-browser.mjs');
    const {openIndexedDBStorage} = await import('/src/loro/storage/indexeddb.ts');
    const {openJoinedSequences,finalizeJoinedSequences} = await import('/src/loro/app/joined-sequences.web.ts');
    const {openSequences} = await import('/src/loro/app/sequences.web.ts');
    const sodium = (await import('libsodium-wrappers')).default;
    const {name,receiverName,scope} = await run({ui:true});
    const legacyName = `joined-${crypto.randomUUID()}`;
    const request = q => new Promise((resolve,reject) => {
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
    const useEnrollment = async (mode,fn) => {
      const db = await request(indexedDB.open(`${receiverName}-joined`));
      try {
        const tx = db.transaction('enrollments',mode);
        const done = new Promise((resolve,reject) => {
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
        });
        const result = await fn(tx.objectStore('enrollments'));
        await done;
        return result;
      } finally { db.close(); }
    };
    const records = await openIndexedDBStorage(`${receiverName}-records`);
    try {
      const current = await useEnrollment('readonly',store => request(store.get(scope.id)));
      const bindingKey = [scope.id,'counter-binding'];
      const binding = await useEnrollment('readonly',store => request(store.get(bindingKey)));
      const provider = {
        hash: async bytes => sodium.crypto_generichash(32,bytes),
        verify: async (key,bytes,sig) => sodium.crypto_sign_verify_detached(sig,bytes,sodium.from_hex(key)),
      };
      const args = {name:receiverName,scope,storage:records.storage,provider,
        pin:current.pin,deviceId:current.deviceId,operationId:current.operationId};
      const useCounter = async (open,operation) => {
        const {sequences} = await open(args);
        try { return await sequences.reserve(scope.id,operation); }
        finally { sequences.close(); }
      };
      const legacy = {...current,version:1,sequenceName:legacyName};
      const old = await openSequences(legacyName,[scope.id],true);
      try { await old.reserve(scope.id,'historical action'); }
      finally { old.close(); }
      await useEnrollment('readwrite',store => { store.put(legacy,scope.id); });
      const downgrade = await useCounter(openJoinedSequences,'foreign action').then(() => null,error => error.message);

      // Simulate an enrollment that predates the separate binding record.
      await useEnrollment('readwrite',store => {
        store.delete(bindingKey);
        store.put(legacy,scope.id);
      });
      const preserved = await useCounter(openJoinedSequences,'historical action');
      const retried = await useCounter(finalizeJoinedSequences,'next legacy action');
      await useEnrollment('readwrite',store => { store.put({...legacy,stage:'pending'},scope.id); });
      const pending = await useCounter(openJoinedSequences,'early action').then(() => null,error => error.message);
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function(value,key) {
        if(this.name==='enrollments'&&Array.isArray(key)&&key[1]==='counter-binding') throw Error('binding write failed');
        return put.call(this,value,key);
      };
      const failedMigration = await useCounter(finalizeJoinedSequences,'early action').then(() => null,error => error.message)
        .finally(() => { IDBObjectStore.prototype.put = put; });
      const rolledBack = await useEnrollment('readonly',async store => {
        const [enrollment,marker] = await Promise.all([request(store.get(scope.id)),request(store.get(bindingKey))]);
        return enrollment.version===1&&enrollment.stage==='pending'&&marker===undefined;
      });
      const migrated = await useCounter(finalizeJoinedSequences,'first bound action');
      const migratedRetry = await useCounter(openJoinedSequences,'first bound action');
      const rebound = await useEnrollment('readonly',store => request(store.get(bindingKey)));
      return {bound:binding?.stage==='active'&&current.sequenceName===`joined-v2-${binding.binding}`,downgrade,preserved,retried,pending,failedMigration,rolledBack,
        migrated,migratedRetry,rebound:rebound?.stage==='active'&&rebound.binding===binding?.binding};
    } finally {
      records.close();
      localStorage.clear();
      const databases = (await indexedDB.databases()).filter(({name:db}) => db.startsWith(name)||db.startsWith('joined-'));
      await Promise.all(databases.map(({name:db}) => request(indexedDB.deleteDatabase(db))));
    }
  });
  expect(result).toEqual({bound:true,downgrade:'ENROLLMENT_CONFLICT',preserved:1,retried:2,
    pending:'INCOMPLETE_ENROLLMENT',failedMigration:'binding write failed',rolledBack:true,migrated:1,migratedRetry:1,rebound:true});
});

test('joined draft-rotated browser workspace reopens writable with retained bytes and joined counter', async ({page}) => {
  test.setTimeout(240000);
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const sodium = (await import('libsodium-wrappers')).default;
    const {openLocalWorkspace} = await import('/src/loro/app/bootstrap.web.ts');
    const {prepareInitialPolicy, acceptInitialPolicy} = await import('/src/loro/disclosure/setup.mjs');
    const {domain} = await import('/src/loro/authority/validator.mjs');
    await sodium.ready;
    const name = `draft-rot-${crypto.randomUUID()}`, receiverName = `${name}-receiver`;
    const at = '2026-03-01T00:00:00Z';
    const request = q => new Promise((resolve, reject) => {
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
    const pantryCmd = (id, itemName, author) => [{
      version: 1, kind: 'pantry-create', commandId: id, effectId: id, dependencyEffectIds: [],
      data: {itemId: id, name: itemName, preference: 3, author, at}
    }];
    const headerOf = bytes => JSON.parse(new TextDecoder().decode(bytes)).header;
    let organizer, receiver;
    try {
      organizer = await openLocalWorkspace(name, true);
      receiver = await openLocalWorkspace(receiverName, true);
      const initial = await prepareInitialPolicy({service: organizer.disclosure, enforcement: 'preference'});
      await acceptInitialPolicy({service: organizer.disclosure, provider: organizer.disclosureProvider, deviceId: organizer.deviceId, policy: initial, explicit: true});
      await organizer.householdContent.execute('seed-leek', pantryCmd('seed-leek', 'Seed leek', organizer.deviceId));
      await organizer.householdContent.createRecipe('seed-recipe', {
        id: 'joined-soup', title: 'Joined soup', portions: 2, ingredients: [], steps: [], stepIds: [], createdAt: at, updatedAt: at
      });

      const sponsor = organizer.householdPairing, joining = receiver.householdPairing;
      const scope = {kind: 'household', id: organizer.household.scope.scopeId};
      const delegation = await sponsor.prepareDelegation({explicit: true});
      const {item, eventHash} = await sponsor.prepareInvite({recipient: joining.identity, explicit: true});
      await sponsor.acceptDelegation({agreement: {...delegation.agreement, acceptances: [delegation.acceptance]}, explicit: true});
      const {grant, manifest, seed, policyBundle, documents} = await sponsor.prepareGrant({item, explicit: true});
      const ceremony = await sponsor.prepareCeremony({item, grant, manifest, seed, documents, explicit: true});
      const parent = await sponsor.exportParent();
      await joining.acceptParent({bundle: parent, confirmedRootPin: parent.rootPin, confirmedSelectedHead: parent.selectedHead, explicit: true});
      const verified = await joining.verifyOffer({offer: {scope, item, grant, ceremony, manifestVersion: 5}, confirmedHash: ceremony.oob.hash});
      const initiator = sponsor.session({...ceremony, role: 'initiator', confirmedHash: ceremony.oob.hash});
      const responder = joining.session({...verified, role: 'responder', confirmedHash: ceremony.oob.hash});
      const [oa, ob] = await Promise.all([initiator.initialize(), responder.initialize()]);
      const [ra, rb] = await Promise.all([initiator.respond(ob, 0), responder.respond(oa, 0)]);
      const [aa, ab] = await Promise.all([initiator.acknowledge(rb, 1), responder.acknowledge(ra, 1)]);
      await Promise.all([initiator.finish(ab, 2), responder.finish(aa, 2)]);
      const selection = {from: item.event.parentHead, to: eventHash, deviceId: organizer.deviceId, index: parent.state.selections.length};
      selection.signature = sodium.to_hex(await organizer.disclosureProvider.sign(sponsor.identity.signingKey, domain('select-head', {root: parent.rootPin, householdId: scope.id, ...selection})));
      const published = await sponsor.transfer.publish({
        item, grant, manifest, seed, policyBundle, documents,
        ceremonies: [{transcript: ceremony.transcript, guard: ceremony.guard, oob: ceremony.oob, context: ceremony.context, messages: (await initiator.evidence()).messages}],
        existingCeremonies: [], selection
      });
      const bytes = await sponsor.transfer.seal({operationId: published.operationId, recipientDevice: receiver.deviceId});
      await joining.transfer.install({scope, bytes, documentSet: verified.documentSet});
      await joining.selection.select(scope);
      organizer.close(); organizer = null;
      receiver.close(); receiver = null;

      organizer = await openLocalWorkspace(name);
      receiver = await openLocalWorkspace(receiverName);
      await receiver.householdContent.execute('pre-rotation-mint', pantryCmd('pre-rotation-mint', 'Pre-rotation mint', receiver.deviceId));
      const reports = receiver.householdCompromise.selected;
      const {confirmation} = await reports.open();
      const preparedReport = await reports.prepare(confirmation, organizer.deviceId);
      const keptOp = preparedReport.operations.find(op => op.effectId === 'pre-rotation-mint');
      if (!keptOp) throw Error('missing pre-rotation-mint operation');
      const {reportHash} = await reports.sign(preparedReport, {
        suspectDevice: organizer.deviceId, documentId: keptOp.documentId, objectId: keptOp.objectId
      });
      const {draftId} = await reports.saveDraft(confirmation, reportHash, [keptOp.effectId]);
      const prepared = await receiver.householdPairing.draftRotation.prepare({draftId, bindings: [], explicit: true});
      let approved = await receiver.householdPairing.draftRotation.approve({
        proposal: prepared.proposal, publisherParent: prepared.publisherParent,
        confirmed: prepared.confirmation, explicit: true
      });
      if (!approved.complete) {
        approved = await organizer.householdPairing.draftRotation.approve({
          proposal: approved.proposal, publisherParent: approved.publisherParent,
          confirmed: approved.confirmation, explicit: true
        });
      }
      await receiver.householdPairing.draftRotation.publish({
        draftId, proposal: approved.proposal, confirmed: approved.confirmation, explicit: true
      });
      organizer.close(); organizer = null;
      receiver.close(); receiver = null;

      receiver = await openLocalWorkspace(receiverName);
      const firstOpen = {
        readOnly: receiver.readOnly,
        pairingReadOnly: receiver.householdPairing.readOnly === true,
        draftRotationAccess: receiver.draftRotationAccess,
        canCreateRecipe: receiver.householdContent.canCreateRecipe,
        canLinkRecipeShopping: receiver.householdContent.canLinkRecipeShopping,
        needsDisclosureRenewalBefore: receiver.needsDisclosureRenewal,
        initialOutbound: (await receiver.cookingFiles.list()).length,
      };
      const rotatedScope = receiver.household.scope;
      await receiver.householdContent.execute('post-rotation-thyme', pantryCmd('post-rotation-thyme', 'Post-rotation thyme', receiver.deviceId));
      const [{objectId}] = await receiver.cookingFiles.list();
      const firstWire = await receiver.cookingFiles.download(objectId);
      const firstHeader = headerOf(firstWire);
      await receiver.householdContent.createRecipe('v7-browser-curry', {
        id: 'v7-browser-curry', title: 'Browser curry', portions: 2,
        ingredients: [{id: 'ing-ginger', name: 'Ginger', amount: '1 thumb', needsShopping: true}],
        steps: ['Simmer'], stepIds: ['step-1'], createdAt: at, updatedAt: at
      });
      const beforeShop = await receiver.householdContent.readCooking();
      const baseShop = beforeShop.shopping ?? {lists: [], cycles: [], items: [], purchases: []};
      const nextShop = {
        ...baseShop,
        lists: [...baseShop.lists, {id: 'v7-list', name: 'Market', currentCycleId: 'v7-cycle', createdAt: at, updatedAt: at}],
        cycles: [...baseShop.cycles, {id: 'v7-cycle', listId: 'v7-list', startedAt: at}],
        items: [...baseShop.items, {
          id: 'v7-shop-ginger', listId: 'v7-list', name: 'Ginger',
          recipeId: 'v7-browser-curry', ingredientId: 'ing-ginger', displayQuantity: '1 thumb',
          purchaseCycleId: 'v7-cycle', checked: false, createdAt: at, updatedAt: at
        }],
      };
      await receiver.householdContent.saveShoppingCopy({actionId: 'v7-shop-link', at, commands: null}, beforeShop, nextShop);
      const disclosureAuthority = await receiver.disclosure.authority();
      receiver.close(); receiver = null;

      receiver = await openLocalWorkspace(receiverName);
      const reopenedWire = await receiver.cookingFiles.download(objectId);
      const bytesMatch = firstWire.length === reopenedWire.length && firstWire.every((b, i) => b === reopenedWire[i]);
      const cooking = await receiver.householdContent.readCooking();
      const beforeSageIds = new Set((await receiver.cookingFiles.list()).map(row => row.objectId));
      await receiver.householdContent.execute('post-rotation-sage', pantryCmd('post-rotation-sage', 'Post-rotation sage', receiver.deviceId));
      const secondList = await receiver.cookingFiles.list();
      const secondId = secondList.find(row => !beforeSageIds.has(row.objectId))?.objectId;
      const secondHeader = headerOf(await receiver.cookingFiles.download(secondId));
      return {
        ...firstOpen,
        disclosureHeadMatches: disclosureAuthority.current.activeHead === rotatedScope.branchHead,
        sameHead: receiver.household.scope.branchHead === rotatedScope.branchHead,
        bytesMatch,
        hasThyme: cooking.pantry.some(row => row.id === 'post-rotation-thyme'),
        hasBrowserCurry: cooking.recipes.some(row => row.id === 'v7-browser-curry' && row.title === 'Browser curry'),
        hasLinkedGinger: cooking.shopping.items.some(row => row.id === 'v7-shop-ginger' && row.recipeId === 'v7-browser-curry'),
        firstSeq: firstHeader.deviceSequence,
        secondSeq: secondHeader.deviceSequence,
        generation: firstHeader.documentGeneration,
      };
    } finally {
      organizer?.close();
      receiver?.close();
      localStorage.clear();
      const databases = (await indexedDB.databases()).filter(({name: db}) => db.startsWith(name) || db.startsWith('joined-'));
      await Promise.all(databases.map(({name: db}) => request(indexedDB.deleteDatabase(db))));
    }
  });
  expect(result).toEqual({
    readOnly: false,
    pairingReadOnly: true,
    draftRotationAccess: 'sponsor',
    canCreateRecipe: true,
    canLinkRecipeShopping: true,
    needsDisclosureRenewalBefore: true,
    disclosureHeadMatches: true,
    initialOutbound: 0,
    sameHead: true,
    bytesMatch: true,
    hasThyme: true,
    hasBrowserCurry: true,
    hasLinkedGinger: true,
    firstSeq: 2,
    secondSeq: 7,
    generation: 3,
  });
});

test('stale tabs cannot send reviewed Cloud Chef or Settings external requests after another tab switches households', async ({page, context}) => {
  test.setTimeout(90000);
  page.setDefaultTimeout(15000);
  const endpoint = 'https://openrouter.ai/api/v1/chat/completions';
  const sent = [];
  let created, chefTab, settingsTab;
  try {
    await page.goto('/');
    created = await page.evaluate(async () => (await import('/src/loro/app/admission-bootstrap-browser.mjs')).run({ui:true}));
    await page.goto('/creative-cooking/');
    await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
    await page.getByRole('button', {name:'Open settings'}).click();
    await openHouseholdTools(page);
    await page.getByLabel('Permitted external recipient endpoint').fill(endpoint);
    await page.getByRole('button', {name:'Review policy change'}).click();
    await page.getByRole('button', {name:'Accept policy change'}).click();
    await expect(page.getByRole('button', {name:'Accept policy change'})).toHaveCount(0);
    await page.goto('/creative-cooking/');
    await page.getByLabel('Ingredient and details').fill('Switch carrot');
    await page.getByLabel('Add ingredient').click();
    await expect(page.getByTestId('pantry-local-persistence-status')).toHaveText('Saved locally');
    await page.evaluate(() => localStorage.setItem('creative-cooking-openrouter-key', 'fixture-key'));

    chefTab = await context.newPage();
    settingsTab = await context.newPage();
    for (const tab of [chefTab, settingsTab]) {
      tab.setDefaultTimeout(15000);
      await tab.route(endpoint, async (route) => {
        sent.push(route.request().postData());
        await route.fulfill({status:200, headers:{'content-type':'application/json','access-control-allow-origin':'*'}, body:'{}'});
      });
    }

    await chefTab.goto('/creative-cooking/chef');
    await chefTab.getByRole('button', {name:'Cloud Chef (reviewed shared request)', exact:true}).click();
    await chefTab.getByRole('button', {name:'Ask Chef using selected shared ingredients'}).click();
    await chefTab.getByLabel('Share Switch carrot').click();
    await chefTab.getByRole('button', {name:'Prepare shared Chef request'}).click();
    await expect(chefTab.getByRole('button', {name:'Approve and send this exact request'})).toBeVisible();

    await settingsTab.goto('/creative-cooking/settings');
    await openHouseholdTools(settingsTab);
    await settingsTab.getByRole('button', {name:'Review an external cooking request'}).click();
    await settingsTab.getByLabel('Include Switch carrot').click();
    await settingsTab.getByLabel('Recipient', {exact:true}).fill(endpoint);
    await settingsTab.getByLabel('Endpoint', {exact:true}).fill(endpoint);
    await settingsTab.getByLabel('Model', {exact:true}).fill('openrouter/free');
    await settingsTab.getByRole('button', {name:'Prepare exact review'}).click();
    await settingsTab.getByRole('button', {name:'Record my exact review'}).click();
    await expect(settingsTab.getByRole('button', {name:'Send reviewed request'})).toBeVisible();

    // Switch households in the first tab while both reviews are waiting on screen.
    await page.getByRole('button', {name:'Open settings'}).click();
    await openHouseholdTools(page);
    await page.getByRole('button', {name:'Show device identity'}).click();
    await page.getByRole('button', {name:'Open this shared household'}).click();
    await expect(page.getByText('Proof onion', {exact:true})).toBeVisible();

    await chefTab.getByRole('button', {name:'Approve and send this exact request'}).click();
    await expect(chefTab.getByRole('alert')).toContainText('Another tab switched households');

    await settingsTab.getByRole('button', {name:'Send reviewed request'}).click();
    await expect(settingsTab.getByRole('alert')).toContainText('HOUSEHOLD_SELECTION_CHANGED');
    expect(sent).toEqual([]);
  } finally {
    await chefTab?.close();
    await settingsTab?.close();
    if (created) {
      await page.goto('/');
      await page.evaluate(async (name) => {
        localStorage.clear();
        const names = (await indexedDB.databases()).map(x => x.name).filter(x => x && (x.startsWith(name) || x.startsWith('joined-') && x.endsWith('-sequences')));
        await Promise.all(names.map(n => new Promise((resolve, reject) => {
          const q = indexedDB.deleteDatabase(n);
          q.onsuccess = resolve; q.onerror = () => reject(q.error); q.onblocked = () => reject(Error('blocked'));
        })));
      }, created.name);
    }
  }
});
