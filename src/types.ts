export interface Settings {
  openrouterKey: string;
  model: string;
  referer: string;
  title: string;
  temperature: number;
  reasoningEffort: "low" | "medium" | "high";
}

// Per-project overrides for global settings. Any unset field inherits the global value.
export interface ProjectOverrides {
  model?: string;
  temperature?: number;
  reasoningEffort?: "low" | "medium" | "high";
}

export interface Project {
  id: string; // slug, also dir name
  name: string;
  identity: string; // system prompt describing the visual identity
  createdAt: string;
  spent: number; // total USD spent across all generate requests in this project
  requests: number; // number of generate requests made
  overrides: ProjectOverrides;
}

export interface ProjectDetail extends Project {
  icons: string[]; // single icon collection (uploaded refs + approved generations)
}

export interface GenerateBody {
  task: string;
  comment?: string;
  previousSvg?: string;
  refs?: string[]; // selected reference icon names; empty/undefined = use none
  refWeights?: Record<string, number>; // per-reference influence 1-100 (default 100)
  size?: number; // square viewBox size for the generated icon; default 64
  mode?: "mono" | "color"; // monochrome (currentColor) or full color; default "mono"
  model?: string; // per-request model override (else inherits project/global)
  prototype?: string; // optional hand-drawn shape sketch, PNG data URL
}

export interface Candidate {
  svg: string; // sanitized SVG markup
  raw: string; // raw model text (for debugging)
}

export const DEFAULT_SETTINGS: Settings = {
  openrouterKey: "",
  model: "openai/gpt-5.5",
  referer: "http://localhost:4317",
  title: "aico",
  temperature: 0.7,
  reasoningEffort: "medium",
};

// Merge global settings with a project's overrides (only defined override keys win).
export function resolveSettings(global: Settings, overrides?: ProjectOverrides): Settings {
  const o = overrides || {};
  return {
    ...global,
    ...(o.model && o.model.trim() ? { model: o.model.trim() } : {}),
    ...(typeof o.temperature === "number" ? { temperature: o.temperature } : {}),
    ...(o.reasoningEffort ? { reasoningEffort: o.reasoningEffort } : {}),
  };
}
