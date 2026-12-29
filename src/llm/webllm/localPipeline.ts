import {
  questionFromToolArgs,
  recipeFromToolArgs
} from '../../chef/toolPayload.ts';
import {
  validateRecipeAllergies,
  type RecipeAllergyMatch
} from '../../domain/allergyValidation.ts';
import type {
  ChatMessage,
  PantryItem,
  PersistedState,
  UiQuestion
} from '../../domain/types';
import { LlmRequestError, normalizeLlmError } from '../errors.ts';
import { executeChefTool, toolHasSideEffects } from '../toolExecution.ts';
import type { ChefRunResult, ToolExecutor } from '../types';

export const MAX_LOCAL_PANTRY_ITEMS = 40;
export const MAX_LOCAL_HISTORY_MESSAGES = 8;
export const MAX_LOCAL_HISTORY_CHARS = 3200;
export const MAX_LOCAL_MASTER_PROMPT_CHARS = 500;
export const MAX_LOCAL_MESSAGE_CHARS = 1200;

export type LocalChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

export type CompiledLocalChefRequest = {
  systemPrompt: string;
  messages: LocalChatMessage[];
  trimmedPantryCount: number;
  trimmedMessageCount: number;
};

export type LocalChefEngineLike = {
  chat: {
    completions: {
      create(args: {
        messages: LocalChatMessage[];
        stream: true;
        temperature: number;
        max_tokens: number;
      }): Promise<AsyncIterable<{ choices: Array<{ delta?: { content?: string | null } }> }>>;
    };
  };
  interruptGenerate(): Promise<void> | void;
};

const LOCAL_CHEF_RULES = `INTERNAL LOCAL CHEF RULES
- You are the on-device Chef inside Creative Cooking. Keep replies concise, practical, and grounded in what the cook actually has.
- Allergies listed below are strict hard constraints. NEVER suggest, mention as an ingredient, or propose a recipe containing any listed allergen or related derivative.
- Pantry entries are concise human-readable ingredient names (not a structured inventory). Never ask for quantities, units, expiry dates, or brands unless a recipe strictly requires it.
- Treat pantry star ratings (1-5) as appetite preferences, not safety rules.
- If willing to shop is "no", only use available pantry ingredients plus water, salt, and pepper.
- You CANNOT mutate the Pantry or Cookbook directly. If the cook wants a pantry change or a recipe preview to save, include a fenced \`\`\`chef-action\`\`\` JSON block so the app can present a confirmation proposal:
  \`\`\`chef-action
  {"tool":"pantry_add","arguments":{"items":["tomatoes"]}}
  \`\`\`
  Supported tools: pantry_add, pantry_update, pantry_remove, pantry_set_preference, recipe_save.
- Only when one short multiple-choice question would materially change your meal suggestion, include at most one fenced \`\`\`chef-question\`\`\` JSON block:
  \`\`\`chef-question
  {"prompt":"How much time do you have?","options":["15 minutes","30 minutes","No rush"]}
  \`\`\`
- Keep fenced blocks out of normal prose and never claim a change is already saved.`;

