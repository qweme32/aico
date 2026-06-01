// Curated preset models for the picker, enriched with live OpenRouter pricing.

export interface ModelPreset {
  id: string;
  label: string;
  speed: "fast" | "medium" | "slow";
}

export interface ModelInfo extends ModelPreset {
  priceIn: number | null; // USD per 1M input tokens
  priceOut: number | null; // USD per 1M output tokens
  vision: boolean;
  reasoning: boolean;
}

export const PRESETS: ModelPreset[] = [
  { id: "openai/gpt-5.5", label: "GPT-5.5", speed: "medium" },
  { id: "anthropic/claude-sonnet-4.6", label: "Claude Sonnet 4.6", speed: "medium" },
  { id: "anthropic/claude-haiku-4.5", label: "Claude Haiku 4.5", speed: "fast" },
  { id: "google/gemini-2.5-pro", label: "Gemini 2.5 Pro", speed: "medium" },
  { id: "google/gemini-2.5-flash", label: "Gemini 2.5 Flash", speed: "fast" },
  { id: "x-ai/grok-4.3", label: "Grok 4.3", speed: "slow" },
];

export const DEFAULT_MODEL = PRESETS[0]!.id; // gpt-5.5

let cache: { at: number; data: ModelInfo[] } | null = null;
const TTL = 60 * 60 * 1000; // 1h

export async function listModels(): Promise<ModelInfo[]> {
  if (cache && Date.now() - cache.at < TTL) return cache.data;

  const live: Record<string, any> = {};
  try {
    const res = await fetch("https://openrouter.ai/api/v1/models");
    if (res.ok) {
      const j: any = await res.json();
      for (const m of j.data ?? []) live[m.id] = m;
    }
  } catch {
    /* offline → fall back to preset metadata, null prices */
  }

  const data: ModelInfo[] = PRESETS.map((p) => {
    const m = live[p.id];
    const pr = m?.pricing;
    return {
      ...p,
      priceIn: pr ? +(parseFloat(pr.prompt) * 1e6).toFixed(2) : null,
      priceOut: pr ? +(parseFloat(pr.completion) * 1e6).toFixed(2) : null,
      vision: m ? (m.architecture?.input_modalities ?? []).includes("image") : true,
      reasoning: m ? (m.supported_parameters ?? []).includes("reasoning") : true,
    };
  });
  cache = { at: Date.now(), data };
  return data;
}
