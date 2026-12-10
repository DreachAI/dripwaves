export interface RouteDef {
  readonly method: string;
  readonly pattern: string;
  readonly routeId: string;
}

export interface RouteRequest {
  readonly method: string;
  readonly path: string;
}

export interface RouteMatch {
  readonly routeId: string;
  readonly params: Record<string, string>;
}

interface CompiledRegexRoute {
  readonly method: string;
  readonly routeId: string;
  readonly regex: RegExp;
  readonly paramNames: readonly string[];
  readonly kindWeights: readonly number[]; // per segment: 3=static, 2=param, 1=wildcard
  readonly order: number;
}

function normalizePath(raw: string): string {
  const q = raw.indexOf("?");
  let p = q === -1 ? raw : raw.slice(0, q);
  if (p.length > 1 && p.endsWith("/")) {
    p = p.slice(0, -1);
  }
  return p;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compareWeights(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return b[i] - a[i];
  }
  return b.length - a.length;
}

/**
 * Naive linear regex route table scanning all routes per lookup.
 */
export class RouteMatcher {
  private readonly routes: CompiledRegexRoute[] = [];

  add(method: string, pattern: string, routeId: string): void {
    const norm = normalizePath(pattern);
    const segments = norm === "/" ? [] : norm.slice(1).split("/");
    const paramNames: string[] = [];
    const kindWeights: number[] = [];
    const parts: string[] = [];

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.startsWith("*")) {
        paramNames.push(seg.slice(1));
        kindWeights.push(1);
        parts.push("(.+)");
      } else if (seg.startsWith(":")) {
        paramNames.push(seg.slice(1));
        kindWeights.push(2);
        parts.push("([^/]+)");
      } else {
        kindWeights.push(3);
        parts.push(escapeRegex(seg));
      }
    }

    const regexStr = parts.length === 0 ? "^/$" : "^/" + parts.join("/") + "$";
    this.routes.push({
      method,
      routeId,
      regex: new RegExp(regexStr),
      paramNames,
      kindWeights,
      order: this.routes.length,
    });
  }

  match(method: string, rawPath: string): RouteMatch | null {
    const path = normalizePath(rawPath);
    let best: CompiledRegexRoute | null = null;
    let bestMatch: RegExpExecArray | null = null;

    for (let i = 0; i < this.routes.length; i++) {
      const r = this.routes[i];
      if (r.method !== method) continue;
      const m = r.regex.exec(path);
      if (m === null) continue;
      if (best === null) {
        best = r;
        bestMatch = m;
      } else {
        const cmp = compareWeights(r.kindWeights, best.kindWeights);
        if (cmp < 0 || (cmp === 0 && r.order < best.order)) {
          best = r;
          bestMatch = m;
        }
      }
    }

    if (best === null || bestMatch === null) return null;
    const params: Record<string, string> = {};
    for (let i = 0; i < best.paramNames.length; i++) {
      params[best.paramNames[i]] = bestMatch[i + 1];
    }
    return { routeId: best.routeId, params };
  }
}

export function matchRoutesBatch(
  routes: readonly RouteDef[],
  requests: readonly RouteRequest[]
): (RouteMatch | null)[] {
  const matcher = new RouteMatcher();
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i];
    matcher.add(r.method, r.pattern, r.routeId);
  }
  const out = new Array<RouteMatch | null>(requests.length);
  for (let i = 0; i < requests.length; i++) {
    const req = requests[i];
    out[i] = matcher.match(req.method, req.path);
  }
  return out;
}
