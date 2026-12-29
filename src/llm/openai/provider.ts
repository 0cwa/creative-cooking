import { OPENAI_ENDPOINT } from '../endpoints.ts';
import { createOpenAiCompatibleProvider } from '@/llm/openaiCompatibleProvider';

export const openAiProvider = createOpenAiCompatibleProvider({
  id: 'openai',
  name: 'OpenAI',
  endpoint: OPENAI_ENDPOINT,
  headers: (apiKey) => ({
    Authorization: `Bearer ${apiKey}`
  })
});