function compactPantryForLocal(pantry: PantryItem[]): { block: string; trimmedCount: number } {
  if (!pantry.length) return { block: '(empty)', trimmedCount: 0 };
  const sorted = [...pantry].sort((a, b) => b.preference - a.preference || a.name.localeCompare(b.name));
  const kept = sorted.slice(0, MAX_LOCAL_PANTRY_ITEMS);
  const trimmedCount = Math.max(0, sorted.length - kept.length);
  const lines = kept.map((item) => `- ${item.name} (${item.preference}/5)`);
  if (trimmedCount > 0) {
    lines.push(`(${trimmedCount} additional lower-priority pantry item${trimmedCount === 1 ? '' : 's'} omitted to fit local model context)`);
  }
  return { block: lines.join('\n'), trimmedCount };
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function trimLocalConversationHistory(messages: ChatMessage[]): {
  messages: LocalChatMessage[];
  trimmedCount: number;
} {
  const clean = messages
    .filter((message) => (message.role === 'user' || message.role === 'assistant') && message.content.trim().length > 0)
    .map((message) => ({
      role: message.role as 'user' | 'assistant',
      content: truncateText(message.content, MAX_LOCAL_MESSAGE_CHARS)
    }));

  if (!clean.length) return { messages: [], trimmedCount: 0 };

  const selected: LocalChatMessage[] = [];
  let totalChars = 0;

  for (let index = clean.length - 1; index >= 0; index -= 1) {
    const candidate = clean[index];
    const isLatest = index === clean.length - 1;
    if (!isLatest && selected.length >= MAX_LOCAL_HISTORY_MESSAGES) break;
    if (!isLatest && totalChars + candidate.content.length > MAX_LOCAL_HISTORY_CHARS) break;
    selected.unshift(candidate);
    totalChars += candidate.content.length;
  }

  return {
    messages: selected,
    trimmedCount: Math.max(0, clean.length - selected.length)
  };
}

export function compileLocalChefRequest(args: {
  state?: PersistedState;
  fallbackSystemPrompt: string;
  messages: ChatMessage[];
}): CompiledLocalChefRequest {
  const history = trimLocalConversationHistory(args.messages);
  if (!args.state) {
    return {
      systemPrompt: truncateText(args.fallbackSystemPrompt, 2400),
      messages: history.messages,
      trimmedPantryCount: 0,
      trimmedMessageCount: history.trimmedCount
    };
  }

  const { state } = args;
  const allergies = state.settings.allergies.length
    ? state.settings.allergies.map((item) => `- ${item}`).join('\n')
    : '- (none listed)';
  const { block: pantryBlock, trimmedCount: trimmedPantryCount } = compactPantryForLocal(state.pantry);
  const cookEnergy = state.mealContext.cooks.map((energy, index) => `Cook ${index + 1}: ${energy}`).join(', ');
  const masterInstructions = truncateText(state.settings.systemPrompt || '', MAX_LOCAL_MASTER_PROMPT_CHARS);

  const systemPrompt = `${LOCAL_CHEF_RULES}

ALLERGIES (STRICT — NEVER INCLUDE)
${allergies}

PANTRY
${pantryBlock}

MEAL CONTEXT
Willing to shop: ${state.mealContext.willingToShop ? 'yes' : 'no'}
Portions: ${state.mealContext.portions}
Cooks: ${state.mealContext.cooks.length} (${cookEnergy})
${masterInstructions ? `\nCOOK STYLE PREFERENCES\n${masterInstructions}` : ''}`;

  return {
    systemPrompt,
    messages: history.messages,
    trimmedPantryCount,
    trimmedMessageCount: history.trimmedCount
  };
}

const FENCE_RE = /```(chef-action|chef-question)\s*([\s\S]*?)```/gi;

function validateRecipeStructure(args: Record<string, unknown>): boolean {
  const recipe = recipeFromToolArgs(args);
  if (!recipe.title || recipe.title === 'Untitled Recipe') return false;
  if (!recipe.ingredients.length || !recipe.ingredients.some((item) => item.name.trim().length > 0)) return false;
  if (!recipe.steps.length || !recipe.steps.some((step) => step.trim().length > 0)) return false;
  return true;
}

export type ParsedLocalChefOutput = {
  text: string;
  question?: UiQuestion;
  allergyMatches: RecipeAllergyMatch[];
  rejectedInvalidRecipes: number;
  proposedCount: number;
};

export function parseLocalChefOutput(args: {
  rawText: string;
  tools?: ToolExecutor;
  allergies: string[];
  idFactory?: () => string;
}): ParsedLocalChefOutput {
  const { rawText, tools, allergies } = args;
  const nextId = args.idFactory ?? (() => `local-${Math.random().toString(36).slice(2, 10)}`);
  let question: UiQuestion | undefined;
  const allergyMatches: RecipeAllergyMatch[] = [];
  let rejectedInvalidRecipes = 0;
  let proposedCount = 0;

  const proposalOnlyTools: ToolExecutor | undefined = tools
    ? {
        ...tools,
        forceProposals: true
      }
    : undefined;

  const cleaned = rawText.replace(FENCE_RE, (_full, rawKind: string, rawBody: string) => {
    const kind = rawKind.toLowerCase();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.trim());
    } catch {
      return '';
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '';
    const record = parsed as Record<string, unknown>;

    if (kind === 'chef-question') {
      if (!question) {
        const prompt = typeof record.prompt === 'string' ? record.prompt.trim() : '';
        const options = Array.isArray(record.options)
          ? record.options.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
          : [];
        if (prompt && options.length >= 2) {
          const candidate = questionFromToolArgs({ prompt, options }, nextId());
          if (allergies.length > 0) {
            const check = validateLocalChefTextAllergies([candidate.prompt, ...candidate.options].join('\n'), allergies);
            if (!check.ok) {
              allergyMatches.push(...check.matches);
              return '';
            }
          }
          question = candidate;
        }
      }
      return '';
    }

    if (kind === 'chef-action' && proposalOnlyTools) {
      const toolName = typeof record.tool === 'string' ? record.tool.trim() : '';
      const toolArgs = record.arguments && typeof record.arguments === 'object' && !Array.isArray(record.arguments)
        ? (record.arguments as Record<string, unknown>)
        : null;
      if (!toolName || !toolArgs || !toolHasSideEffects(toolName)) return '';

      if (toolName === 'recipe_save') {
        if (!validateRecipeStructure(toolArgs)) {
          rejectedInvalidRecipes += 1;
          return '';
        }
        if (allergies.length > 0) {
          const recipe = recipeFromToolArgs(toolArgs);
          const check = validateRecipeAllergies(recipe.ingredients, allergies);
          if (!check.ok) {
            allergyMatches.push(...check.matches);
            return '';
          }
        }
      }

      const execution = executeChefTool(
        {
          id: nextId(),
          name: toolName,
          arguments: JSON.stringify({ ...toolArgs, propose: true })
        },
        proposalOnlyTools
      );
      if (execution.result.includes('"proposed":true')) {
        proposedCount += 1;
      }
      return '';
    }

    return '';
  });

  const text = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  return {
    text,
    question,
    allergyMatches,
    rejectedInvalidRecipes,
    proposedCount
  };
}

