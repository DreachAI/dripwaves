export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type HttpMethod =
  | "DELETE"
  | "GET"
  | "HEAD"
  | "OPTIONS"
  | "PATCH"
  | "POST"
  | "PUT";

export type RouteError =
  | "InvalidPath"
  | "EmptyParamName"
  | "WildcardNotTerminal"
  | "DuplicateParamName"
  | "ParamNameConflict"
  | "DuplicateRoute";

export type MatchOutcome =
  | {
      readonly kind: "Matched";
      readonly handlerId: string;
      readonly params: ReadonlyMap<string, string>;
    }
  | {
      readonly kind: "MethodNotAllowed";
      readonly allowed: readonly HttpMethod[];
    }
  | { readonly kind: "NotFound" };

export interface Router {
  insert(method: HttpMethod, pattern: string, handlerId: string): Result<null, RouteError>;
  matchRoute(method: HttpMethod, path: string): MatchOutcome;
}

const METHOD_ORDER: readonly HttpMethod[] = [
  "DELETE",
  "GET",
  "HEAD",
  "OPTIONS",
  "PATCH",
  "POST",
  "PUT",
];

type Segment =
  | { readonly kind: "Static"; readonly value: string }
  | { readonly kind: "Param"; readonly name: string }
  | { readonly kind: "Wildcard"; readonly name: string };

interface TrieNode {
  readonly staticChildren: Map<string, TrieNode>;
  paramChild: { readonly name: string; readonly node: TrieNode } | null;
  wildcardChild: { readonly name: string; readonly handlers: Map<HttpMethod, string> } | null;
  readonly handlers: Map<HttpMethod, string>;
}

function createNode(): TrieNode {
  return {
    staticChildren: new Map(),
    paramChild: null,
    wildcardChild: null,
    handlers: new Map(),
  };
}

function splitPattern(pattern: string): Result<Segment[], RouteError> {
  if (!pattern.startsWith("/")) {
    return { ok: false, error: "InvalidPath" };
  }
  if (pattern === "/") {
    return { ok: true, value: [] };
  }
  const rawParts = pattern.slice(1).split("/");
  const seenParams = new Set<string>();
  const segments: Segment[] = [];

  for (let idx = 0; idx < rawParts.length; idx += 1) {
    const part = rawParts[idx];
    if (part === undefined) continue;
    const isLast = idx + 1 === rawParts.length;
    if (part.startsWith(":")) {
      const name = part.slice(1);
      if (name.length === 0 || name.includes(":") || name.includes("*")) {
        return { ok: false, error: "EmptyParamName" };
      }
      if (seenParams.has(name)) {
        return { ok: false, error: "DuplicateParamName" };
      }
      seenParams.add(name);
      segments.push({ kind: "Param", name });
    } else if (part.startsWith("*")) {
      if (!isLast) {
        return { ok: false, error: "WildcardNotTerminal" };
      }
      const name = part.slice(1);
      if (name.length === 0 || name.includes(":") || name.includes("*")) {
        return { ok: false, error: "EmptyParamName" };
      }
      if (seenParams.has(name)) {
        return { ok: false, error: "DuplicateParamName" };
      }
      seenParams.add(name);
      segments.push({ kind: "Wildcard", name });
    } else {
      if (part.includes(":") || part.includes("*")) {
        return { ok: false, error: "InvalidPath" };
      }
      segments.push({ kind: "Static", value: part });
    }
  }
  return { ok: true, value: segments };
}

function splitRequestPath(path: string): string[] | null {
  const qIdx = path.indexOf("?");
  const clean = qIdx === -1 ? path : path.slice(0, qIdx);
  if (!clean.startsWith("/")) return null;
  if (clean === "/") return [];
  return clean.slice(1).split("/");
}

