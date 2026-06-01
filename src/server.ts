import { join } from "node:path";
import { Router, json, err } from "./router.ts";
import {
  DEFAULT_SETTINGS,
  resolveSettings,
  type GenerateBody,
  type ProjectOverrides,
} from "./types.ts";
import {
  ensureDirs,
  getSettings,
  saveSettings,
  listProjects,
  createProject,
  getProject,
  updateProject,
  addSpend,
  deleteProject,
  readIcon,
  writeIcon,
  deleteIcon,
  readAllIcons,
  slugify,
} from "./store.ts";
import {
  generateIconStream,
  generateIdentity,
  type ReferenceIcon,
  type StreamEvent,
} from "./openrouter.ts";
import { sanitizeSvg } from "./svg.ts";
import { importUpload } from "./iconify.ts";
import { exportIconifyJson, exportSvgZip } from "./export.ts";
import { listModels } from "./models.ts";
import { log, banner } from "./log.ts";
import pkg from "../package.json" with { type: "json" };

const PORT = Number(process.env.PORT) || 4317;
const PUBLIC_DIR = join(import.meta.dir, "..", "public");

const r = new Router();

// ---------- settings ----------
r.get("/api/settings", async () => json(await getSettings()));
r.put("/api/settings", async (req) => {
  const patch = await req.json();
  const next = await saveSettings(patch);
  // Never echo the key to logs; returning to the local UI is fine.
  return json(next);
});

// ---------- models (preset list + live pricing) ----------
r.get("/api/models", async () => json(await listModels()));

// ---------- OpenRouter key balance ----------
r.get("/api/credits", async () => {
  const s = await getSettings();
  if (!s.openrouterKey) return json({ remaining: null });
  try {
    const res = await fetch("https://openrouter.ai/api/v1/credits", {
      headers: { Authorization: `Bearer ${s.openrouterKey}` },
    });
    if (!res.ok) return json({ remaining: null });
    const j: any = await res.json();
    const total = Number(j?.data?.total_credits ?? 0);
    const usage = Number(j?.data?.total_usage ?? 0);
    return json({ remaining: total - usage, total, usage });
  } catch {
    return json({ remaining: null });
  }
});

// ---------- projects ----------
r.get("/api/projects", async () => json(await listProjects()));
r.post("/api/projects", async (req) => {
  const { name } = await req.json();
  if (!name || !String(name).trim()) return err("Project name required");
  const proj = await createProject(String(name));
  log.ok(`project created "${proj.id}" (${proj.name})`);
  return json(proj, 201);
});
r.get("/api/projects/:id", async (_req, p) => {
  const proj = await getProject(p.id);
  return proj ? json(proj) : err("Project not found", 404);
});
r.put("/api/projects/:id", async (req, p) => {
  const patch = await req.json();
  const allowed: Record<string, unknown> = {};
  if (typeof patch.identity === "string") allowed.identity = patch.identity;
  if (typeof patch.name === "string" && patch.name.trim()) allowed.name = patch.name.trim();
  if (patch.overrides && typeof patch.overrides === "object") {
    const o = patch.overrides as Record<string, unknown>;
    const clean: ProjectOverrides = {};
    if (typeof o.model === "string" && o.model.trim()) clean.model = o.model.trim();
    if (typeof o.temperature === "number") clean.temperature = o.temperature;
    if (o.reasoningEffort === "low" || o.reasoningEffort === "medium" || o.reasoningEffort === "high")
      clean.reasoningEffort = o.reasoningEffort;
    allowed.overrides = clean;
  }
  const next = await updateProject(p.id, allowed);
  if (next) log.info(`project updated "${p.id}" [${Object.keys(allowed).join(", ") || "none"}]`);
  return next ? json(next) : err("Project not found", 404);
});
r.delete("/api/projects/:id", async (_req, p) => {
  const ok = await deleteProject(p.id);
  if (ok) log.warn(`project deleted "${p.id}"`);
  return ok ? json({ ok: true }) : err("Project not found", 404);
});

// ---------- icon collection (upload / delete) ----------
r.post("/api/projects/:id/icons", async (req, p) => {
  const proj = await getProject(p.id);
  if (!proj) return err("Project not found", 404);
  const form = await req.formData();
  const files = form.getAll("files");
  const added: string[] = [];
  const errors: string[] = [];
  for (const f of files) {
    if (!(f instanceof File)) continue;
    try {
      const content = await f.text();
      for (const icon of importUpload(f.name, content)) {
        const name = await writeIcon(p.id, icon.name, icon.svg);
        added.push(name);
      }
    } catch (e) {
      errors.push(`${f.name}: ${(e as Error).message}`);
    }
  }
  log.info(
    `project "${p.id}" upload: +${added.length} icon(s)` +
      (errors.length ? ` (${errors.length} failed)` : ""),
  );
  return json({ added, errors });
});
r.delete("/api/projects/:id/icons/:name", async (_req, p) => {
  const ok = await deleteIcon(p.id, p.name);
  if (ok) log.info(`project "${p.id}" icon deleted "${p.name}"`);
  return ok ? json({ ok: true }) : err("Icon not found", 404);
});

