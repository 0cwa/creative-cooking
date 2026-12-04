import {inventoryAreas} from '../../domain/inventory.mjs';

export const inventoryItems = 'inventory-items';
export const inventoryCounts = 'inventory-counts';

export function inventoryCountKey(itemId, area) {
  return JSON.stringify([itemId, area]);
}

export function projectInventory(state) {
  const items = Object.entries(state[inventoryItems] ?? {});
  const counts = state[inventoryCounts] ?? {};
  return items.sort(([a], [b]) => a.localeCompare(b)).map(([id, item]) => ({
    id,
    name: item.name,
    counts: Object.fromEntries(inventoryAreas.flatMap(area => {
      const count = counts[inventoryCountKey(id, area)];
      return count ? [[area, count.quantity]] : [];
    }))
  }));
}
