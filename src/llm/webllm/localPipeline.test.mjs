import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_LOCAL_HISTORY_MESSAGES,
  MAX_LOCAL_PANTRY_ITEMS,
  compileLocalChefRequest,
  isRecoverableLocalRuntimeError,
  parseLocalChefOutput,
  runLocalChefSession,
  validateLocalChefTextAllergies
} from './localPipeline.ts';

function makeState(overrides = {}) {
  return {
    pantry: [],
    recipes: [],
    shopping: { lists: [], items: [], purchases: [] },
    chatMessages: [],
    chatHistory: [],
    activeConversationId: 'conv-1',
    mealContext: { willingToShop: false, portions: 2, cooks: ['medium'] },
    settings: {
      providerId: 'webllm',
      model: 'Llama-3.2-1B-Instruct-q4f16_1-MLC',
      allergies: [],
      systemPrompt: 'Keep dinners quick and cozy.',
      sendLocalTime: false,
      city: '',
      dictationEngine: 'browser'
    },
    ...overrides
  };
}

function makeMessage(id, role, content) {
  return { id, role, content, createdAt: '2026-03-01T12:00:00Z' };
}

function mockStream(chunks) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const content of chunks) {
        yield { choices: [{ delta: { content } }] };
      }
    }
  };
}

test('compileLocalChefRequest bounds pantry, master prompt, and history while keeping allergies intact', () => {
  const pantry = Array.from({ length: MAX_LOCAL_PANTRY_ITEMS + 12 }, (_, index) => ({
    id: `item-${index}`,
    name: `ingredient-${String(index).padStart(2, '0')}`,
    preference: index < 5 ? 5 : 2,
    createdAt: '2026-03-01T00:00:00Z'
  }));
  const messages = Array.from({ length: MAX_LOCAL_HISTORY_MESSAGES + 5 }, (_, index) =>
    makeMessage(`m-${index}`, index % 2 === 0 ? 'user' : 'assistant', `Turn ${index}: what should we cook tonight?`)
  );
  const state = makeState({
    pantry,
    settings: {
      ...makeState().settings,
      allergies: ['peanuts', 'shellfish'],
      systemPrompt: 'A'.repeat(900)
    }
  });

  const compiled = compileLocalChefRequest({
    state,
    fallbackSystemPrompt: 'fallback',
    messages
  });

  assert.equal(compiled.trimmedPantryCount, 12);
  assert.equal(compiled.trimmedMessageCount, 5);
  assert.equal(compiled.messages.length, MAX_LOCAL_HISTORY_MESSAGES);
  assert.match(compiled.systemPrompt, /- peanuts/);
  assert.match(compiled.systemPrompt, /- shellfish/);
  assert.match(compiled.systemPrompt, /ingredient-00 \(5\/5\)/);
  assert.match(compiled.systemPrompt, /12 additional lower-priority pantry items omitted/);
  assert.equal(compiled.messages.at(-1)?.content, `Turn ${MAX_LOCAL_HISTORY_MESSAGES + 4}: what should we cook tonight?`);
  assert.ok(!compiled.systemPrompt.includes('A'.repeat(600)));
});

test('parseLocalChefOutput routes actions as proposal-only, drops incomplete recipes, and extracts inline ask_user', () => {
  const proposals = [];
  let directCalls = 0;
  const tools = {
    addPantry() { directCalls += 1; },
    updatePantry() { directCalls += 1; return true; },
    removePantry() { directCalls += 1; return true; },
    setPantryPreference() { directCalls += 1; return true; },
    saveRecipe() { directCalls += 1; throw new Error('must not directly save'); },
    propose(proposal) { proposals.push(proposal); }
  };

  const rawText = `Here is a quick lentil soup idea.

\`\`\`chef-action
{"tool":"pantry_add","arguments":{"items":["red lentils"],"propose":false}}
\`\`\`

\`\`\`chef-action
{"tool":"recipe_save","arguments":{"title":"Broken Recipe","ingredients":[],"steps":[]}}
\`\`\`

\`\`\`chef-action
{"tool":"recipe_save","arguments":{"title":"Quick Lentil Soup","ingredients":[{"name":"red lentils","amount":"1 cup"}],"steps":["Simmer lentils until tender."]}}
\`\`\`

\`\`\`chef-question
{"prompt":"How much time do you have?","options":["15 minutes","30 minutes"]}
\`\`\``;

  const parsed = parseLocalChefOutput({
    rawText,
    tools,
    allergies: [],
    idFactory: () => 'id-1'
  });

  assert.equal(directCalls, 0);
  assert.equal(parsed.text, 'Here is a quick lentil soup idea.');
  assert.equal(parsed.rejectedInvalidRecipes, 1);
  assert.equal(parsed.proposedCount, 2);
  assert.deepEqual(proposals.map((item) => item.toolName), ['pantry_add', 'recipe_save']);
  assert.deepEqual(parsed.question, {
    id: 'id-1',
    prompt: 'How much time do you have?',
    options: ['15 minutes', '30 minutes']
  });
});

test('validateLocalChefTextAllergies catches direct, alias, and category allergens while honoring safe free-of phrasing', () => {
  const dairyCheck = validateLocalChefTextAllergies('Saute onions in butter and top with grated cheese.', ['dairy']);
  assert.equal(dairyCheck.ok, false);
  assert.ok(dairyCheck.matches.some((m) => m.matchedTerm === 'butter'));

  const peanutAlias = validateLocalChefTextAllergies('Whisk groundnut paste into warm broth.', ['peanut']);
  assert.equal(peanutAlias.ok, false);
  assert.equal(peanutAlias.matches[0]?.kind, 'alias');

  const safeFree = validateLocalChefTextAllergies('Serve with dairy-free yogurt and rice.', ['dairy']);
  assert.equal(safeFree.ok, true);
});

