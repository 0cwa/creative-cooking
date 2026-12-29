import { useState } from 'react';
import { Redirect, useRouter } from 'expo-router';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Screen } from '@/components/Screen';
import { inventoryAreas, parseInventoryQuantity } from '@/domain/inventory.mjs';
import { INVENTORY_TRANSFER_RECOUNT_LIMIT, INVENTORY_TRANSFER_RECOUNT_WARNING } from '@/loro/domain/inventory.mjs';
import { normalizeIngredientName } from '@/domain/pantry';
import type { InventoryArea, InventoryItem } from '@/domain/types';
import { useAppState } from '@/state/AppState';
import { StyleSheet, themeColor } from '@/theme/StyleSheet';
import { useAppTheme } from '@/theme/theme';

type Editor =
  | { kind: 'new' }
  | { kind: 'count' | 'need' | 'transfer'; item: InventoryItem }
  | { kind: 'merge'; source: InventoryItem; target: InventoryItem };

const areaName = { pantry: 'Pantry', garage: 'Garage' };
const otherArea = (area: InventoryArea): InventoryArea => area === 'pantry' ? 'garage' : 'pantry';

function formatCount(value: number | undefined, estimated = false): string {
  return value === undefined ? 'Uncounted' : estimated ? `At least ${value}` : String(value);
}

function initialMergeCounts(source: InventoryItem, target: InventoryItem): Record<InventoryArea, string> {
  return {
    pantry: target.counts.pantry !== undefined && source.counts.pantry === undefined
      ? String(target.counts.pantry)
      : source.counts.pantry !== undefined && target.counts.pantry === undefined
        ? String(source.counts.pantry)
        : target.counts.pantry !== undefined && target.counts.pantry === source.counts.pantry
          ? String(target.counts.pantry)
          : '',
    garage: target.counts.garage !== undefined && source.counts.garage === undefined
      ? String(target.counts.garage)
      : source.counts.garage !== undefined && target.counts.garage === undefined
        ? String(source.counts.garage)
        : target.counts.garage !== undefined && target.counts.garage === source.counts.garage
          ? String(target.counts.garage)
          : ''
  };
}