function cmpAscii(a: string, b: string): number {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const diff = a.charCodeAt(i) - b.charCodeAt(i);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

export function createRouter(): Router {
  const root = createNode();

  function searchMethod(
    node: TrieNode,
    parts: readonly string[],
    idx: number,
    method: HttpMethod,
    params: Array<readonly [string, string]>,
  ): string | null {
    if (idx === parts.length) {
      const h = node.handlers.get(method);
      return h === undefined ? null : h;
    }
    const seg = parts[idx];
    if (seg === undefined) return null;

    const staticChild = node.staticChildren.get(seg);
    if (staticChild !== undefined) {
      const found = searchMethod(staticChild, parts, idx + 1, method, params);
      if (found !== null) return found;
    }

    if (seg.length > 0 && node.paramChild !== null) {
      params.push([node.paramChild.name, seg]);
      const found = searchMethod(node.paramChild.node, parts, idx + 1, method, params);
      if (found !== null) return found;
      params.pop();
    }

    if (node.wildcardChild !== null) {
      const h = node.wildcardChild.handlers.get(method);
      if (h !== undefined) {
        params.push([node.wildcardChild.name, parts.slice(idx).join("/")]);
        return h;
      }
    }

    return null;
  }

  function collectAllowed(
    node: TrieNode,
    parts: readonly string[],
    idx: number,
    allowed: Set<HttpMethod>,
  ): void {
    if (idx === parts.length) {
      for (const m of node.handlers.keys()) {
        allowed.add(m);
      }
      return;
    }
    const seg = parts[idx];
    if (seg === undefined) return;

    const staticChild = node.staticChildren.get(seg);
    if (staticChild !== undefined) {
      collectAllowed(staticChild, parts, idx + 1, allowed);
    }
    if (seg.length > 0 && node.paramChild !== null) {
      collectAllowed(node.paramChild.node, parts, idx + 1, allowed);
    }
    if (node.wildcardChild !== null) {
      for (const m of node.wildcardChild.handlers.keys()) {
        allowed.add(m);
      }
    }
  }

  return {
    insert(method: HttpMethod, pattern: string, handlerId: string): Result<null, RouteError> {
      const segsRes = splitPattern(pattern);
      if (!segsRes.ok) return segsRes;
      let node = root;
      for (const seg of segsRes.value) {
        if (seg.kind === "Static") {
          let next = node.staticChildren.get(seg.value);
          if (next === undefined) {
            next = createNode();
            node.staticChildren.set(seg.value, next);
          }
          node = next;
        } else if (seg.kind === "Param") {
          if (node.paramChild !== null) {
            if (node.paramChild.name !== seg.name) {
              return { ok: false, error: "ParamNameConflict" };
            }
          } else {
            node.paramChild = { name: seg.name, node: createNode() };
          }
          node = node.paramChild.node;
        } else {
          if (node.wildcardChild !== null) {
            if (node.wildcardChild.name !== seg.name) {
              return { ok: false, error: "ParamNameConflict" };
            }
            if (node.wildcardChild.handlers.has(method)) {
              return { ok: false, error: "DuplicateRoute" };
            }
            node.wildcardChild.handlers.set(method, handlerId);
          } else {
            const handlers = new Map<HttpMethod, string>();
            handlers.set(method, handlerId);
            node.wildcardChild = { name: seg.name, handlers };
          }
          return { ok: true, value: null };
        }
      }
      if (node.handlers.has(method)) {
        return { ok: false, error: "DuplicateRoute" };
      }
      node.handlers.set(method, handlerId);
      return { ok: true, value: null };
    },

    matchRoute(method: HttpMethod, path: string): MatchOutcome {
      const parts = splitRequestPath(path);
      if (parts === null) {
        return { kind: "NotFound" };
      }
      const params: Array<readonly [string, string]> = [];
      const found = searchMethod(root, parts, 0, method, params);
      if (found !== null) {
        const sorted = [...params].sort((a, b) => cmpAscii(a[0], b[0]));
        const map = new Map<string, string>(sorted);
        return { kind: "Matched", handlerId: found, params: map };
      }
      const allowedSet = new Set<HttpMethod>();
      collectAllowed(root, parts, 0, allowedSet);
      if (allowedSet.size > 0) {
        const allowed = METHOD_ORDER.filter((m) => allowedSet.has(m));
        return { kind: "MethodNotAllowed", allowed };
      }
      return { kind: "NotFound" };
    },
  };
}
