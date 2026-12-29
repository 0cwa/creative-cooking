import { LlmRequestError } from '@/llm/errors';
import type { ChefRunResult, LlmProvider } from '@/llm/types';
import { getLocalInferenceCapabilities } from './capabilities';
import {
  compileLocalChefRequest,
  runLocalChefSession
} from './localPipeline';
import { isLocalModelCached } from './modelCache';
import {
  ensureWebLlmEngine,
  resetWebLlmEngine,
  setWebLlmGenerating
} from './runtime';

export const webLlmProvider: LlmProvider = {
  id: 'webllm',
  name: 'Experimental local Chef',
  async run({
    model,
    systemPrompt,
    messages,
    tools,
    allergies = [],
    localState,
    signal,
    onTextDelta,
    onStatus
  }): Promise<ChefRunResult> {
    const capability = await getLocalInferenceCapabilities();
    if (!capability.available) {
      throw new LlmRequestError(capability.reasons.join(' '), { kind: 'model_unavailable' });
    }

    if (!(await isLocalModelCached(model))) {
      throw new LlmRequestError(
        'The local model is not downloaded on this device. Open Settings → Local models to download it before using local Chef.',
        { kind: 'model_unavailable' }
      );
    }

    if (signal?.aborted) {
      throw new LlmRequestError('The request was cancelled.', { kind: 'cancelled' });
    }

    const compiled = compileLocalChefRequest({
      state: localState,
      fallbackSystemPrompt: systemPrompt,
      messages
    });

    return runLocalChefSession({
      model,
      compiled,
      allergies,
      tools,
      signal,
      onTextDelta,
      onStatus,
      ensureEngine: ensureWebLlmEngine,
      resetEngine: resetWebLlmEngine,
      setGenerating: setWebLlmGenerating,
      isCached: isLocalModelCached
    });
  }
};
