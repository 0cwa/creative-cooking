import {inventoryAreas,isInventoryArea} from '../../domain/inventory.mjs';

export const inventoryItems = 'inventory-items';
export const inventoryCounts = 'inventory-counts';
export const inventoryObservations = 'inventory-observations';
export const inventoryMerges = 'inventory-merges';
export const inventoryTransfers = 'inventory-transfers';

export function inventoryCountKey(itemId, area) {
  return JSON.stringify([itemId, area]);
}

export function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export function parseInstant(rawAt) {
  const parsed = typeof rawAt === 'string' && ISO_INSTANT.test(rawAt) ? Date.parse(rawAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function resolveCanonicalInventoryId(merges, items, id) {
  const path = [];
  let current = id;
  while (current && Object.hasOwn(items, current)) {
    const cycleStart = path.indexOf(current);
    if (cycleStart !== -1) {
      return path.slice(cycleStart).sort(compareCodeUnits)[0];
    }
    path.push(current);
    const next = merges[current]?.intoItemId;
    if (!next || !Object.hasOwn(items, next)) return current;
    current = next;
  }
  return id;
}

function countOrder(effects, observations, entry, itemId) {
  const obsAt = observations?.[entry?.effectId]?.at;
  const rawAt = typeof obsAt === 'string' ? obsAt : effects?.[entry?.effectId]?.command?.data?.at;
  const epoch = parseInstant(rawAt);
  const effectId = typeof entry?.effectId === 'string' ? entry.effectId : '';
  return [epoch, effectId, itemId];
}

function compareOrder(a, b) {
  if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
  const effectCmp = compareCodeUnits(a[1], b[1]);
  if (effectCmp !== 0) return effectCmp;
  return compareCodeUnits(a[2], b[2]);
}

export function compareEvents(a, b) {
  if (a.epoch !== b.epoch) return a.epoch < b.epoch ? -1 : 1;
  if (a.kindOrder !== b.kindOrder) return a.kindOrder - b.kindOrder;
  const effectCmp = compareCodeUnits(a.effectId, b.effectId);
  if (effectCmp !== 0) return effectCmp;
  return compareCodeUnits(a.itemId, b.itemId);
}

/** Return the winning static count record for a canonical item and area (no transfers). */
export function selectWinningCount(state, canonicalId, mergedIds, area) {
  const counts = state[inventoryCounts] ?? {};
  const observations = state[inventoryObservations] ?? {};
  const effects = state['domain-effects'] ?? {};
  const direct = counts[inventoryCountKey(canonicalId, area)];
  if (direct) return {itemId: canonicalId, entry: direct};
  let best = null;
  let bestOrder = null;
  for (const aliasId of mergedIds) {
    const entry = counts[inventoryCountKey(aliasId, area)];
    if (!entry) continue;
    const order = countOrder(effects, observations, entry, aliasId);
    if (!bestOrder || compareOrder(order, bestOrder) > 0) {
      best = {itemId: aliasId, entry};
      bestOrder = order;
    }
  }
  return best;
}

/** Collect all count observations for a canonical item group from seeded
 * inventory-observations, live domain-effects v2 inventory-count commands, and
 * any remaining inventory-counts entries without an observation record. */
export function collectInventoryObservations(state, groupIds) {
  const groupSet = new Set(groupIds);
  const counts = state[inventoryCounts] ?? {};
  const observations = state[inventoryObservations] ?? {};
  const effects = state['domain-effects'] ?? {};
  const byEffect = new Map();
  for (const entry of Object.values(observations)) {
    if (!entry || !groupSet.has(entry.itemId) || !isInventoryArea(entry.area)
      || !Number.isSafeInteger(entry.quantity) || entry.quantity < 0 || typeof entry.effectId !== 'string') continue;
    byEffect.set(entry.effectId, {
      itemId: entry.itemId,
      area: entry.area,
      quantity: entry.quantity,
      at: entry.at,
      epoch: parseInstant(entry.at),
      effectId: entry.effectId
    });
  }
  for (const [effectId, record] of Object.entries(effects)) {
    if (byEffect.has(effectId)) continue;
    const cmd = record?.version === 2 ? record.command : null;
    if (!cmd || cmd.kind !== 'inventory-count' || cmd.effectId !== effectId) continue;
    const d = cmd.data;
    if (!d || !groupSet.has(d.itemId) || !isInventoryArea(d.area)
      || !Number.isSafeInteger(d.quantity) || d.quantity < 0) continue;
    byEffect.set(effectId, {
      itemId: d.itemId,
      area: d.area,
      quantity: d.quantity,
      at: d.at,
      epoch: parseInstant(d.at),
      effectId
    });
  }
  for (const memberId of groupIds) {
    for (const area of inventoryAreas) {
      const entry = counts[inventoryCountKey(memberId, area)];
      if (!entry || typeof entry.effectId !== 'string' || byEffect.has(entry.effectId)) continue;
      const rawAt = effects?.[entry.effectId]?.command?.data?.at;
      byEffect.set(entry.effectId, {
        itemId: memberId,
        area,
        quantity: entry.quantity,
        at: typeof rawAt === 'string' ? rawAt : null,
        epoch: parseInstant(rawAt),
        effectId: entry.effectId
      });
    }
  }
  return [...byEffect.values()];
}

export function projectInventory(state) {
  const items = state[inventoryItems] ?? {};
  const merges = state[inventoryMerges] ?? {};
  const transfersMap = state[inventoryTransfers] ?? {};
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
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([id, item]) => {
      const mergedIds = absorbed.get(id)?.sort(compareCodeUnits) ?? [];
      const groupIds = [id, ...mergedIds];
      const groupSet = new Set(groupIds);
      const groupTransfers = Object.values(transfersMap)
        .filter(entry => entry && groupSet.has(entry.itemId) && isInventoryArea(entry.fromArea)
          && isInventoryArea(entry.toArea) && entry.fromArea !== entry.toArea
          && Number.isSafeInteger(entry.quantity) && entry.quantity > 0);
      if (!groupTransfers.length) {
        return {
          id,
          name: item.name,
          counts: Object.fromEntries(inventoryAreas.flatMap(area => {
            const win = selectWinningCount(state, id, mergedIds, area);
            return win ? [[area, win.entry.quantity]] : [];
          })),
          ...(mergedIds.length ? {mergedIds} : {})
        };
      }

      const events = collectInventoryObservations(state, groupIds).map(obs => ({
        kind: 'count',
        kindOrder: 0,
        itemId: obs.itemId,
        area: obs.area,
        quantity: obs.quantity,
        epoch: obs.epoch,
        effectId: obs.effectId
      }));
      for (const entry of groupTransfers) {
        events.push({
          kind: 'transfer',
          kindOrder: 1,
          itemId: entry.itemId,
          fromArea: entry.fromArea,
          toArea: entry.toArea,
          quantity: entry.quantity,
          at: entry.at,
          epoch: parseInstant(entry.at),
          effectId: String(entry.effectId ?? '')
        });
      }
      events.sort(compareEvents);

      const balances = {};
      const transfers = [];
      let openReconciliations = [];
      for (const event of events) {
        if (event.kind === 'count') {
          balances[event.area] = event.quantity;
          openReconciliations = openReconciliations.filter(r => r.fromArea !== event.area);
          continue;
        }
        const available = balances[event.fromArea];
        if (available !== undefined && available >= event.quantity) {
          balances[event.fromArea] = available - event.quantity;
          balances[event.toArea] = (balances[event.toArea] ?? 0) + event.quantity;
          transfers.push({
            id: event.effectId,
            itemId: event.itemId,
            fromArea: event.fromArea,
            toArea: event.toArea,
            quantity: event.quantity,
            at: event.at,
            status: /** @type {'applied'} */ ('applied')
          });
        } else {
          const currentAvailable = available ?? 0;
          transfers.push({
            id: event.effectId,
            itemId: event.itemId,
            fromArea: event.fromArea,
            toArea: event.toArea,
            quantity: event.quantity,
            at: event.at,
            status: /** @type {'insufficient-stock'} */ ('insufficient-stock'),
            available: currentAvailable
          });
          openReconciliations.push({
            transferId: event.effectId,
            itemId: event.itemId,
            fromArea: event.fromArea,
            toArea: event.toArea,
            requested: event.quantity,
            available: currentAvailable,
            reason: /** @type {'insufficient-stock'} */ ('insufficient-stock'),
            at: event.at
          });
        }
      }
      const projectedCounts = Object.fromEntries(inventoryAreas.flatMap(area => (
        balances[area] !== undefined ? [[area, balances[area]]] : []
      )));
      return {
        id,
        name: item.name,
        counts: projectedCounts,
        ...(mergedIds.length ? {mergedIds} : {}),
        ...(transfers.length ? {transfers} : {}),
        ...(openReconciliations.length ? {reconciliations: openReconciliations} : {})
      };
    });
}
