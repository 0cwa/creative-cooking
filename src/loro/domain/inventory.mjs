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
export const MIN_INVENTORY_EPOCH = Date.UTC(2000, 0, 1);
export const MAX_INVENTORY_EPOCH = Date.UTC(2100, 0, 1);
export const INVENTORY_TRANSFER_RECOUNT_WARNING = 40;
export const INVENTORY_TRANSFER_RECOUNT_LIMIT = 50;

export function parseInstant(rawAt) {
  const parsed = typeof rawAt === 'string' && ISO_INSTANT.test(rawAt) ? Date.parse(rawAt) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY;
}

export function isValidInventoryInstant(rawAt) {
  const parsed = parseInstant(rawAt);
  return Number.isFinite(parsed) && parsed >= MIN_INVENTORY_EPOCH && parsed <= MAX_INVENTORY_EPOCH;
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

export function resolveInventoryGroup(state, itemId, mergesOverride = null) {
  const items = state[inventoryItems] ?? {};
  const merges = mergesOverride ?? (state[inventoryMerges] ?? {});
  const canonical = resolveCanonicalInventoryId(merges, items, itemId);
  const groupIds = [];
  for (const id of Object.keys(items)) {
    if (resolveCanonicalInventoryId(merges, items, id) === canonical) groupIds.push(id);
  }
  groupIds.sort(compareCodeUnits);
  return {canonicalId: canonical, groupIds};
}

export function compareEvents(a, b) {
  if (a.epoch !== b.epoch) return a.epoch < b.epoch ? -1 : 1;
  if (a.kindOrder !== b.kindOrder) return a.kindOrder - b.kindOrder;
  const effectCmp = compareCodeUnits(a.effectId, b.effectId);
  if (effectCmp !== 0) return effectCmp;
  return compareCodeUnits(a.itemId, b.itemId);
}

/** Collect transitive dependency effectIds declared in domain-effects. */
function dependencyEdges(effects) {
  const memo = new Map();
  function ancestorsOf(effectId, visiting = new Set()) {
    if (memo.has(effectId)) return memo.get(effectId);
    const result = new Set();
    if (visiting.has(effectId)) return result;
    visiting.add(effectId);
    const record = effects?.[effectId];
    const deps = Array.isArray(record?.dependencyEffectIds)
      ? record.dependencyEffectIds
      : Array.isArray(record?.command?.dependencyEffectIds)
        ? record.command.dependencyEffectIds
        : [];
    for (const dep of deps) {
      if (typeof dep !== 'string' || !dep || dep === effectId) continue;
      result.add(dep);
      for (const grand of ancestorsOf(dep, visiting)) {
        if (grand !== effectId) result.add(grand);
      }
    }
    visiting.delete(effectId);
    memo.set(effectId, result);
    return result;
  }
  return ancestorsOf;
}

/** Reduce a set of effectIds to its direct causal frontier (removing any ID
 * that is already a transitive dependency of another ID in the set). */
export function directCausalFrontier(state, effectIds) {
  const unique = [...new Set(effectIds.filter(id => typeof id === 'string' && id.length > 0))].sort(compareCodeUnits);
  if (unique.length <= 1) return unique;
  const ancestorsOf = dependencyEdges(state['domain-effects'] ?? {});
  const covered = new Set();
  for (const id of unique) {
    const ancestors = ancestorsOf(id);
    for (const other of unique) {
      if (other !== id && ancestors.has(other)) covered.add(other);
    }
  }
  return unique.filter(id => !covered.has(id));
}

function ancestorMergeHops(merges, items, itemId) {
  const canonicalId = resolveCanonicalInventoryId(merges, items, itemId);
  const hops = [];
  const seen = new Set();
  let cur = itemId;
  while (cur && cur !== canonicalId && !seen.has(cur)) {
    seen.add(cur);
    const merge = merges[cur];
    if (!merge?.intoItemId || !Object.hasOwn(items, merge.intoItemId)) break;
    hops.push({fromId: cur, intoId: merge.intoItemId, effectId: merge.effectId});
    cur = merge.intoItemId;
  }
  return hops;
}

/** Order inventory events causally first (Kahn's algorithm over declared
 * dependencyEffectIds and pre-merge superseding counts on merge targets),
 * breaking concurrent ties by compareEvents. */
export function buildInventoryTimeline(state, groupObs, groupTransfers) {
  const events = [
    ...groupObs.map(obs => ({
      kind: 'count',
      kindOrder: 0,
      itemId: obs.itemId,
      area: obs.area,
      quantity: obs.quantity,
      at: obs.at,
      epoch: obs.epoch,
      effectId: obs.effectId,
      ...(obs.estimated ? {estimated: true} : {})
    })),
    ...groupTransfers.map(entry => ({
      kind: 'transfer',
      kindOrder: 1,
      itemId: entry.itemId,
      fromArea: entry.fromArea,
      toArea: entry.toArea,
      quantity: entry.quantity,
      at: entry.at,
      epoch: parseInstant(entry.at),
      effectId: String(entry.effectId ?? '')
    }))
  ];
  if (events.length <= 1) return events;

  const items = state[inventoryItems] ?? {};
  const merges = state[inventoryMerges] ?? {};
  const effects = state['domain-effects'] ?? {};
  const byEffect = new Map();
  for (const ev of events) {
    if (ev.effectId) byEffect.set(ev.effectId, ev);
  }
  const ancestorsOf = dependencyEdges(effects);
  const inDegree = new Map(events.map(ev => [ev, 0]));
  const dependents = new Map(events.map(ev => [ev, []]));
  const addedEdges = new Set();
  function addEdge(fromEv, toEv) {
    if (!fromEv || !toEv || fromEv === toEv) return;
    const edgeKey = `${fromEv.effectId}\0${toEv.effectId}`;
    if (addedEdges.has(edgeKey)) return;
    addedEdges.add(edgeKey);
    inDegree.set(toEv, (inDegree.get(toEv) ?? 0) + 1);
    dependents.get(fromEv).push(toEv);
  }
  for (const ev of events) {
    if (!ev.effectId) continue;
    const ancestors = ancestorsOf(ev.effectId);
    for (const ancId of ancestors) {
      const ancEv = byEffect.get(ancId);
      if (ancEv) addEdge(ancEv, ev);
    }
  }
  // R1: A direct count on a merge target supersedes counts on absorbed aliases
  // that existed at or before the merge, both with and without transfers.
  const countsByItemArea = new Map();
  for (const ev of events) {
    if (ev.kind !== 'count') continue;
    const key = inventoryCountKey(ev.itemId, ev.area);
    const list = countsByItemArea.get(key) ?? [];
    list.push(ev);
    countsByItemArea.set(key, list);
  }
  for (const ev of events) {
    if (ev.kind !== 'count') continue;
    const hops = ancestorMergeHops(merges, items, ev.itemId);
    if (!hops.length) continue;
    const evAncestors = ev.effectId ? ancestorsOf(ev.effectId) : new Set();
    for (const hop of hops) {
      const mergeMarker = effects[hop.effectId];
      // Skip seeded merges: a v4 seed already projected the winning counts and
      // does not retain merge timestamps, so post-merge counts on absorbed
      // aliases must keep their recorded timestamps after reseeding.
      if (!mergeMarker || mergeMarker.version === 3) continue;
      const mergeEpoch = parseInstant(mergeMarker.command?.data?.at);
      if (ev.epoch > mergeEpoch) continue;
      const targetCounts = countsByItemArea.get(inventoryCountKey(hop.intoId, ev.area)) ?? [];
      let latestTarget = null;
      for (const targetEv of targetCounts) {
        if (targetEv === ev) continue;
        if (targetEv.effectId && evAncestors.has(targetEv.effectId)) continue;
        if (targetEv.epoch > mergeEpoch) continue;
        if (!latestTarget || compareEvents(targetEv, latestTarget) > 0) latestTarget = targetEv;
      }
      if (latestTarget) addEdge(ev, latestTarget);
    }
  }

  const ready = events.filter(ev => inDegree.get(ev) === 0).sort(compareEvents);
  const ordered = [];
  const emitted = new Set();
  while (ready.length) {
    const next = ready.shift();
    ordered.push(next);
    emitted.add(next);
    let added = false;
    for (const dep of dependents.get(next) ?? []) {
      const remaining = (inDegree.get(dep) ?? 1) - 1;
      inDegree.set(dep, remaining);
      if (remaining === 0) {
        ready.push(dep);
        added = true;
      }
    }
    if (added) ready.sort(compareEvents);
  }
  if (ordered.length < events.length) {
    const rest = events.filter(ev => !emitted.has(ev)).sort(compareEvents);
    ordered.push(...rest);
  }
  return ordered;
}

/** Return the suffix of a sorted timeline starting at the latest clean all-area
 * physical recount barrier (every area physically counted without interleaved
 * transfers or estimated baselines). */
export function sliceInventorySinceBarrier(timeline) {
  const lastCountIdx = Object.fromEntries(inventoryAreas.map(area => [area, -1]));
  let barrierIdx = -1;
  for (let idx = 0; idx < timeline.length; idx++) {
    const ev = timeline[idx];
    if (ev.kind === 'transfer' || ev.estimated) {
      for (const area of inventoryAreas) lastCountIdx[area] = -1;
    } else {
      lastCountIdx[ev.area] = idx;
      if (inventoryAreas.every(area => lastCountIdx[area] !== -1)) {
        barrierIdx = Math.min(...inventoryAreas.map(area => lastCountIdx[area]));
      }
    }
  }
  return barrierIdx === -1 ? timeline : timeline.slice(barrierIdx);
}

/** Return the winning count record for a canonical item and area using the
 * exact causal/timestamp timeline so the first transfer never shifts stock. */
export function selectWinningCount(state, canonicalId, mergedIds, area) {
  const groupIds = [canonicalId, ...mergedIds];
  const timeline = buildInventoryTimeline(state, collectInventoryObservations(state, groupIds), []);
  let winner = null;
  for (const ev of timeline) {
    if (ev.kind === 'count' && ev.area === area) winner = ev;
  }
  if (!winner) return null;
  return {
    itemId: winner.itemId,
    entry: {quantity: winner.quantity, effectId: winner.effectId},
    estimated: winner.estimated === true
  };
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
      effectId: entry.effectId,
      ...(entry.estimated === true ? {estimated: true} : {})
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

/** Return true if any causal transfer already exists in an item's canonical group. */
export function hasCausalInventoryTransfer(state, itemId, mergesOverride = null, isCausalEffect = null) {
  const {groupIds} = resolveInventoryGroup(state, itemId, mergesOverride);
  const groupSet = new Set(groupIds);
  for (const tx of Object.values(state[inventoryTransfers] ?? {})) {
    if (!tx || !groupSet.has(tx.itemId)) continue;
    if (isCausalEffect && !isCausalEffect(tx.effectId)) continue;
    return true;
  }
  return false;
}

/** Return the maximum timestamp epoch among all causal observations and
 * transfers in an item's canonical group (or -Infinity if none). */
export function latestCausalInventoryEpoch(state, itemId, mergesOverride = null, isCausalEffect = null) {
  const {groupIds} = resolveInventoryGroup(state, itemId, mergesOverride);
  const groupSet = new Set(groupIds);
  let maxEpoch = Number.NEGATIVE_INFINITY;
  for (const obs of collectInventoryObservations(state, groupIds)) {
    if (isCausalEffect && !isCausalEffect(obs.effectId)) continue;
    if (obs.epoch > maxEpoch) maxEpoch = obs.epoch;
  }
  for (const tx of Object.values(state[inventoryTransfers] ?? {})) {
    if (!tx || !groupSet.has(tx.itemId)) continue;
    if (isCausalEffect && !isCausalEffect(tx.effectId)) continue;
    const epoch = parseInstant(tx.at);
    if (epoch > maxEpoch) maxEpoch = epoch;
  }
  return maxEpoch;
}

export function projectInventory(state) {
  const items = state[inventoryItems] ?? {};
  const merges = state[inventoryMerges] ?? {};
  const observations = state[inventoryObservations] ?? {};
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
        const timeline = buildInventoryTimeline(state, collectInventoryObservations(state, groupIds), []);
        const latestByArea = {};
        for (const ev of timeline) {
          if (ev.kind === 'count') latestByArea[ev.area] = ev;
        }
        const estimatedAreas = [];
        const counts = Object.fromEntries(inventoryAreas.flatMap(area => {
          const win = latestByArea[area];
          if (!win) return [];
          if (win.estimated === true || observations[win.effectId]?.estimated === true) estimatedAreas.push(area);
          return [[area, win.quantity]];
        }));
        return {
          id,
          name: item.name,
          counts,
          ...(estimatedAreas.length ? {estimatedAreas} : {}),
          ...(mergedIds.length ? {mergedIds} : {})
        };
      }

      const events = buildInventoryTimeline(state, collectInventoryObservations(state, groupIds), groupTransfers);
      const transfersSinceRecount = sliceInventorySinceBarrier(events).filter(ev => ev.kind === 'transfer').length;

      const balances = {};
      const countedAreas = new Set();
      const transfers = [];
      let openReconciliations = [];
      for (const event of events) {
        if (event.kind === 'count') {
          balances[event.area] = event.quantity;
          if (!event.estimated) {
            countedAreas.add(event.area);
            openReconciliations = openReconciliations.filter(r => r.fromArea !== event.area);
          }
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
      const estimatedAreas = inventoryAreas.filter(area => balances[area] !== undefined && !countedAreas.has(area));
      return {
        id,
        name: item.name,
        counts: projectedCounts,
        ...(estimatedAreas.length ? {estimatedAreas} : {}),
        ...(mergedIds.length ? {mergedIds} : {}),
        ...(transfers.length ? {transfers} : {}),
        ...(transfersSinceRecount ? {transfersSinceRecount} : {}),
        ...(openReconciliations.length ? {reconciliations: openReconciliations} : {})
      };
    });
}
