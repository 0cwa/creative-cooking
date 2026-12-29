export type IngredientPreference = 1 | 2 | 3 | 4 | 5;

export const PROVIDER_IDS = ['openrouter', 'openai', 'anthropic', 'gemini', 'mistral', 'webllm'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const DICTATION_ENGINES = ['browser', 'whisper'] as const;
export type DictationEngine = (typeof DICTATION_ENGINES)[number];

export const THEME_PREFERENCES = ['system', 'light', 'dark'] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];

export function isDictationEngine(value: unknown): value is DictationEngine {
  return typeof value === 'string' && (DICTATION_ENGINES as readonly string[]).includes(value);
}

export function isProviderId(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDER_IDS as readonly string[]).includes(value);
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === 'string' && (THEME_PREFERENCES as readonly string[]).includes(value);
}

export type PantryItem = {
  id: string;
  name: string;
  preference: IngredientPreference;
  createdAt: string;
  updatedAt: string;
};

export type ShoppingList = {
  id: string;
  name: string;
  currentCycleId: string;
  createdAt: string | null;
  updatedAt: string | null;
  removedAt?: string;
};

export type ShoppingCycle = {
  id: string;
  listId: string;
  startedAt: string;
};

export type InventoryArea = 'pantry' | 'garage';

export type InventoryDestination = { itemId: string; area: InventoryArea };

export type InventoryTransferStatus = 'applied' | 'insufficient-stock';

export type InventoryTransfer = {
  id: string;
  itemId: string;
  fromArea: InventoryArea;
  toArea: InventoryArea;
  quantity: number;
  at: string;
  status: InventoryTransferStatus;
  available?: number;
};

export type InventoryReconciliation = {
  transferId: string;
  itemId: string;
  fromArea: InventoryArea;
  toArea: InventoryArea;
  requested: number;
  available: number;
  reason: 'insufficient-stock';
  at: string;
};

export type InventoryItem = {
  id: string;
  name: string;
  counts: Partial<Record<InventoryArea, number>>;
  recountedAt?: Partial<Record<InventoryArea, string>>;
  estimatedAreas?: InventoryArea[];
  mergedIds?: string[];
  transfers?: InventoryTransfer[];
  transfersSinceRecount?: number;
  reconciliations?: InventoryReconciliation[];
};

export type InventoryAcquisition = InventoryDestination & {
  shoppingItemId: string;
  quantity: number;
};

export type ShoppingItem = {
  id: string;
  listId: string;
  name: string;
  recipeId?: string;
  ingredientId?: string;
  inventory?: InventoryDestination;
  displayQuantity?: string;
  displayUnit?: string;
  purchaseCycleId: string;
  checked: boolean;
  purchasedCycleId?: string;
  createdAt: string | null;
  updatedAt: string | null;
  removedAt?: string;
};

export type ShoppingPurchase = {
  id: string;
  listId: string;
  purchaseCycleId: string;
  itemIds: string[];
  pantryItemIds: string[];
  acquisitions?: InventoryAcquisition[];
  purchasedAt: string;
};

export type ShoppingState = {
  lists: ShoppingList[];
  cycles: ShoppingCycle[];
  items: ShoppingItem[];
  purchases: ShoppingPurchase[];
};

export type RecipeIngredient = {
  id?: string;
  name: string;
  amount?: string;
  needsShopping?: boolean;
};

export type Recipe = {
  id: string;
  title: string;
  description?: string;
  portions: number;
  ingredients: RecipeIngredient[];
  steps: string[];
  /** Stable identities parallel to steps; absent in legacy records until normalized. */
  stepIds?: string[];
  notes?: string[];
  createdAt: string;
  updatedAt: string;
};

export type ChefToolProposalStatus = 'pending' | 'applied';

export type ChefToolProposal = {
  id: string;
  toolName: string;
  arguments: string;
  status: ChefToolProposalStatus;
};

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  proposals?: ChefToolProposal[];
};

export type ChatConversation = {
  id: string;
  title: string;
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
};

export type CookEnergy = 'low' | 'medium' | 'high';

export type MealContext = {
  willingToShop: boolean;
  portions: number;
  cooks: CookEnergy[];
};

export type AppSettings = {
  theme: ThemePreference;
  systemPrompt: string;
  allergies: string[];
  sendLocalTime: boolean;
  city: string;
  providerId: ProviderId;
  model: string;
  dictationEngine: DictationEngine;
};

export type PantryPreferenceMemory = Record<string, IngredientPreference>;

export type PersistedState = {
  pantry: PantryItem[];
  recipes: Recipe[];
  shopping: ShoppingState;
  inventory?: InventoryItem[];
  /** Ratings of Pantry items that were removed, keyed by lower-case name, so
   * buying the same ingredient again restores the household's rating. */
  rememberedPantryPreferences?: PantryPreferenceMemory;
  chatMessages: ChatMessage[];
  chatHistory: ChatConversation[];
  activeConversationId: string | null;
  mealContext: MealContext;
  settings: AppSettings;
};

export type UiQuestion = {
  id: string;
  prompt: string;
  options: string[];
};