// ---------- generate (SSE stream: status / reasoning / content / done / error) ----------
r.post("/api/projects/:id/generate", async (req, p) => {
  const proj = await getProject(p.id);
  if (!proj) return err("Project not found", 404);
  const body = (await req.json()) as GenerateBody;
  if (!body.task || !body.task.trim()) return err("Task description required");
  const settings = resolveSettings(await getSettings(), proj.overrides);
  // Per-request model override (generation page picker) beats project/global.
  if (typeof body.model === "string" && body.model.trim()) settings.model = body.model.trim();
  let references: ReferenceIcon[] = [];
  // User explicitly picks which icons from the collection to use as references.
  if (Array.isArray(body.refs) && body.refs.length) {
    const want = new Set(body.refs);
    references = (await readAllIcons(p.id)).filter((r) => want.has(r.name));
  }

  log.gen(
    `generate project="${proj.id}" task="${body.task.trim()}" ` +
      `refs=${references.length} size=${body.size ?? 64} mode=${body.mode ?? "mono"}`,
  );

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: StreamEvent) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        } catch {
          /* client disconnected */
        }
      };
      try {
        const result = await generateIconStream(settings, proj.identity, references, body, send);
        await addSpend(p.id, result.meta.cost ?? 0);
        log.ok(
          `generated project="${proj.id}" ${result.meta.elapsedMs}ms ` +
            `cost=$${(result.meta.cost ?? 0).toFixed(5)} tokens=${result.meta.totalTokens ?? "?"}`,
        );
      } catch (e) {
        log.err(`generate project="${proj.id}": ${(e as Error).message}`);
        // generateIconStream already emitted the error event; ensure client gets it.
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
});

// ---------- generate identity from references ----------
r.post("/api/projects/:id/identity/generate", async (req, p) => {
  const proj = await getProject(p.id);
  if (!proj) return err("Project not found", 404);
  const { refs } = await req.json();
  const settings = resolveSettings(await getSettings(), proj.overrides);
  let icons = await readAllIcons(p.id);
  if (Array.isArray(refs) && refs.length) {
    const want = new Set(refs);
    icons = icons.filter((i) => want.has(i.name));
  }
  if (!icons.length) return err("No icons to analyze — add some to the collection first.");
  try {
    const { text, meta } = await generateIdentity(settings, icons);
    await addSpend(p.id, meta.cost ?? 0);
    log.ai(
      `identity project="${proj.id}" icons=${icons.length} len=${text.length} ` +
        `cost=$${(meta.cost ?? 0).toFixed(5)}`,
    );
    return json({ identity: text, meta });
  } catch (e) {
    return err((e as Error).message, 500);
  }
});

// ---------- approve ----------
r.post("/api/projects/:id/approve", async (req, p) => {
  const proj = await getProject(p.id);
  if (!proj) return err("Project not found", 404);
  const { name, svg, mode } = await req.json();
  if (!name || !String(name).trim()) return err("Icon name required");
  if (!svg || !String(svg).trim()) return err("SVG required");
  let clean: string;
  try {
    // Monochrome icons get normalized to `currentColor`; color icons keep their colors.
    clean = sanitizeSvg(String(svg), mode !== "color");
  } catch (e) {
    return err(`Invalid SVG: ${(e as Error).message}`);
  }
  const stored = await writeIcon(p.id, String(name), clean);
  log.ok(`project "${p.id}" approved icon "${stored}" → collection`);
  return json({ name: stored });
});

// ---------- export ----------
r.get("/api/projects/:id/export", async (_req, p, url) => {
  const proj = await getProject(p.id);
  if (!proj) return err("Project not found", 404);
  const format = url.searchParams.get("format") || "iconify";
  const prefix = slugify(url.searchParams.get("prefix") || p.id);
  const ts = Date.now();
  log.info(`project "${p.id}" export format=${format} prefix=${prefix} icons=${proj.icons.length}`);
  if (format === "svg") {
    const zip = await exportSvgZip(p.id);
    return new Response(zip as unknown as BodyInit, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${prefix}.aico-${ts}.zip"`,
      },
    });
  }
  const jsonStr = await exportIconifyJson(p.id, prefix);
  return new Response(jsonStr, {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="${prefix}.aico-${ts}.json"`,
    },
  });
});

// ---------- serve stored icon svg ----------
r.get("/api/projects/:id/icons/:name", async (_req, p) => {
  const name = p.name.endsWith(".svg") ? p.name.slice(0, -4) : p.name;
  const svg = await readIcon(p.id, name);
  if (!svg) return err("Icon not found", 404);
  return new Response(svg, { headers: { "Content-Type": "image/svg+xml" } });
});

// ---------- static files ----------
async function serveStatic(pathname: string): Promise<Response> {
  let rel = pathname === "/" ? "/index.html" : pathname;
  // prevent path traversal
  if (rel.includes("..")) return new Response("Forbidden", { status: 403 });
  const file = Bun.file(join(PUBLIC_DIR, rel));
  if (await file.exists()) return new Response(file);
  return new Response("Not found", { status: 404 });
}

const server = Bun.serve({
  port: PORT,
  idleTimeout: 240, // generation can take a while
  async fetch(req) {
    const url = new URL(req.url);
    let res: Response;
    if (url.pathname.startsWith("/api/")) {
      const m = r.match(req.method, url.pathname);
      if (!m) res = err("Not found", 404);
      else {
        try {
          res = await m.handler(req, m.params, url);
        } catch (e) {
          log.err(`${req.method} ${url.pathname} — ${(e as Error).message}`);
          res = err((e as Error).message, 500);
        }
      }
    } else {
      res = await serveStatic(url.pathname);
    }
    return res;
  },
});

await ensureDirs();
const urlStr = `http://localhost:${server.port}`;
banner({
  version: pkg.version,
  url: urlStr,
  model: (await getSettings()).model || DEFAULT_SETTINGS.model,
});

// Open the default browser (best-effort, cross-platform). Set AICO_NO_OPEN=1 to skip.
if (!process.env.AICO_NO_OPEN) {
const opener =
  process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
const openArgs = process.platform === "win32" ? ["/c", "start", "", urlStr] : [urlStr];
try {
  Bun.spawn([opener, ...openArgs], { stdout: "ignore", stderr: "ignore" });
} catch {
  log.info(`Open ${urlStr} in your browser.`);
}
}
