// Optional LLM layer. Two narrow jobs only:
//   chooseIntent: pick ONE of a few pre-filtered options (constrained JSON enum)
//   phrase:       rewrite a factual answer more naturally, using only given facts
// If no adapter is available, the chat works with rules + templates.

export interface IntentOption { id: string; description: string; }

export interface LLMAdapter {
  readonly name: 'chrome' | 'webllm';
  chooseIntent(question: string, options: IntentOption[]): Promise<string | null>;
  phrase(question: string, facts: string): Promise<string>;
}

export const SYSTEM_PROMPT =
  'You help users explore an anatomical flatmap of neuron populations. ' +
  'Use only the facts you are given. Never invent anatomy, neurons or numbers.';

export function choiceSchema(ids: string[]) {
  return {
    type: 'object',
    properties: { intent: { type: 'string', enum: [...ids, 'none'] } },
    required: ['intent'],
    additionalProperties: false,
  };
}

export function choicePrompt(question: string, options: IntentOption[]): string {
  return `Question: "${question}"\nWhich option answers it best?\n` +
    options.map((o) => `- ${o.id}: ${o.description}`).join('\n') +
    `\nAnswer with JSON {"intent": "<id>"} or {"intent": "none"}.`;
}

export function phrasePrompt(question: string, facts: string): string {
  return `Question: "${question}"\nFacts:\n${facts}\n\nWrite a short, friendly answer (max 3 sentences) using only these facts. Keep all names exactly as written.`;
}

export function parseChoice(text: string, ids: string[]): string | null {
  try {
    const v = JSON.parse(text)?.intent;
    return ids.includes(v) ? v : null;
  } catch {
    return null;
  }
}