test('runLocalChefSession buffers allergy-checked replies, revises once when unsafe, and fails closed if still unsafe', async () => {
  const compiled = compileLocalChefRequest({
    state: makeState({ settings: { ...makeState().settings, allergies: ['dairy'] } }),
    fallbackSystemPrompt: 'fallback',
    messages: [makeMessage('u1', 'user', 'Make pasta for dinner')]
  });

  // Case 1: Unsafe pass 1 -> revised safely on pass 2; zero unsafe deltas streamed.
  const streamed = [];
  let callIndex = 0;
  const revisingEngine = {
    chat: {
      completions: {
        async create() {
          callIndex += 1;
          return mockStream(
            callIndex === 1
              ? ['Toss pasta with ', 'melted butter and parmesan.']
              : ['Toss pasta with olive oil, garlic, and roasted tomatoes.']
          );
        }
      }
    },
    interruptGenerate() {}
  };

  const revised = await runLocalChefSession({
    model: 'test-model',
    compiled,
    allergies: ['dairy'],
    onTextDelta: (delta) => streamed.push(delta),
    ensureEngine: async () => revisingEngine,
    resetEngine: () => {},
    isCached: async () => true
  });

  assert.equal(callIndex, 2);
  assert.deepEqual(streamed, []);
  assert.equal(revised.text, 'Toss pasta with olive oil, garlic, and roasted tomatoes.');

  // Case 2: Unsafe on both passes -> blocked with safe deterministic fallback and no unsafe proposals.
  const proposals = [];
  const persistentlyUnsafeEngine = {
    chat: {
      completions: {
        async create() {
          return mockStream([
            'Make creamy mac and cheese with butter.\n```chef-action\n{"tool":"recipe_save","arguments":{"title":"Butter Pasta","ingredients":[{"name":"butter"}],"steps":["Melt butter"]}}\n```'
          ]);
        }
      }
    },
    interruptGenerate() {}
  };

  const blocked = await runLocalChefSession({
    model: 'test-model',
    compiled,
    allergies: ['dairy'],
    tools: {
      addPantry() {},
      updatePantry() { return false; },
      removePantry() { return false; },
      setPantryPreference() { return false; },
      saveRecipe() { throw new Error('must not save'); },
      propose(p) { proposals.push(p); }
    },
    ensureEngine: async () => persistentlyUnsafeEngine,
    resetEngine: () => {},
    isCached: async () => true
  });

  assert.match(blocked.text, /blocked by deterministic allergy checks/i);
  assert.equal(proposals.length, 0);

  // Case 3: Safe prose but allergen inside chef-question options -> triggers revision and drops unsafe question.
  let questionCalls = 0;
  const questionEngine = {
    chat: {
      completions: {
        async create() {
          questionCalls += 1;
          return mockStream(
            questionCalls === 1
              ? ['Quick stir-fry?\n```chef-question\n{"prompt":"Pick a finish","options":["Melted butter","Olive oil"]}\n```']
              : ['Quick stir-fry?\n```chef-question\n{"prompt":"Pick a finish","options":["Olive oil","Toasted sesame oil"]}\n```']
          );
        }
      }
    },
    interruptGenerate() {}
  };
  const revisedQuestion = await runLocalChefSession({
    model: 'test-model',
    compiled,
    allergies: ['dairy'],
    ensureEngine: async () => questionEngine,
    resetEngine: () => {},
    isCached: async () => true
  });
  assert.equal(questionCalls, 2);
  assert.deepEqual(revisedQuestion.question?.options, ['Olive oil', 'Toasted sesame oil']);
});

test('runLocalChefSession recovers once from WebGPU device loss or worker crash', async () => {
  assert.equal(isRecoverableLocalRuntimeError(new Error('GPUDevice was lost (VK_ERROR_DEVICE_LOST)')), true);
  assert.equal(isRecoverableLocalRuntimeError(new Error('WebLLM worker crashed: out of memory')), true);
  assert.equal(isRecoverableLocalRuntimeError(new Error('Invalid JSON syntax')), false);

  const compiled = compileLocalChefRequest({
    state: makeState(),
    fallbackSystemPrompt: 'fallback',
    messages: [makeMessage('u1', 'user', 'Quick egg dinner?')]
  });

  let loads = 0;
  let resets = 0;
  const statuses = [];
  const generatingStates = [];

  const result = await runLocalChefSession({
    model: 'test-model',
    compiled,
    allergies: [],
    onStatus: (status) => statuses.push(status),
    setGenerating: (busy) => generatingStates.push(busy),
    resetEngine: () => { resets += 1; },
    isCached: async () => true,
    ensureEngine: async () => {
      loads += 1;
      return {
        chat: {
          completions: {
            async create() {
              if (loads === 1) throw new Error('GPUDevice lost during inference');
              return mockStream(['Make a quick ', 'herb omelet.']);
            }
          }
        },
        interruptGenerate() {}
      };
    }
  });

  assert.equal(loads, 2);
  assert.equal(resets, 1);
  assert.equal(result.text, 'Make a quick herb omelet.');
  assert.ok(statuses.some((s) => /WebGPU device reset/i.test(s)));
  assert.deepEqual(generatingStates, [true, false]);
});