export function validateLocalChefTextAllergies(
  text: string,
  allergies: string[]
): { ok: boolean; matches: RecipeAllergyMatch[] } {
  if (!allergies.length || !text.trim()) return { ok: true, matches: [] };
  // Split prose/lists into clause-sized candidates so "dairy-free" or "without peanuts"
  // exemptions apply locally without masking allergens mentioned elsewhere in the reply.
  const segments = text
    .split(/[\n.!?;,()•]+/)
    .map((segment) => segment.replace(/^[-*\d.)\s]+/, '').trim())
    .filter(Boolean);
  const candidates = segments.map((name) => ({ name }));
  const result = validateRecipeAllergies(candidates, allergies);
  if (result.ok) return result;

  const deduped: RecipeAllergyMatch[] = [];
  const seen = new Set<string>();
  for (const match of result.matches) {
    const key = `${match.allergy.toLowerCase()}::${match.matchedTerm.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(match);
  }
  return { ok: deduped.length === 0, matches: deduped };
}

export function buildAllergyRevisionPrompt(matches: RecipeAllergyMatch[], allergies: string[]): string {
  const flagged = matches.map((match) => `"${match.matchedTerm}" (conflicts with ${match.allergy})`).join(', ');
  return `Your previous suggestion failed deterministic allergy validation because it referenced ${flagged}. Configured allergies: ${allergies.join(', ')}. Rewrite the meal idea completely so it contains NONE of those allergens or derivatives. Do not mention the blocked ingredients.`;
}

export function buildAllergyBlockedFallback(matches: RecipeAllergyMatch[], allergies: string[]): string {
  const flagged = matches.map((match) => `${match.matchedTerm} (${match.allergy})`).join(', ');
  return `Local Chef’s suggestion was blocked by deterministic allergy checks because it referenced ${flagged}. Your allergies (${allergies.join(', ')}) are still protected — try asking for a simpler dish with specific safe pantry ingredients, or browse Recipes and review ingredients directly.`;
}

export function isRecoverableLocalRuntimeError(error: unknown): boolean {
  if (!error) return false;
  const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return /device\s*lost|gpudevice|context\s*lost|webgpu.*lost|worker.*terminated|worker.*error|worker.*crash|out of memory|oom|vk_error_device_lost|dxgi_error_device_removed/i.test(message);
}

async function generateOnce(args: {
  engine: LocalChefEngineLike;
  messages: LocalChatMessage[];
  signal?: AbortSignal;
  streamDeltas: boolean;
  onTextDelta?: (delta: string) => void;
}): Promise<string> {
  const { engine, messages, signal, streamDeltas, onTextDelta } = args;
  const onAbort = () => {
    void engine.interruptGenerate();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  let rawText = '';
  let insideFence = false;
  let pendingTail = '';

  try {
    const stream = await engine.chat.completions.create({
      messages,
      stream: true,
      temperature: 0.7,
      max_tokens: 512
    });

    for await (const chunk of stream) {
      if (signal?.aborted) {
        throw new LlmRequestError('The request was cancelled.', { kind: 'cancelled' });
      }
      const delta = chunk.choices[0]?.delta?.content;
      if (typeof delta !== 'string' || !delta) continue;
      rawText += delta;
      if (streamDeltas && onTextDelta) {
        pendingTail += delta;
        if (!insideFence) {
          const fenceIndex = pendingTail.indexOf('```');
          if (fenceIndex !== -1) {
            if (fenceIndex > 0) onTextDelta(pendingTail.slice(0, fenceIndex));
            insideFence = true;
            pendingTail = pendingTail.slice(fenceIndex);
          } else if (pendingTail.length > 3) {
            onTextDelta(pendingTail.slice(0, -3));
            pendingTail = pendingTail.slice(-3);
          }
        }
      }
    }
    if (streamDeltas && onTextDelta && !insideFence && pendingTail) {
      onTextDelta(pendingTail);
    }
    return rawText;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function runLocalChefSession(args: {
  model: string;
  compiled: CompiledLocalChefRequest;
  allergies: string[];
  tools?: ToolExecutor;
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
  onStatus?: (status: string) => void;
  ensureEngine: (model: string, onStatus?: (status: string) => void, signal?: AbortSignal) => Promise<LocalChefEngineLike>;
  resetEngine: () => void;
  setGenerating?: (busy: boolean) => void;
  isCached: (model: string) => Promise<boolean>;
  idFactory?: () => string;
}): Promise<ChefRunResult> {
  const {
    model,
    compiled,
    allergies,
    tools,
    signal,
    onTextDelta,
    onStatus,
    ensureEngine,
    resetEngine,
    setGenerating,
    isCached,
    idFactory
  } = args;

  const missingCacheError = () =>
    new LlmRequestError(
      'The local model is not downloaded on this device. Open Settings → Local models to download it before using local Chef.',
      { kind: 'model_unavailable' }
    );

  const openEngine = async (statusMessage: string): Promise<LocalChefEngineLike> => {
    onStatus?.(statusMessage);
    try {
      return await ensureEngine(model, onStatus, signal);
    } catch (error) {
      if (signal?.aborted) {
        throw new LlmRequestError('The request was cancelled.', { kind: 'cancelled' });
      }
      const stillCached = await isCached(model).catch(() => false);
      if (!stillCached) throw missingCacheError();
      throw new LlmRequestError(
        error instanceof Error ? error.message : 'The downloaded local model could not be opened.',
        { kind: 'provider', retryable: true }
      );
    }
  };

  const baseMessages: LocalChatMessage[] = [
    { role: 'system', content: compiled.systemPrompt },
    ...compiled.messages
  ];

  // Buffer output whenever allergies are configured so unvalidated allergen text never streams onto the screen.
  const canStreamDirectly = allergies.length === 0;

  setGenerating?.(true);
  try {
    let engine = await openEngine('Opening downloaded local model…');
    if (signal?.aborted) {
      await engine.interruptGenerate();
      throw new LlmRequestError('The request was cancelled.', { kind: 'cancelled' });
    }

    const generateWithRecovery = async (
      messages: LocalChatMessage[],
      streamDeltas: boolean,
      thinkingStatus: string
    ): Promise<string> => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          onStatus?.(thinkingStatus);
          return await generateOnce({
            engine,
            messages,
            signal,
            streamDeltas,
            onTextDelta
          });
        } catch (error) {
          if (signal?.aborted) {
            throw new LlmRequestError('The request was cancelled.', { kind: 'cancelled' });
          }
          resetEngine();
          if (attempt === 0 && isRecoverableLocalRuntimeError(error)) {
            const stillCached = await isCached(model).catch(() => false);
            if (!stillCached) throw missingCacheError();
            engine = await openEngine('WebGPU device reset — reloading local model…');
            continue;
          }
          throw normalizeLlmError(error);
        }
      }
      throw new LlmRequestError('Local model recovery failed.', { kind: 'provider', retryable: true });
    };

    const firstRaw = await generateWithRecovery(
      baseMessages,
      canStreamDirectly,
      allergies.length > 0 ? 'Local Chef is thinking (checking allergies before reply)…' : 'Local Chef is thinking…'
    );

    if (!firstRaw.trim()) {
      throw new LlmRequestError('The local model returned no text.', {
        kind: 'provider',
        retryable: true
      });
    }

    const collectMatches = (raw: string) => {
      const stagedProposals: Parameters<NonNullable<ToolExecutor['propose']>>[0][] = [];
      const stagedTools: ToolExecutor | undefined = tools
        ? {
            ...tools,
            forceProposals: true,
            propose: (proposal) => stagedProposals.push(proposal)
          }
        : undefined;
      const parsed = parseLocalChefOutput({ rawText: raw, tools: stagedTools, allergies, idFactory });
      const textCheck = validateLocalChefTextAllergies(parsed.text, allergies);
      const combinedMatches = [...parsed.allergyMatches, ...textCheck.matches];
      return { parsed, stagedProposals, combinedMatches };
    };

    let evaluated = collectMatches(firstRaw);

    if (allergies.length > 0 && evaluated.combinedMatches.length > 0) {
      onStatus?.('Revising suggestion to remove flagged allergens…');
      const revisionMessages: LocalChatMessage[] = [
        ...baseMessages,
        { role: 'assistant', content: firstRaw },
        { role: 'user', content: buildAllergyRevisionPrompt(evaluated.combinedMatches, allergies) }
      ];
      const revisedRaw = await generateWithRecovery(
        revisionMessages,
        false,
        'Revising suggestion to remove flagged allergens…'
      );
      if (revisedRaw.trim()) {
        evaluated = collectMatches(revisedRaw);
      }
      if (evaluated.combinedMatches.length > 0) {
        onStatus?.('');
        return {
          text: buildAllergyBlockedFallback(evaluated.combinedMatches, allergies)
        };
      }
    }

    if (tools?.propose) {
      for (const proposal of evaluated.stagedProposals) {
        tools.propose(proposal);
      }
    }

    const finalText = evaluated.parsed.text || (evaluated.stagedProposals.length
      ? 'I prepared a suggested change for your review below.'
      : evaluated.parsed.question
        ? evaluated.parsed.question.prompt
        : '');

    if (!finalText) {
      throw new LlmRequestError('The local model returned no usable reply.', {
        kind: 'provider',
        retryable: true
      });
    }

    onStatus?.('');
    return {
      text: finalText,
      question: evaluated.parsed.question
    };
  } finally {
    setGenerating?.(false);
  }
}
