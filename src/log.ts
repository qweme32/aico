// Tiny zero-dep ANSI logger + startup banner. Crimson-accented dev aesthetic.

const E = "\x1b[";
const wrap = (code: string) => (s: string | number) => `${E}${code}m${s}${E}0m`;

export const c = {
  reset: `${E}0m`,
  bold: wrap("1"),
  dim: wrap("2"),
  italic: wrap("3"),
  crimson: wrap("38;5;197"), // ~#e11d48 raspberry/crimson accent
  pink: wrap("38;5;211"),
  white: wrap("97"),
  gray: wrap("38;5;245"),
  green: wrap("38;5;42"),
  yellow: wrap("38;5;221"),
  red: wrap("38;5;203"),
  blue: wrap("38;5;75"),
  purple: wrap("38;5;141"),
};

function ts(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function emit(tag: string, color: (s: string | number) => string, msg: string): void {
  console.log(`${c.dim(ts())} ${color(tag.padEnd(7))} ${msg}`);
}

export const log = {
  info: (m: string) => emit("info", c.blue, m),
  ok: (m: string) => emit("ok", c.green, m),
  warn: (m: string) => emit("warn", c.yellow, m),
  err: (m: string) => emit("error", c.red, m),
  ai: (m: string) => emit("ai", c.purple, m),
  gen: (m: string) => emit("gen", c.crimson, m),

  // HTTP access line: METHOD /path  status  duration
  req(method: string, path: string, status: number, ms: number): void {
    const sc =
      status >= 500 ? c.red : status >= 400 ? c.yellow : status >= 300 ? c.blue : c.green;
    const mc =
      method === "GET" ? c.gray : method === "DELETE" ? c.red : c.crimson;
    emit(
      "http",
      c.gray,
      `${mc(method.padEnd(6))} ${c.white(path)} ${sc(String(status))} ${c.dim(`${ms}ms`)}`,
    );
  },
};

export function banner(info: { version: string; url: string; model: string }): void {
  const a = c.crimson;
  const d = c.dim;
  const w = c.bold;
  const art = [
    "      _           ",
    "  __ _(_)__ ___   ",
    " / _` | / _/ _ \\  ",
    " \\__,_|_\\__\\___/  ",
  ];
  console.log("");
  for (const line of art) console.log("  " + a(line));
  console.log(
    `  ${w("aico")} ${d("·")} ${c.white("AI vector-icon generator")} ${d(`v${info.version}`)}`,
  );
  console.log("");
  console.log(`  ${d("➜")}  ${w("Local")}    ${c.crimson(info.url)}`);
  console.log(`  ${d("➜")}  ${w("Model")}    ${c.white(info.model)}`);
  console.log(`  ${d("➜")}  ${d("ready — press ^C to stop")}`);
  console.log("");
}
