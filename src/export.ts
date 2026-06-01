import { zipSync, strToU8 } from "fflate";
import { readAllIcons } from "./store.ts";
import { buildIconifyJson } from "./iconify.ts";

/** Project icon collection -> IconifyJSON string. `prefix` sets the collection prefix. */
export async function exportIconifyJson(projectId: string, prefix?: string): Promise<string> {
  const icons = await readAllIcons(projectId);
  const json = buildIconifyJson(prefix?.trim() || projectId, icons);
  return JSON.stringify(json, null, 2);
}

/** Project icon collection -> zip archive (one .svg per icon). Returns raw zip bytes. */
export async function exportSvgZip(projectId: string): Promise<Uint8Array> {
  const icons = await readAllIcons(projectId);
  const files: Record<string, Uint8Array> = {};
  for (const icon of icons) {
    files[`${icon.name}.svg`] = strToU8(icon.svg);
  }
  return zipSync(files, { level: 6 });
}
