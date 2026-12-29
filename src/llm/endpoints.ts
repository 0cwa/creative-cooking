import type { ProviderId } from '../domain/types';

export const OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';
export const OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
export const MISTRAL_ENDPOINT = 'https://api.mistral.ai/v1/chat/completions';
export const ANTHROPIC_ENDPOINT = 'https://api.anthropic.com/v1/messages';

export function geminiEndpoint(model: string): string {
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
}

export function providerEndpoint(id: ProviderId, model: string): string | null {
  switch (id) {
    case 'openai': return OPENAI_ENDPOINT;
    case 'openrouter': return OPENROUTER_ENDPOINT;
    case 'mistral': return MISTRAL_ENDPOINT;
    case 'anthropic': return ANTHROPIC_ENDPOINT;
    case 'gemini': return geminiEndpoint(model);
    default: return null;
  }
}
