export const inventoryAreas = /** @type {const} */ (['pantry', 'garage']);

export function isInventoryArea(area) {
  return inventoryAreas.includes(area);
}

export function parseInventoryQuantity(text) {
  if (!/^\d+$/.test(text.trim())) return null;
  const quantity = Number(text);
  return Number.isSafeInteger(quantity) ? quantity : null;
}
