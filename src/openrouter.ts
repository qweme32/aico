import type { Candidate, GenerateBody, Settings } from "./types.ts";
import { concretizeColor, extractSvg, sanitizeSvg, svgToPngDataUrl } from "./svg.ts";
import { log as logger } from "./log.ts";

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions";

const SYSTEM_RULES = [
  "You are an expert vector-icon designer.",
  "You produce SVG icons that match the given visual identity and the reference icons exactly in style, stroke, grid, and proportion.",
  "",
  "OUTPUT RULES (strict):",
  "- Return EXACTLY ONE valid <svg>...</svg> element and NOTHING else. No markdown, no code fences, no explanation.",
  "- Do NOT set width/height attributes on the <svg>.",
  "- Keep it clean and optimized: simple paths, no embedded raster, no <script>, no external references.",
  "- Match the reference icons' visual language (filled vs stroked, corner radius, line weight, padding).",
].join("\n");

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | Array<Record<string, unknown>>;
}

export interface ReferenceIcon {
  name: string;
  svg: string;
}

export interface GenMeta {
  elapsedMs: number;
  cost?: number; // USD, from OpenRouter usage.cost
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface StreamEvent {
  type: "status" | "request" | "reasoning" | "content" | "done" | "error";
  message?: string;
  delta?: string;
  svg?: string;
  raw?: string;
  prompt?: string; // human-readable preview of what aico sends to the model
  meta?: GenMeta;
}

// Build a readable preview of the outgoing request so the user can see exactly
// what aico sends to the model (system prompt + each user message; images noted).
function previewMessages(messages: ChatMessage[]): string {
  const out: string[] = [];
  for (const m of messages) {
    const tag = m.role.toUpperCase();
    if (typeof m.content === "string") {
      out.push(`### ${tag}\n${m.content}`);
    } else {
      const lines: string[] = [];
      for (const part of m.content) {
        if (part.type === "text") lines.push(String(part.text ?? ""));
        else if (part.type === "image_url") lines.push("[image: PNG preview attached]");
      }
      out.push(`### ${tag}\n${lines.join("\n")}`);
    }
  }
  return out.join("\n\n");
}

function clampWeight(w: unknown): number {
  const n = typeof w === "number" && Number.isFinite(w) ? Math.round(w) : 100;
  return Math.min(100, Math.max(1, n));
}

function buildMessages(
  settings: Settings,
  identity: string,
  references: ReferenceIcon[],
  body: GenerateBody,
): ChatMessage[] {
  const messages: ChatMessage[] = [];

  const size = body.size && body.size > 0 ? Math.round(body.size) : 64;
  const canvas = [
    "CANVAS:",
    `- Use EXACTLY this square viewBox: "0 0 ${size} ${size}".`,
    `- Design on the ${size}×${size} grid for detail and breathing room.`,
    "- Reference icons may use a different/smaller canvas — match their STYLE, but " +
      `re-scale proportions to the ${size}×${size} grid. Do not copy their raw coordinates.`,
  ].join("\n");

  const mono = body.mode !== "color"; // default: monochrome
  const colorRule = mono
    ? "COLOR:\n- MONOCHROME icon. Use `currentColor` for every fill/stroke so it inherits the theme color. Exactly ONE color, no gradients."
    : "COLOR:\n- Use colors appropriate to the subject. Multiple solid colors are allowed; avoid gradients unless the references use them.";

  const parts = [SYSTEM_RULES, canvas, colorRule];
  if (identity.trim()) parts.push(`VISUAL IDENTITY:\n${identity.trim()}`);
  messages.push({ role: "system", content: parts.join("\n\n") });

  const refs = references;
  if (refs.length) {
    const parts: Array<Record<string, unknown>> = [
      {
        type: "text",
        text:
          `Below are ${refs.length} existing icon(s) FROM THE USER'S COLLECTION. They likely depict ` +
          "COMPLETELY DIFFERENT things than what is requested (e.g. a flag, a chat bubble) — that is " +
          "expected. Do NOT copy, trace, or transform them into the new icon. Study ONLY their shared " +
          "visual LANGUAGE — stroke vs fill, line weight, corner radius, grid & proportion, padding, " +
          "level of detail — and apply that same style to the brand-new icon requested at the end. " +
          "Each icon is its SVG source + a rendered preview, with an INFLUENCE weight (1-100%): weight " +
          "high-influence icons more when judging the style, treat low ones as looser inspiration.",
      },
    ];
    for (const ref of refs) {
      const weight = clampWeight(body.refWeights?.[ref.name]);
      // Iconify refs use `currentColor`, which confuses the model as a literal
      // string. For monochrome generation, feed concrete white instead.
      const refText = mono ? concretizeColor(ref.svg, "#ffffff") : ref.svg;
      parts.push({ type: "text", text: `Icon "${ref.name}" (influence ${weight}%):\n${refText}` });
      try {
        parts.push({ type: "image_url", image_url: { url: svgToPngDataUrl(ref.svg) } });
      } catch {
        /* rendering optional */
      }
    }
    messages.push({ role: "user", content: parts });
  }

  if (body.prototype) {
    messages.push({
      role: "user",
      content: [
        {
          type: "text",
          text:
            "USER PROTOTYPE (LOOSE HINT ONLY): a quick hand-drawn doodle that conveys the rough CONCEPT / " +
            "general idea the user has in mind — nothing more. It is NOT a target to reproduce.\n" +
            "STRICT RULES for the prototype:\n" +
            "- Do NOT copy its exact shape, position, placement, size, proportions, rotation, or composition.\n" +
            "- It must NOT override the collection STYLE or the reference icons. Style and consistency win every time.\n" +
            "- If the sketch conflicts with the collection's style/grid/conventions, IGNORE the sketch and follow the style.\n" +
            "- Use it only as a starting vector for the idea, then design a proper, well-composed, centered icon " +
            "from scratch in the collection's visual language. Feel free to deviate freely from the drawing.",
        },
        { type: "image_url", image_url: { url: body.prototype } },
      ],
    });
  }

  let task = `Create a new icon for this collection: ${body.task.trim()}`;
  if (body.previousSvg && body.comment) {
    task =
      `Improve the previous attempt for the task: ${body.task.trim()}\n\n` +
      `Previous attempt:\n${body.previousSvg}\n\n` +
      `Reviewer feedback (address it): ${body.comment.trim()}\n\n` +
      `Produce an improved icon. Return only the SVG.`;
  } else if (body.comment) {
    task += `\n\nAdditional guidance: ${body.comment.trim()}`;
  }
  messages.push({ role: "user", content: task });

  return messages;
}

const log = (...a: unknown[]) => logger.gen(a.map(String).join(" "));

/**
 * Stream a generation from OpenRouter. Forwards reasoning + content deltas through `emit`.
 * Resolves with the final candidate, or emits an "error" event and throws.
 */
export async function generateIconStream(
  settings: Settings,
  identity: string,
  references: ReferenceIcon[],
  body: GenerateBody,
  emit: (e: StreamEvent) => void,
): Promise<Candidate & { meta: GenMeta }> {
  if (!settings.openrouterKey) {
    const message = "OpenRouter API key is not set. Open Settings and add your key.";
    emit({ type: "error", message });
    throw new Error(message);
  }

  const refsCount = references.length;
  log(
    `start: model=${settings.model} task="${body.task}" refs=${refsCount} ` +
      `temp=${settings.temperature} mode=${body.mode ?? "mono"}`,
  );
  emit({ type: "status", message: `Sending request to ${settings.model}…` });
  emit({ type: "status", message: `${refsCount} reference icon(s) attached (SVG + PNG).` });

  const messages = buildMessages(settings, identity, references, body);
  // Show the user exactly what aico is about to send to the model.
  emit({ type: "request", prompt: previewMessages(messages) });

  const payload = {
    model: settings.model || "openai/gpt-5.5",
    temperature: settings.temperature,
    stream: true,
    // Ask OpenRouter to stream reasoning tokens so the user sees the model thinking.
    reasoning: { enabled: true, effort: settings.reasoningEffort || "medium" },
    // Ask OpenRouter to append a final usage chunk (incl. cost) to the stream.
    usage: { include: true },
    messages,
  };

  const startedAt = Date.now();
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${settings.openrouterKey}`,
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "HTTP-Referer": settings.referer || "http://localhost:4317",
      "X-Title": settings.title || "aico",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    const message = `OpenRouter ${res.status}: ${text}`;
    log("http error", res.status, text.slice(0, 300));
    emit({ type: "error", message });
    throw new Error(message);
  }

  emit({ type: "status", message: "Model is thinking…" });

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let reasoning = "";
  let reasoningChunks = 0;
  let contentChunks = 0;
  let usage: any = null;

  const handleData = (data: string) => {
    if (data === "[DONE]") return;
    let json: any;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    // Final usage chunk (from `usage: { include: true }`) has no choices/delta.
    if (json?.usage) usage = json.usage;
    const delta = json?.choices?.[0]?.delta ?? {};
    // Reasoning arrives as `reasoning`/`reasoning_content` OR as an array of
    // `reasoning_details: [{ text | summary }]`. Providers send the SAME text in
    // BOTH fields — summing them duplicates every token. Prefer one source.
    let r = "";
    if (Array.isArray(delta.reasoning_details) && delta.reasoning_details.length) {
      for (const d of delta.reasoning_details) {
        r += d?.text ?? d?.summary ?? "";
      }
    } else {
      r = delta.reasoning ?? delta.reasoning_content ?? "";
    }
    if (r.length) {
      reasoning += r;
      reasoningChunks++;
      emit({ type: "reasoning", delta: r });
    }
    if (typeof delta.content === "string" && delta.content.length) {
      content += delta.content;
      contentChunks++;
      emit({ type: "content", delta: delta.content });
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    // SSE events split on blank line; also tolerate bare \n-delimited data lines.
    let idx: number;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line || line.startsWith(":")) continue; // keep-alive comment
      if (line.startsWith("data:")) handleData(line.slice(5).trim());
    }
  }

  log(`stream done: reasoning_chunks=${reasoningChunks} content_chunks=${contentChunks} content_len=${content.length}`);

  const found = extractSvg(content);
  if (!found) {
    const message = `Model did not return an SVG. Raw output:\n${content.slice(0, 800)}`;
    log("no svg in output");
    emit({ type: "error", message });
    throw new Error(message);
  }

  let svg: string;
  try {
    svg = sanitizeSvg(found, false);
  } catch (err) {
    const message = `Model returned invalid SVG: ${(err as Error).message}`;
    log("invalid svg", (err as Error).message);
    emit({ type: "error", message });
    throw new Error(message);
  }

  const meta: GenMeta = {
    elapsedMs: Date.now() - startedAt,
    cost: typeof usage?.cost === "number" ? usage.cost : undefined,
    promptTokens: usage?.prompt_tokens,
    completionTokens: usage?.completion_tokens,
    totalTokens: usage?.total_tokens,
  };
  log(
    `success: svg_len=${svg.length} elapsed=${meta.elapsedMs}ms ` +
      `cost=${meta.cost ?? "?"} tokens=${meta.totalTokens ?? "?"}`,
  );
  const candidate: Candidate = { svg, raw: content };
  emit({ type: "done", svg, raw: content, meta });
  return { ...candidate, meta };
}

const IDENTITY_SYSTEM = [
  "You are a senior design analyst.",
  "Given a set of SVG icons from ONE icon collection, infer their shared visual identity and write a concise style guide.",
  "Cover: filled vs stroked, stroke width, line caps/joins, corner radius, grid/viewBox & proportions, padding, geometric vs organic, level of detail, and color approach (monochrome/currentColor or specific palette), plus overall mood.",
  "Write plain text (short paragraphs or bullet points). No markdown headings, no preamble, no SVG.",
  "This text will be used as a system prompt to generate NEW icons that match the collection — make it actionable.",
].join("\n");

/**
 * Analyze reference icons and produce a written visual-identity / style guide.
 * Non-streaming. Returns the text plus cost metadata.
 */
export async function generateIdentity(
  settings: Settings,
  references: ReferenceIcon[],
): Promise<{ text: string; meta: GenMeta }> {
  if (!settings.openrouterKey) throw new Error("OpenRouter API key is not set.");
  if (!references.length) throw new Error("No reference icons to analyze.");

  const parts: Array<Record<string, unknown>> = [
    { type: "text", text: "Analyze these icons and describe their shared visual identity:" },
  ];
  for (const ref of references) {
    parts.push({ type: "text", text: `Icon "${ref.name}":\n${concretizeColor(ref.svg, "#ffffff")}` });
    try {
      parts.push({ type: "image_url", image_url: { url: svgToPngDataUrl(ref.svg) } });
    } catch {
      /* rendering optional */
    }
  }

  const payload = {
    model: settings.model || "openai/gpt-5.5",
    temperature: settings.temperature,
    usage: { include: true },
    messages: [
      { role: "system", content: IDENTITY_SYSTEM },
      { role: "user", content: parts },
    ],
  };

  const startedAt = Date.now();
  log(`identity: model=${settings.model} refs=${references.length}`);
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${settings.openrouterKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": settings.referer || "http://localhost:4317",
      "X-Title": settings.title || "aico",
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`OpenRouter ${res.status}: ${text}`);
  }
  const data: any = await res.json();
  const text: string = (data?.choices?.[0]?.message?.content ?? "").trim();
  if (!text) throw new Error("Model returned no identity text.");
  const usage = data?.usage;
  const meta: GenMeta = {
    elapsedMs: Date.now() - startedAt,
    cost: typeof usage?.cost === "number" ? usage.cost : undefined,
    promptTokens: usage?.prompt_tokens,
    completionTokens: usage?.completion_tokens,
    totalTokens: usage?.total_tokens,
  };
  log(`identity done: len=${text.length} cost=${meta.cost ?? "?"}`);
  return { text, meta };
}
