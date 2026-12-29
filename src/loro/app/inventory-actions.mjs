import {normalizeIngredientName} from '../../domain/ingredient-name.mjs';
import {inventoryAreas,isInventoryArea} from '../../domain/inventory.mjs';
import {inventoryCountKey,inventoryCounts,inventoryItems,inventoryMerges,inventoryObservations,inventoryTransfers,projectInventory,resolveCanonicalInventoryId} from '../domain/inventory.mjs';
import {validate} from '../domain/registry.mjs';

export function planInventoryAction({doc,before,after,actionId,author,at}) {
  const commands = [];
  const previousById = new Map(before.map(item => [item.id, item]));
  const previous = new Map(previousById);
  const state = doc.toJSON();
  const knownItems = state[inventoryItems] ?? {};
  const knownCounts = state[inventoryCounts] ?? {};
  const knownObservations = state[inventoryObservations] ?? {};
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

    const creation = existing?.effectId ?? add('inventory-item-create', {itemId: item.id, name: item.name});

    if (newTransfers.length) {
      if (!old || !existing) throw Error('UNSUPPORTED_EDIT');
      const groupIds = [item.id, ...(item.mergedIds ?? [])];
      const groupSet = new Set(groupIds);
      const supplyDeps = [
        creation,
        ...groupIds.flatMap(memberId => [
          knownItems[memberId]?.effectId,
          knownMerges[memberId]?.effectId,
          ...inventoryAreas.map(area => knownCounts[inventoryCountKey(memberId, area)]?.effectId)
        ]),
        ...Object.values(knownObservations)
          .filter(obs => obs && groupSet.has(obs.itemId))
          .map(obs => obs.effectId),
        ...Object.values(knownTransfers)
          .filter(tx => tx && groupSet.has(tx.itemId))
          .map(tx => tx.effectId)
      ];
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
          at: transfer.at || at
        }, supplyDeps, transfer.id || undefined);
        supplyDeps.push(emittedId);
      }
      for (const area of inventoryAreas) {
        if (simulated[area] !== item.counts[area]) throw Error('UNSUPPORTED_EDIT');
      }
      continue;
    }

    const changedAreas = inventoryAreas.filter(area => (
      old?.counts[area] !== item.counts[area]
      || (hasNewMerges && item.counts[area] !== undefined && !knownCounts[inventoryCountKey(item.id, area)])
      || (old?.reconciliations?.some(r => r.fromArea === area) && !item.reconciliations?.some(r => r.fromArea === area))
    ));
    for (const area of changedAreas) {
      if (live?.counts[area] !== old?.counts[area]) throw Error('REBASE_REQUIRED');
      const count = knownCounts[inventoryCountKey(item.id, area)];
      const reconciledIds = (old?.reconciliations ?? [])
        .filter(r => r.fromArea === area && !(item.reconciliations ?? []).some(next => next.transferId === r.transferId))
        .map(r => r.transferId);
      add('inventory-count', {itemId: item.id, area, quantity: item.counts[area]},
        [creation, count?.effectId, ...reconciledIds]);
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
