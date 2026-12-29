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

function countOrder(effects, entry, itemId) {
  const at = typeof effects?.[entry?.effectId]?.command?.data?.at === 'string'
    ? effects[entry.effectId].command.data.at
    : '';
  const effectId = typeof entry?.effectId === 'string' ? entry.effectId : '';
  return [at, effectId, itemId];
}

function compareOrder(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i].localeCompare(b[i]);
  }
  return 0;
}

export function projectInventory(state) {
  const items = state[inventoryItems] ?? {};
  const counts = state[inventoryCounts] ?? {};
  const merges = state[inventoryMerges] ?? {};
  const effects = state['domain-effects'] ?? {};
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
      const mergedIds = absorbed.get(id)?.sort() ?? [];
      return {
        id,
        name: item.name,
        counts: Object.fromEntries(inventoryAreas.flatMap(area => {
          const direct = counts[inventoryCountKey(id, area)];
          if (direct) return [[area, direct.quantity]];
          let fallback = null;
          let fallbackOrder = null;
          for (const aliasId of mergedIds) {
            const entry = counts[inventoryCountKey(aliasId, area)];
            if (!entry) continue;
            const order = countOrder(effects, entry, aliasId);
            if (!fallbackOrder || compareOrder(order, fallbackOrder) > 0) {
              fallback = entry;
              fallbackOrder = order;
            }
          }
          return fallback ? [[area, fallback.quantity]] : [];
        })),
        ...(mergedIds.length ? {mergedIds} : {})
      };
    });
}
