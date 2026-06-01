import { mkdir, readdir, readFile, writeFile, rm, stat, rename } from "node:fs/promises";
import { join } from "node:path";
import {
  DEFAULT_SETTINGS,
  type Project,
  type ProjectDetail,
  type ProjectOverrides,
  type Settings,
} from "./types.ts";

// Everything persists in ./data, beside the running process.
export const DATA_DIR = join(process.cwd(), "data");
export const PROJECTS_DIR = join(DATA_DIR, "projects");
const SETTINGS_FILE = join(DATA_DIR, "settings.json");

// Single icon collection per project: uploaded refs + approved generations live together.
const ICONS = "icons";

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

export async function ensureDirs(): Promise<void> {
  await mkdir(PROJECTS_DIR, { recursive: true });
}

// ---- settings ----
export async function getSettings(): Promise<Settings> {
  try {
    const raw = await readFile(SETTINGS_FILE, "utf8");
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await getSettings()), ...patch };
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(SETTINGS_FILE, JSON.stringify(next, null, 2), "utf8");
  return next;
}

// ---- projects ----
export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "project"
  );
}

function projectDir(id: string): string {
  return join(PROJECTS_DIR, id);
}

// Fill in defaults for fields added after a project was first written.
function normalizeMeta(meta: any): Project {
  return {
    id: meta.id,
    name: meta.name,
    identity: meta.identity ?? "",
    createdAt: meta.createdAt,
    spent: typeof meta.spent === "number" ? meta.spent : 0,
    requests: typeof meta.requests === "number" ? meta.requests : 0,
    overrides: (meta.overrides && typeof meta.overrides === "object" ? meta.overrides : {}) as ProjectOverrides,
  };
}

async function readProjectMeta(id: string): Promise<Project | null> {
  try {
    const raw = await readFile(join(projectDir(id), "project.json"), "utf8");
    return normalizeMeta(JSON.parse(raw));
  } catch {
    return null;
  }
}

// Move any legacy references/* and approved/* icons into the unified icons/ dir.
async function migrateLegacyDirs(id: string): Promise<void> {
  for (const legacy of ["references", "approved"]) {
    const dir = join(projectDir(id), legacy);
    if (!(await exists(dir))) continue;
    let files: string[] = [];
    try {
      files = await readdir(dir);
    } catch {
      continue;
    }
    await mkdir(join(projectDir(id), ICONS), { recursive: true });
    for (const f of files) {
      if (!f.toLowerCase().endsWith(".svg")) continue;
      const dest = join(projectDir(id), ICONS, f);
      if (await exists(dest)) continue; // don't clobber
      try {
        await rename(join(dir, f), dest);
      } catch {
        /* skip */
      }
    }
    await rm(dir, { recursive: true, force: true });
  }
}

export async function listProjects(): Promise<Project[]> {
  await ensureDirs();
  const entries = await readdir(PROJECTS_DIR, { withFileTypes: true });
  const out: Project[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const meta = await readProjectMeta(e.name);
    if (meta) out.push(meta);
  }
  out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return out;
}

export async function createProject(name: string): Promise<Project> {
  await ensureDirs();
  const base = slugify(name);
  let id = base;
  let n = 2;
  while (await exists(projectDir(id))) id = `${base}-${n++}`;
  const project: Project = {
    id,
    name: name.trim() || id,
    identity: "",
    createdAt: new Date().toISOString(),
    spent: 0,
    requests: 0,
    overrides: {},
  };
  await mkdir(join(projectDir(id), ICONS), { recursive: true });
  await writeFile(join(projectDir(id), "project.json"), JSON.stringify(project, null, 2), "utf8");
  return project;
}

async function listIcons(id: string): Promise<string[]> {
  try {
    const files = await readdir(join(projectDir(id), ICONS));
    return files
      .filter((f) => f.toLowerCase().endsWith(".svg"))
      .map((f) => f.slice(0, -4))
      .sort();
  } catch {
    return [];
  }
}

export async function getProject(id: string): Promise<ProjectDetail | null> {
  const meta = await readProjectMeta(id);
  if (!meta) return null;
  await migrateLegacyDirs(id);
  return { ...meta, icons: await listIcons(id) };
}

export async function updateProject(id: string, patch: Partial<Project>): Promise<Project | null> {
  const meta = await readProjectMeta(id);
  if (!meta) return null;
  const next: Project = { ...meta, ...patch, id: meta.id, createdAt: meta.createdAt };
  await writeFile(join(projectDir(id), "project.json"), JSON.stringify(next, null, 2), "utf8");
  return next;
}

// Serialize spend writes so parallel generations don't clobber each other's
// read-modify-write of project.json (lost-update race).
let spendChain: Promise<void> = Promise.resolve();
export function addSpend(id: string, cost: number): Promise<void> {
  spendChain = spendChain.then(async () => {
    const meta = await readProjectMeta(id);
    if (!meta) return;
    meta.requests += 1;
    if (typeof cost === "number" && cost > 0) meta.spent += cost;
    await writeFile(join(projectDir(id), "project.json"), JSON.stringify(meta, null, 2), "utf8");
  });
  return spendChain.catch(() => {});
}

export async function deleteProject(id: string): Promise<boolean> {
  if (!(await exists(projectDir(id)))) return false;
  await rm(projectDir(id), { recursive: true, force: true });
  return true;
}

// ---- icon files ----
export function iconPath(id: string, name: string): string {
  return join(projectDir(id), ICONS, `${safeName(name)}.svg`);
}

export function safeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "icon";
}

export async function readIcon(id: string, name: string): Promise<string | null> {
  try {
    return await readFile(iconPath(id, name), "utf8");
  } catch {
    return null;
  }
}

export async function writeIcon(id: string, name: string, svg: string): Promise<string> {
  await mkdir(join(projectDir(id), ICONS), { recursive: true });
  await writeFile(iconPath(id, name), svg, "utf8");
  return safeName(name);
}

export async function deleteIcon(id: string, name: string): Promise<boolean> {
  const file = iconPath(id, name);
  if (!(await exists(file))) return false;
  await rm(file, { force: true });
  return true;
}

export async function readAllIcons(id: string): Promise<{ name: string; svg: string }[]> {
  const names = await listIcons(id);
  const out: { name: string; svg: string }[] = [];
  for (const name of names) {
    const svg = await readIcon(id, name);
    if (svg) out.push({ name, svg });
  }
  return out;
}
