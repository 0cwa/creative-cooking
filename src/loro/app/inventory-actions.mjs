import {inventoryAreas} from '../../domain/inventory.mjs';
import {inventoryCountKey,inventoryCounts,inventoryItems,inventoryMerges} from '../domain/inventory.mjs';
import {validate} from '../domain/registry.mjs';

export function planInventoryAction({doc,before,after,actionId,author,at}) {
  const commands = [];
  const previousById = new Map(before.map(item => [item.id, item]));
  const previous = new Map(previousById);
  const knownItems = doc.getMap(inventoryItems);
  const knownCounts = doc.getMap(inventoryCounts);
  const knownMerges = doc.getMap(inventoryMerges);
  const absorbedBy = new Map();
  function add(kind, data, dependencies = []) {
    const id = `${actionId}:${commands.length + 1}`;
    commands.push(validate({
      version: 1, kind, commandId: id, effectId: id,
      dependencyEffectIds: [...new Set(dependencies)],
      data: {...data, author, at}
    }));
    return id;
  }

  for (const item of after) {
    const old = previous.get(item.id);
    previous.delete(item.id);
    const existing = knownItems.get(item.id);
    if (old && existing?.name !== item.name || !old && existing) throw Error('REBASE_REQUIRED');
    const prevMerged = new Set(old?.mergedIds ?? []);
    const nextMerged = new Set(item.mergedIds ?? []);
    for (const id of prevMerged) if (!nextMerged.has(id)) throw Error('UNSUPPORTED_EDIT');
    for (const id of nextMerged) {
      if (prevMerged.has(id)) continue;
      if (absorbedBy.has(id)) throw Error('UNSUPPORTED_EDIT');
      absorbedBy.set(id, item.id);
    }
    const changedAreas = inventoryAreas.filter(area => old?.counts[area] !== item.counts[area]);
    const creation = existing?.effectId ?? add('inventory-item-create', {itemId: item.id, name: item.name});
    for (const area of changedAreas) {
      const count = knownCounts.get(inventoryCountKey(item.id, area));
      if (count?.quantity !== old?.counts[area]) throw Error('REBASE_REQUIRED');
      add('inventory-count', {itemId: item.id, area, quantity: item.counts[area]},
        count ? [creation, count.effectId] : [creation]);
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
    const fromRec = knownItems.get(fromId), intoRec = knownItems.get(intoId);
    if (!fromRec || !intoRec || knownMerges.get(fromId) || knownMerges.get(intoId)) throw Error('REBASE_REQUIRED');
    add('inventory-item-merge', {fromItemId: fromId, intoItemId: intoId}, [fromRec.effectId, intoRec.effectId]);
  }
  if (absorbedBy.size) throw Error('UNSUPPORTED_EDIT');
  return commands;
}
