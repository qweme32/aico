import { IconSet, SVG, cleanupSVG, runSVGO } from "@iconify/tools";
import type { IconifyJSON } from "@iconify/types";
import { sanitizeSvg } from "./svg.ts";
import { safeName } from "./store.ts";

/** One cleaned reference icon ready to store. */
export interface ImportedIcon {
  name: string;
  svg: string;
}

/** Clean a single uploaded SVG (colors preserved). */
export function importSvg(content: string, name: string): ImportedIcon {
  return { name: safeName(name), svg: sanitizeSvg(content, false) };
}

/** Expand an uploaded IconifyJSON file into individual SVG strings. */
export function importIconifyJson(content: string): ImportedIcon[] {
  const json = JSON.parse(content) as IconifyJSON;
  const set = new IconSet(json);
  const out: ImportedIcon[] = [];
  set.forEach((name, type) => {
    if (type !== "icon") return;
    const svgStr = set.toString(name);
    if (!svgStr) return;
    try {
      const svg = new SVG(svgStr);
      cleanupSVG(svg);
      runSVGO(svg);
      out.push({ name: safeName(name), svg: svg.toString() });
    } catch {
      /* skip invalid icon */
    }
  });
  return out;
}

/** Decide importer by file name / content and return cleaned icons. */
export function importUpload(filename: string, content: string): ImportedIcon[] {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".json") || content.trimStart().startsWith("{")) {
    return importIconifyJson(content);
  }
  const base = lower.endsWith(".svg") ? filename.slice(0, -4) : filename;
  return [importSvg(content, base)];
}

/** Build an IconifyJSON collection from stored SVG strings. */
export function buildIconifyJson(prefix: string, icons: ImportedIcon[]): IconifyJSON {
  const set = new IconSet({ prefix, icons: {}, lastModified: Math.floor(Date.now() / 1000) });
  for (const icon of icons) {
    try {
      const svg = new SVG(icon.svg);
      set.fromSVG(safeName(icon.name), svg);
    } catch {
      /* skip invalid icon */
    }
  }
  return set.export();
}
