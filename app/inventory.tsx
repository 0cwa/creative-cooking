import { useState } from 'react';
import { Redirect, useRouter } from 'expo-router';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { Screen } from '@/components/Screen';
import { inventoryAreas, parseInventoryQuantity } from '@/domain/inventory.mjs';
import { normalizeIngredientName } from '@/domain/pantry';
import type { InventoryArea, InventoryItem } from '@/domain/types';
import { useAppState } from '@/state/AppState';
import { StyleSheet, themeColor } from '@/theme/StyleSheet';
import { useAppTheme } from '@/theme/theme';

type Editor = { kind: 'new' } | { kind: 'count' | 'need'; item: InventoryItem };

const areaName = { pantry: 'Pantry', garage: 'Garage' };

export default function InventoryScreen() {
  useAppTheme();
  const router = useRouter();
  const app = useAppState();
  const [area, setArea] = useState<InventoryArea>('pantry');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [quantity, setQuantity] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  if (process.env.EXPO_PUBLIC_HOUSEHOLD_INVENTORY_PILOT !== '1' && !app.inventory?.length) {
    return <Redirect href="/" />;
  }

  const items = [...(app.inventory ?? [])].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const activeListIds = new Set(app.shopping.lists.filter(list => !list.removedAt).map(list => list.id));
  const needs = new Set(app.shopping.items.flatMap(need => (
    !need.removedAt && activeListIds.has(need.listId) && need.inventory?.area === area
      ? [need.inventory.itemId] : []
  )));
  const purchases = [...app.shopping.purchases].sort((a, b) =>
    b.purchasedAt.localeCompare(a.purchasedAt) || a.id.localeCompare(b.id)
  ).flatMap(purchase => (purchase.acquisitions ?? []).filter(entry => entry.area === area).map(entry => ({
    ...entry, purchaseId: purchase.id, at: purchase.purchasedAt
  })));
  const canEdit = app.canEditSharedContent && app.localPersistenceStatus === 'saved';

  function open(next: Editor | null) {
    setError('');
    setEditor(next);
    setName('');
    setQuantity(next?.kind === 'count' ? String(next.item.counts[area] ?? '') : next?.kind === 'need' ? '1' : '');
  }

  function save() {
    if (!editor || !canEdit) return;
    const count = parseInventoryQuantity(quantity);
    if (count === null || (editor.kind === 'need' && count === 0)) {
      setError(editor.kind === 'need' ? 'Enter a positive whole number.' : 'Enter a whole number, including zero.');
      return;
    }
    if (editor.kind === 'new') {
      const itemName = normalizeIngredientName(name);
      if (!itemName) {
        setError('Enter an item name.');
        return;
      }
      if (items.some(item => item.name.toLocaleLowerCase() === itemName.toLocaleLowerCase())) {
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
                    : editor.kind === 'count' ? `Count ${editor.item.name}` : `Add recurring need for ${editor.item.name}`}
                </Text>
                {editor.kind === 'new' && <TextInput accessibilityLabel="Inventory item name" value={name}
                  onChangeText={setName} placeholder="Item name" placeholderTextColor={themeColor('#475569')} style={styles.input} />}
                <Text style={styles.muted}>{editor.kind === 'need' ? 'Quantity per shopping cycle' : 'Quantity on hand'}</Text>
                <TextInput accessibilityLabel="Inventory quantity" value={quantity} onChangeText={setQuantity}
                  keyboardType="number-pad" onSubmitEditing={save} style={[styles.input, styles.quantity]} />
                {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
                <View style={styles.actions}>
                  <Pressable accessibilityRole="button" disabled={!canEdit} onPress={save}
                    style={[styles.button, styles.primary, !canEdit && styles.disabled]}>
                    <Text style={styles.primaryText}>{editor.kind === 'need' ? 'Add to shopping' : 'Save count'}</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" onPress={() => open(null)} style={styles.button}>
                    <Text style={styles.buttonText}>Cancel</Text>
                  </Pressable>
                </View>
              </View>
            )}
            {items.map(item => (
              <View key={item.id} style={styles.row}>
                <Text style={styles.itemName}>{item.name}</Text>
                <Text style={styles.muted}>{item.counts[area] === undefined ? 'Uncounted' : `Counted ${item.counts[area]}`}</Text>
                <View style={styles.actions}>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Record count for ${item.name}`}
                    disabled={!canEdit} onPress={() => open({ kind: 'count', item })} style={[styles.button, !canEdit && styles.disabled]}>
                    <Text style={styles.buttonText}>Record count</Text>
                  </Pressable>
                  {needs.has(item.id)
                    ? <Pressable accessibilityRole="button" onPress={() => router.push('/shopping')} style={styles.button}>
                        <Text style={styles.buttonText}>Recurring need in Shopping</Text>
                      </Pressable>
                    : <Pressable accessibilityRole="button" accessibilityLabel={`Add recurring need for ${item.name}`}
                        disabled={!canEdit} onPress={() => open({ kind: 'need', item })} style={[styles.button, !canEdit && styles.disabled]}>
                        <Text style={styles.buttonText}>Add recurring need</Text>
                      </Pressable>}
                </View>
              </View>
            ))}
          </View>
          <View style={styles.section}>
            <Text accessibilityRole="header" style={styles.heading}>Purchase history</Text>
            {!purchases.length && <Text style={styles.muted}>Purchases for {areaName[area]} appear here when recorded in Shopping.</Text>}
            {purchases.map(entry => (
              <View key={JSON.stringify([entry.purchaseId, entry.shoppingItemId])} testID="inventory-acquisition" style={styles.receipt}>
                <Text style={styles.itemName}>{items.find(item => item.id === entry.itemId)?.name}</Text>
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
  input: { minHeight: 44, borderWidth: 1, borderColor: '#cbd5e1', borderRadius: 10, paddingHorizontal: 12, backgroundColor: '#ffffff', color: '#172033' },
  quantity: { width: 130 },
  row: { borderTopWidth: 1, borderTopColor: '#e2e8f0', paddingTop: 12, gap: 5 },
  receipt: { borderTopWidth: 1, borderTopColor: '#e2e8f0', paddingTop: 8, gap: 3 },
  itemName: { color: '#172033', fontSize: 16, fontWeight: '700' }
});