export default function InventoryScreen() {
  useAppTheme();
  const router = useRouter();
  const app = useAppState();
  const [area, setArea] = useState<InventoryArea>('pantry');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [quantity, setQuantity] = useState('');
  const [mergeCounts, setMergeCounts] = useState<Record<InventoryArea, string>>({ pantry: '', garage: '' });
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const pilotEnabled = process.env.EXPO_PUBLIC_HOUSEHOLD_INVENTORY_PILOT === '1';
  if (!pilotEnabled && !app.inventory?.length) {
    return <Redirect href="/" />;
  }

  const items = [...(app.inventory ?? [])].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const canonicalById = new Map<string, InventoryItem>();
  for (const item of items) {
    canonicalById.set(item.id, item);
    for (const mergedId of item.mergedIds ?? []) canonicalById.set(mergedId, item);
  }
  const duplicateGroups = new Map<string, InventoryItem[]>();
  for (const item of items) {
    const key = normalizeIngredientName(item.name).toLowerCase();
    const list = duplicateGroups.get(key) ?? [];
    list.push(item);
    duplicateGroups.set(key, list);
  }
  const activeListIds = new Set(app.shopping.lists.filter(list => !list.removedAt).map(list => list.id));
  const needListByItemId = new Map<string, string>();
  for (const need of app.shopping.items) {
    if (need.removedAt || !activeListIds.has(need.listId) || need.inventory?.area !== area) continue;
    const canonical = canonicalById.get(need.inventory.itemId);
    const key = canonical?.id ?? need.inventory.itemId;
    if (!needListByItemId.has(key)) needListByItemId.set(key, need.listId);
  }
  const purchases = [...app.shopping.purchases].sort((a, b) =>
    b.purchasedAt.localeCompare(a.purchasedAt) || a.id.localeCompare(b.id)
  ).flatMap(purchase => (purchase.acquisitions ?? []).filter(entry => entry.area === area).map(entry => ({
    ...entry, purchaseId: purchase.id, at: purchase.purchasedAt
  })));
  const canEdit = pilotEnabled && app.canEditSharedContent && app.localPersistenceStatus === 'saved';

  function open(next: Editor | null) {
    setError('');
    setEditor(next);
    setName('');
    if (next?.kind === 'merge') {
      setMergeCounts(initialMergeCounts(next.source, next.target));
      setQuantity('');
      return;
    }
    setQuantity(next?.kind === 'count' ? String(next.item.counts[area] ?? '') : next?.kind === 'need' ? '1' : '');
  }

  function save() {
    if (!editor || !canEdit) return;
    if (editor.kind === 'merge') {
      const counts: Partial<Record<InventoryArea, number>> = {};
      for (const location of inventoryAreas) {
        const raw = mergeCounts[location].trim();
        const bothDiffer = editor.source.counts[location] !== undefined
          && editor.target.counts[location] !== undefined
          && editor.source.counts[location] !== editor.target.counts[location];
        if (!raw) {
          if (bothDiffer) {
            setError(`Enter a whole number for ${areaName[location]}.`);
            return;
          }
          continue;
        }
        const parsed = parseInventoryQuantity(raw);
        if (parsed === null) {
          setError(`Enter a whole number for ${areaName[location]}, including zero.`);
          return;
        }
        counts[location] = parsed;
      }
      app.mergeInventoryItems(editor.source.id, editor.target.id, counts);
      open(null);
      return;
    }
    const count = parseInventoryQuantity(quantity);
    if (count === null || ((editor.kind === 'need' || editor.kind === 'transfer') && count === 0)) {
      setError(editor.kind === 'need' || editor.kind === 'transfer' ? 'Enter a positive whole number.' : 'Enter a whole number, including zero.');
      return;
    }
    if (editor.kind === 'transfer') {
      if ((editor.item.transfersSinceRecount ?? 0) >= INVENTORY_TRANSFER_RECOUNT_LIMIT) {
        setError('Record fresh Pantry and Garage counts before moving more stock.');
        return;
      }
      const available = editor.item.counts[area];
      if (available === undefined || count > available) {
        setError(`Not enough counted stock in ${areaName[area]} (${available ?? 0} available).`);
        return;
      }
      app.transferInventoryStock(editor.item.id, area, otherArea(area), count);
      open(null);
      return;
    }
    if (editor.kind === 'new') {
      const itemName = normalizeIngredientName(name);
      if (!itemName) {
        setError('Enter an item name.');
        return;
      }
      if (items.some(item => normalizeIngredientName(item.name).toLowerCase() === itemName.toLowerCase())) {
        setError('Use Record count on the existing item.');
        return;
      }
      app.recordInventoryCount(null, itemName, area, count);
    } else if (editor.kind === 'count') {
      app.recordInventoryCount(editor.item.id, editor.item.name, area, count);
    } else {
      app.addInventoryNeed(editor.item.id, area, count);
    }
    open(null);
  }

  return (
    <Screen testID="inventory-screen">
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
        <View style={styles.content}>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>Inventory</Text>
            <Pressable accessibilityRole="button" onPress={() => router.replace('/')} style={styles.button}>
              <Text style={styles.buttonText}>Back to kitchen</Text>
            </Pressable>
          </View>
          <Text testID="inventory-save-status" accessibilityLiveRegion="polite" style={styles.muted}>
            {app.storageError ? `Local save failed. ${app.storageError}` : app.localPersistenceStatus === 'saving' ? 'Saving locally' : 'Saved locally'}
          </Text>
          {!pilotEnabled && (
            <Text testID="inventory-pilot-readonly" style={styles.muted}>
              Household inventory editing is disabled in this build. Saved counts and purchase history remain read-only.
            </Text>
          )}
          {app.storageError && <Pressable accessibilityRole="button" onPress={() => { void app.retryStorage(); }} style={styles.button}>
            <Text style={styles.buttonText}>Retry local storage</Text>
          </Pressable>}
          <View style={styles.actions}>
            {inventoryAreas.map(location => (
              <Pressable key={location} accessibilityRole="button" accessibilityState={{ selected: area === location }}
                onPress={() => { setArea(location); open(null); }} style={[styles.button, area === location && styles.primary]}>
                <Text style={area === location ? styles.primaryText : styles.buttonText}>{areaName[location]}</Text>
              </Pressable>
            ))}
          </View>
          <View style={styles.section}>
            <View style={styles.header}>
              <Text accessibilityRole="header" style={styles.heading}>Stock counts</Text>
              <Pressable accessibilityRole="button" disabled={!canEdit} onPress={() => open({ kind: 'new' })}
                style={[styles.button, !canEdit && styles.disabled]}>
                <Text style={styles.buttonText}>Add item</Text>
              </Pressable>
            </View>
            <Text style={styles.muted}>Counts show what you last counted. Record a new count after putting purchases away.</Text>
            {!items.length && !editor && <Text style={styles.muted}>Add an item to record your first count.</Text>}
            {editor && (
              <View style={styles.editor}>
                <Text accessibilityRole="header" style={styles.heading}>
                  {editor.kind === 'new' ? `Add item to ${areaName[area]}`
                    : editor.kind === 'count' ? `Count ${editor.item.name}`
                    : editor.kind === 'transfer' ? `Move ${editor.item.name} to ${areaName[otherArea(area)]}`
                    : editor.kind === 'merge' ? `Combine duplicate ${editor.target.name}`
                    : `Add recurring need for ${editor.item.name}`}
                </Text>
                {editor.kind === 'merge' ? (
                  <>
                    <Text style={styles.muted}>
                      Purchase history and recurring needs from both records stay linked to the combined item. Confirm the current count for each area.
                    </Text>
                    {inventoryAreas.map(location => (
                      <View key={location} style={styles.mergeField}>
                        <Text style={styles.muted}>
                          {areaName[location]} (records: {formatCount(editor.target.counts[location], editor.target.estimatedAreas?.includes(location))} and {formatCount(editor.source.counts[location], editor.source.estimatedAreas?.includes(location))})
                        </Text>
                        <TextInput
                          accessibilityLabel={`Combined ${areaName[location]} count`}
                          value={mergeCounts[location]}
                          onChangeText={value => setMergeCounts(current => ({ ...current, [location]: value }))}
                          keyboardType="number-pad"
                          placeholder="Uncounted"
                          placeholderTextColor={themeColor('#475569')}
                          style={[styles.input, styles.quantity]}
                        />
                      </View>
                    ))}
                  </>
                ) : (
                  <>
                    {editor.kind === 'new' && <TextInput accessibilityLabel="Inventory item name" value={name}
                      onChangeText={setName} placeholder="Item name" placeholderTextColor={themeColor('#475569')} style={styles.input} />}
                    <Text style={styles.muted}>
                      {editor.kind === 'need'
                        ? 'Quantity per shopping cycle'
                        : editor.kind === 'transfer'
                          ? `Quantity to move from ${areaName[area]} (${editor.item.counts[area] ?? 0} available)`
                          : 'Quantity on hand'}
                    </Text>
                    <TextInput accessibilityLabel="Inventory quantity" value={quantity} onChangeText={setQuantity}
                      keyboardType="number-pad" onSubmitEditing={save} style={[styles.input, styles.quantity]} />
                  </>
                )}
                {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
                <View style={styles.actions}>
                  <Pressable accessibilityRole="button" disabled={!canEdit} onPress={save}
                    style={[styles.button, styles.primary, !canEdit && styles.disabled]}>
                    <Text style={styles.primaryText}>
                      {editor.kind === 'need' ? 'Add to shopping'
                        : editor.kind === 'transfer' ? `Move to ${areaName[otherArea(area)]}`
                        : editor.kind === 'merge' ? 'Combine items'
                        : 'Save count'}
                    </Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" onPress={() => open(null)} style={styles.button}>
                    <Text style={styles.buttonText}>Cancel</Text>
                  </Pressable>
                </View>
              </View>
            )}
            {items.map(item => {
              const group = duplicateGroups.get(normalizeIngredientName(item.name).toLowerCase()) ?? [item];
              const isDuplicate = group.length > 1;
              const duplicateIndex = group.findIndex(entry => entry.id === item.id);
              const needListId = needListByItemId.get(item.id);
              return (
                <View key={item.id} style={styles.row}>
                  <Text style={styles.itemName}>{item.name}</Text>
                  <Text style={styles.muted}>
                    {item.counts[area] === undefined
                      ? 'Uncounted'
                      : item.estimatedAreas?.includes(area)
                        ? `At least ${item.counts[area]} (moved here; record count to confirm)`
                        : `Counted ${item.counts[area]}`}
                  </Text>
                  {isDuplicate && (
                    <Text style={styles.muted}>
                      Duplicate record {duplicateIndex + 1} of {group.length} · Pantry: {formatCount(item.counts.pantry, item.estimatedAreas?.includes('pantry'))} · Garage: {formatCount(item.counts.garage, item.estimatedAreas?.includes('garage'))}
                    </Text>
                  )}
                  {(item.reconciliations ?? []).filter(entry => entry.fromArea === area || entry.toArea === area).map(entry => (
                    <Text key={entry.transferId} testID="inventory-reconciliation" accessibilityRole="alert" style={styles.error}>
                      Transfer of {entry.requested} from {areaName[entry.fromArea]} to {areaName[entry.toArea]} could not be applied (only {entry.available} available). Record a fresh {areaName[entry.fromArea]} count to reconcile.
                    </Text>
                  ))}
                  {(item.transfersSinceRecount ?? 0) >= INVENTORY_TRANSFER_RECOUNT_LIMIT ? (
                    <Text testID="inventory-recount-required" style={styles.error}>
                      Record fresh Pantry and Garage counts before moving more stock ({INVENTORY_TRANSFER_RECOUNT_LIMIT} moves since last full recount).
                    </Text>
                  ) : (item.transfersSinceRecount ?? 0) >= INVENTORY_TRANSFER_RECOUNT_WARNING ? (
                    <Text testID="inventory-recount-warning" style={styles.muted}>
                      {INVENTORY_TRANSFER_RECOUNT_LIMIT - (item.transfersSinceRecount ?? 0)} moves remaining before a fresh Pantry and Garage recount is needed.
                    </Text>
                  ) : null}
                  <View style={styles.actions}>
                    <Pressable accessibilityRole="button" accessibilityLabel={`Record count for ${item.name}`}
                      disabled={!canEdit} onPress={() => open({ kind: 'count', item })} style={[styles.button, !canEdit && styles.disabled]}>
                      <Text style={styles.buttonText}>Record count</Text>
                    </Pressable>
                    {(item.counts[area] ?? 0) > 0 && (
                      <Pressable accessibilityRole="button" accessibilityLabel={`Move ${item.name} to ${areaName[otherArea(area)]}`}
                        disabled={!canEdit || (item.transfersSinceRecount ?? 0) >= INVENTORY_TRANSFER_RECOUNT_LIMIT}
                        onPress={() => open({ kind: 'transfer', item })}
                        style={[styles.button, (!canEdit || (item.transfersSinceRecount ?? 0) >= INVENTORY_TRANSFER_RECOUNT_LIMIT) && styles.disabled]}>
                        <Text style={styles.buttonText}>Move to {areaName[otherArea(area)]}</Text>
                      </Pressable>
                    )}
                    {needListId
                      ? <Pressable accessibilityRole="button"
                          onPress={() => router.push({ pathname: '/shopping', params: { listId: needListId } })} style={styles.button}>
                          <Text style={styles.buttonText}>Recurring need in Shopping</Text>
                        </Pressable>
                      : <Pressable accessibilityRole="button" accessibilityLabel={`Add recurring need for ${item.name}`}
                          disabled={!canEdit} onPress={() => open({ kind: 'need', item })} style={[styles.button, !canEdit && styles.disabled]}>
                          <Text style={styles.buttonText}>Add recurring need</Text>
                        </Pressable>}
                    {isDuplicate && duplicateIndex > 0 && (
                      <Pressable accessibilityRole="button" accessibilityLabel={`Combine duplicate ${item.name}`}
                        disabled={!canEdit} onPress={() => open({ kind: 'merge', source: item, target: group[0] })}
                        style={[styles.button, !canEdit && styles.disabled]}>
                        <Text style={styles.buttonText}>Combine duplicate</Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              );
            })}
          </View>
          <View style={styles.section}>
            <Text accessibilityRole="header" style={styles.heading}>Purchase history</Text>
            {!purchases.length && <Text style={styles.muted}>Purchases for {areaName[area]} appear here when recorded in Shopping.</Text>}
            {purchases.map(entry => (
              <View key={JSON.stringify([entry.purchaseId, entry.shoppingItemId])} testID="inventory-acquisition" style={styles.receipt}>
                <Text style={styles.itemName}>{canonicalById.get(entry.itemId)?.name}</Text>
                <Text style={styles.muted}>{entry.quantity} purchased · {new Date(entry.at).toLocaleString()}</Text>
              </View>
            ))}
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: 20 },
  content: { alignSelf: 'center', width: '100%', maxWidth: 720, gap: 12 },
  header: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  title: { color: '#172033', fontSize: 32, fontWeight: '800' },
  heading: { color: '#172033', fontSize: 19, fontWeight: '700' },
  button: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 12, backgroundColor: '#f1f5f9' },
  buttonText: { color: '#172033', fontWeight: '700' },
  primary: { backgroundColor: '#166534' },
  primaryText: { color: '#ffffff', fontWeight: '700' },
  disabled: { opacity: 0.55 },
  muted: { color: '#475569', fontSize: 14, lineHeight: 20 },
  error: { color: '#991b1b' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  section: { backgroundColor: '#ffffff', borderRadius: 14, borderWidth: 1, borderColor: '#e2e8f0', padding: 14, gap: 8, marginTop: 6 },
  editor: { padding: 12, backgroundColor: '#f1f5f9', gap: 8, borderRadius: 12 },
  mergeField: { gap: 4 },
  input: { minHeight: 44, borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 10, paddingHorizontal: 12, backgroundColor: '#ffffff', color: '#172033' },
  quantity: { width: 130 },
  row: { borderTopWidth: 1, borderTopColor: '#e2e8f0', paddingTop: 12, gap: 5 },
  receipt: { borderTopWidth: 1, borderTopColor: '#e2e8f0', paddingTop: 8, gap: 3 },
  itemName: { color: '#172033', fontSize: 16, fontWeight: '700' }
});
