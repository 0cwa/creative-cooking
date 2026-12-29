import {normalizeIngredientName} from '../../domain/ingredient-name.mjs';
import {inventoryAreas,isInventoryArea} from '../../domain/inventory.mjs';
import {
  buildInventoryTimeline,collectInventoryObservations,directCausalFrontier,
  INVENTORY_TRANSFER_RECOUNT_LIMIT,inventoryCountKey,inventoryCounts,inventoryItems,
  inventoryMerges,inventoryTransfers,MAX_INVENTORY_EPOCH,MIN_INVENTORY_EPOCH,
  parseInstant,projectInventory,resolveCanonicalInventoryId,sliceInventorySinceBarrier
} from '../domain/inventory.mjs';
import {validate} from '../domain/registry.mjs';

function mergeChainEffects(merges, fromId, stopId) {
  const effects = [];
  const seen = new Set();
  let cur = fromId;
  while (cur && cur !== stopId && !seen.has(cur)) {
    seen.add(cur);
    const rec = merges[cur];
    if (!rec?.effectId) break;
    effects.push(rec.effectId);
    cur = rec.intoItemId;
  }
  return effects;
}

export function planInventoryAction({doc,before,after,actionId,author,at}) {
  const commands = [];
  const previousById = new Map(before.map(item => [item.id, item]));
  const previous = new Map(previousById);
  const state = doc.toJSON();
  const knownItems = state[inventoryItems] ?? {};
  const knownCounts = state[inventoryCounts] ?? {};
  const knownMerges = state[inventoryMerges] ?? {};
  const knownTransfers = state[inventoryTransfers] ?? {};
  const liveById = new Map(projectInventory(state).map(item => [item.id, item]));
  const absorbedBy = new Map();
  function add(kind, data, dependencies = [], effectId = `${actionId}:${commands.length + 1}`) {
    commands.push(validate({
      version: 1, kind, commandId: effectId, effectId,
      dependencyEffectIds: [...new Set(dependencies.filter(Boolean))],
      data: {at, ...data, author}
    }));
    return effectId;
  }

  for (const item of after) {
    const old = previous.get(item.id);
    previous.delete(item.id);
    const existing = knownItems[item.id];
    const live = liveById.get(item.id);
    if (old && (existing?.name !== item.name || !live) || !old && existing) throw Error('REBASE_REQUIRED');
    const prevMerged = new Set(old?.mergedIds ?? []);
    const nextMerged = new Set(item.mergedIds ?? []);
    for (const id of prevMerged) if (!nextMerged.has(id)) throw Error('UNSUPPORTED_EDIT');
    let hasNewMerges = false;
    for (const id of nextMerged) {
      if (prevMerged.has(id)) continue;
      if (absorbedBy.has(id)) throw Error('UNSUPPORTED_EDIT');
      absorbedBy.set(id, item.id);
      hasNewMerges = true;
    }

    const oldTransfers = new Map((old?.transfers ?? []).map(t => [t.id, t]));
    const nextTransfers = item.transfers ?? [];
    const newTransfers = [];
    for (const t of nextTransfers) {
      const prior = oldTransfers.get(t.id);
      if (prior) {
        oldTransfers.delete(t.id);
        if (prior.fromArea !== t.fromArea || prior.toArea !== t.toArea || prior.quantity !== t.quantity || prior.at !== t.at) {
          throw Error('UNSUPPORTED_EDIT');
        }
      } else {
        newTransfers.push(t);
      }
    }
    if (oldTransfers.size) throw Error('UNSUPPORTED_EDIT');

    const groupIds = [item.id, ...(item.mergedIds ?? [])];
    const groupSet = new Set(groupIds);
    const groupObs = collectInventoryObservations(state, groupIds);
    const groupTransfers = Object.values(knownTransfers).filter(tx => tx && groupSet.has(tx.itemId));
    let latestEpoch = Number.NEGATIVE_INFINITY;
    for (const obs of groupObs) {
      if (obs.epoch > latestEpoch) latestEpoch = obs.epoch;
    }
    for (const tx of groupTransfers) {
      const epoch = parseInstant(tx.at);
      if (epoch > latestEpoch) latestEpoch = epoch;
    }
    function nextTimestamp(requestedAt) {
      const requested = parseInstant(requestedAt);
      if (!Number.isFinite(requested)) throw Error('MALFORMED_COMMAND');
      const clamped = Math.max(requested, latestEpoch + 1);
      if (clamped < MIN_INVENTORY_EPOCH || clamped > MAX_INVENTORY_EPOCH) throw Error('MALFORMED_COMMAND');
      latestEpoch = clamped;
      return new Date(clamped).toISOString();
    }

    const creation = existing?.effectId ?? add('inventory-item-create', {itemId: item.id, name: item.name});

    if (newTransfers.length) {
      if (!old || !existing) throw Error('UNSUPPORTED_EDIT');
      const timeline = buildInventoryTimeline(state, groupObs, groupTransfers);
      const window = sliceInventorySinceBarrier(timeline);
      const transfersInWindow = window.filter(ev => ev.kind === 'transfer').length;
      if (transfersInWindow + newTransfers.length > INVENTORY_TRANSFER_RECOUNT_LIMIT) {
        throw Error('Record fresh Pantry and Garage counts before moving more stock.');
      }
      const aliasMergeDeps = [];
      for (const ev of window) {
        if (ev.itemId !== item.id) {
          aliasMergeDeps.push(...mergeChainEffects(knownMerges, ev.itemId, item.id));
        }
      }
      const windowFrontier = directCausalFrontier(state, [
        ...window.map(ev => ev.effectId),
        ...aliasMergeDeps
      ]);
      let supplyDeps = [...new Set([creation, ...windowFrontier].filter(Boolean))];
      const simulated = {...live.counts};
      for (const transfer of newTransfers) {
        if (!isInventoryArea(transfer.fromArea) || !isInventoryArea(transfer.toArea) || transfer.fromArea === transfer.toArea
          || !Number.isSafeInteger(transfer.quantity) || transfer.quantity < 1) {
          throw Error('MALFORMED_COMMAND');
        }
        if ((simulated[transfer.fromArea] ?? -1) < transfer.quantity) throw Error('REBASE_REQUIRED');
        simulated[transfer.fromArea] -= transfer.quantity;
        simulated[transfer.toArea] = (simulated[transfer.toArea] ?? 0) + transfer.quantity;
        const emittedId = add('inventory-transfer', {
          itemId: item.id,
          fromArea: transfer.fromArea,
          toArea: transfer.toArea,
          quantity: transfer.quantity,
          at: nextTimestamp(transfer.at || at)
        }, supplyDeps, transfer.id || undefined);
        supplyDeps = [creation, emittedId];
      }
      for (const area of inventoryAreas) {
        if (simulated[area] !== item.counts[area]) throw Error('UNSUPPORTED_EDIT');
      }
      continue;
    }

    const changedAreas = inventoryAreas.filter(area => (
      old?.counts[area] !== item.counts[area]
      || (item.recountedAt?.[area] !== undefined && item.recountedAt?.[area] !== old?.recountedAt?.[area] && item.counts[area] !== undefined)
      || (hasNewMerges && item.counts[area] !== undefined)
      || (old?.reconciliations?.some(r => r.fromArea === area) && !item.reconciliations?.some(r => r.fromArea === area))
      || (old?.estimatedAreas?.includes(area) && !item.estimatedAreas?.includes(area) && item.counts[area] !== undefined)
    ));
    for (const area of changedAreas) {
      if (live?.counts[area] !== old?.counts[area]) throw Error('REBASE_REQUIRED');
      const count = knownCounts[inventoryCountKey(item.id, area)];
      add('inventory-count', {
        itemId: item.id,
        area,
        quantity: item.counts[area],
        at: nextTimestamp(at)
      }, [creation, count?.effectId]);
    }
  }
  for (const [fromId, fromOld] of [...previous.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const intoId = absorbedBy.get(fromId);
    if (!intoId) throw Error('UNSUPPORTED_EDIT');
    absorbedBy.delete(fromId);
    for (const aliasId of fromOld.mergedIds ?? []) {
      if (absorbedBy.get(aliasId) !== intoId) throw Error('UNSUPPORTED_EDIT');
      absorbedBy.delete(aliasId);
    }
    const fromRec = knownItems[fromId], intoRec = knownItems[intoId];
    if (!fromRec || !intoRec) throw Error('REBASE_REQUIRED');
    if (normalizeIngredientName(fromRec.name).toLowerCase() !== normalizeIngredientName(intoRec.name).toLowerCase()) {
      throw Error('UNSUPPORTED_EDIT');
    }
    if (resolveCanonicalInventoryId(knownMerges, knownItems, fromId) !== fromId ||
        resolveCanonicalInventoryId(knownMerges, knownItems, intoId) !== intoId) {
      throw Error('REBASE_REQUIRED');
    }
    const prevMerge = knownMerges[fromId];
    add('inventory-item-merge', {fromItemId: fromId, intoItemId: intoId},
      prevMerge ? [fromRec.effectId, intoRec.effectId, prevMerge.effectId] : [fromRec.effectId, intoRec.effectId]);
  }
  if (absorbedBy.size) throw Error('UNSUPPORTED_EDIT');
  return commands;
}
