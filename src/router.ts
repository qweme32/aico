export type Params = Record<string, string>;
export type Handler = (req: Request, params: Params, url: URL) => Promise<Response> | Response;

interface Route {
  method: string;
  parts: string[]; // path segments, ":name" denotes a param
  handler: Handler;
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function err(message: string, status = 400): Response {
  return json({ error: message }, status);
}

export class Router {
  private routes: Route[] = [];

  add(method: string, pattern: string, handler: Handler): void {
    this.routes.push({
      method,
      parts: pattern.split("/").filter(Boolean),
      handler,
    });
  }

  get(p: string, h: Handler) { this.add("GET", p, h); }
  post(p: string, h: Handler) { this.add("POST", p, h); }
  put(p: string, h: Handler) { this.add("PUT", p, h); }
  delete(p: string, h: Handler) { this.add("DELETE", p, h); }

  match(method: string, pathname: string): { handler: Handler; params: Params } | null {
    const segs = pathname.split("/").filter(Boolean);
    for (const route of this.routes) {
      if (route.method !== method) continue;
      if (route.parts.length !== segs.length) continue;
      const params: Params = {};
      let ok = true;
      for (let i = 0; i < route.parts.length; i++) {
        const rp = route.parts[i]!;
        if (rp.startsWith(":")) params[rp.slice(1)] = decodeURIComponent(segs[i]!);
        else if (rp !== segs[i]) { ok = false; break; }
      }
      if (ok) return { handler: route.handler, params };
    }
    return null;
  }
}
