import {inventoryAreas} from '../../domain/inventory.mjs';

export const inventoryItems = 'inventory-items';
export const inventoryCounts = 'inventory-counts';
export const inventoryMerges = 'inventory-merges';

export function inventoryCountKey(itemId, area) {
  return JSON.stringify([itemId, area]);
}

export function resolveCanonicalInventoryId(merges, items, id) {
  const path = [];
  let current = id;
  while (current && Object.hasOwn(items, current)) {
    const cycleStart = path.indexOf(current);
    if (cycleStart !== -1) {
      return path.slice(cycleStart).sort()[0];
    }
    path.push(current);
    const next = merges[current]?.intoItemId;
    if (!next || !Object.hasOwn(items, next)) return current;
    current = next;
  }
  return id;
}

export function projectInventory(state) {
  const items = state[inventoryItems] ?? {};
  const counts = state[inventoryCounts] ?? {};
  const merges = state[inventoryMerges] ?? {};
  const absorbed = new Map();
  const canonical = new Map();
  for (const id of Object.keys(items)) {
    const target = resolveCanonicalInventoryId(merges, items, id);
    canonical.set(id, target);
    if (target !== id) {
      const list = absorbed.get(target) ?? [];
      list.push(id);
      absorbed.set(target, list);
    }
  }
  return Object.entries(items)
    .filter(([id]) => canonical.get(id) === id)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, item]) => {
      const mergedIds = absorbed.get(id)?.sort();
      return {
        id,
        name: item.name,
        counts: Object.fromEntries(inventoryAreas.flatMap(area => {
          const count = counts[inventoryCountKey(id, area)];
          return count ? [[area, count.quantity]] : [];
        })),
        ...(mergedIds?.length ? {mergedIds} : {})
      };
    });
}
