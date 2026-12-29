import { MISTRAL_ENDPOINT } from '../endpoints.ts';
import { createOpenAiCompatibleProvider } from '@/llm/openaiCompatibleProvider';

export const mistralProvider = createOpenAiCompatibleProvider({
  id: 'mistral',
  name: 'Mistral',
  endpoint: MISTRAL_ENDPOINT,
  headers: (apiKey) => ({
    Authorization: `Bearer ${apiKey}`
  })
});
