import {inventoryAreas} from '../../domain/inventory.mjs';
import {inventoryCountKey,inventoryCounts,inventoryItems} from '../domain/inventory.mjs';
import {validate} from '../domain/registry.mjs';

export function planInventoryAction({doc,before,after,actionId,author,at}) {
  const commands = [];
  const previous = new Map(before.map(item => [item.id, item]));
  const knownItems = doc.getMap(inventoryItems);
  const knownCounts = doc.getMap(inventoryCounts);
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
    const changedAreas = inventoryAreas.filter(area => old?.counts[area] !== item.counts[area]);
    const creation = existing?.effectId ?? add('inventory-item-create', {itemId: item.id, name: item.name});
    for (const area of changedAreas) {
      const count = knownCounts.get(inventoryCountKey(item.id, area));
      if (count?.quantity !== old?.counts[area]) throw Error('REBASE_REQUIRED');
      add('inventory-count', {itemId: item.id, area, quantity: item.counts[area]},
        count ? [creation, count.effectId] : [creation]);
    }
  }
  if (previous.size) throw Error('UNSUPPORTED_EDIT');
  return commands;
}
