import { OPENROUTER_ENDPOINT } from '../endpoints.ts';
import { createOpenAiCompatibleProvider } from '@/llm/openaiCompatibleProvider';

export const openRouterProvider = createOpenAiCompatibleProvider({
  id: 'openrouter',
  name: 'OpenRouter',
  endpoint: OPENROUTER_ENDPOINT,
  headers: (apiKey) => ({
    Authorization: `Bearer ${apiKey}`,
    'HTTP-Referer': 'https://0cwa.github.io/creative-cooking/',
    'X-Title': 'Creative Cooking'
  })
});
