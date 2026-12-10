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

interface TrieNode {
  staticMap: Map<string, TrieNode> | null;
  // Single-child fast path avoids Map lookup when a node has only 1 static child
  singleStaticKey: string | null;
  singleStaticChild: TrieNode | null;
  paramChild: TrieNode | null;
  paramName: string | null;
  wildcardRouteId: string | null;
  wildcardParamName: string | null;
  routeId: string | null;
}

function createNode(): TrieNode {
  return {
    staticMap: null,
    singleStaticKey: null,
    singleStaticChild: null,
    paramChild: null,
    paramName: null,
    wildcardRouteId: null,
    wildcardParamName: null,
    routeId: null,
  };
}

interface MethodTable {
  readonly staticExact: Map<string, string>;
  readonly root: TrieNode;
}

/**
 * Per-method exact static Map + compressed-fast-path segment trie with
 * reusable scratch buffers and zero RegExp/split allocations during match().
 */
export class RouteMatcher {
  private readonly methods = new Map<string, MethodTable>();
  private readonly scratchNames: string[] = [];
  private readonly scratchVals: string[] = [];

  private getOrCreateMethod(method: string): MethodTable {
    let table = this.methods.get(method);
    if (table === undefined) {
      table = { staticExact: new Map<string, string>(), root: createNode() };
      this.methods.set(method, table);
    }
    return table;
  }

  add(method: string, pattern: string, routeId: string): void {
    const q = pattern.indexOf("?");
    let norm = q === -1 ? pattern : pattern.slice(0, q);
    if (norm.length > 1 && norm.endsWith("/")) {
      norm = norm.slice(0, -1);
    }

    const table = this.getOrCreateMethod(method);
    const hasDynamic = norm.indexOf(":") !== -1 || norm.indexOf("*") !== -1;

    if (!hasDynamic) {
      if (!table.staticExact.has(norm)) {
        table.staticExact.set(norm, routeId);
      }
    }

    if (norm === "/") {
      if (table.root.routeId === null) {
        table.root.routeId = routeId;
      }
      return;
    }

    let node = table.root;
    let pos = 1;
    const len = norm.length;

    while (pos <= len) {
      let nextSlash = norm.indexOf("/", pos);
      if (nextSlash === -1) nextSlash = len;
      const seg = norm.slice(pos, nextSlash);
      const c0 = seg.charCodeAt(0);

      if (c0 === 42) {
        if (node.wildcardRouteId === null) {
          node.wildcardRouteId = routeId;
          node.wildcardParamName = seg.slice(1);
        }
        return;
      } else if (c0 === 58) {
        if (node.paramChild === null) {
          node.paramChild = createNode();
          node.paramName = seg.slice(1);
        }
        node = node.paramChild;
      } else {
        let child: TrieNode | undefined;
        if (node.staticMap !== null) {
          child = node.staticMap.get(seg);
          if (child === undefined) {
            child = createNode();
            node.staticMap.set(seg, child);
          }
        } else if (node.singleStaticKey === null) {
          child = createNode();
          node.singleStaticKey = seg;
          node.singleStaticChild = child;
        } else if (node.singleStaticKey === seg) {
          child = node.singleStaticChild!;
        } else {
          const map = new Map<string, TrieNode>();
          map.set(node.singleStaticKey, node.singleStaticChild!);
          child = createNode();
          map.set(seg, child);
          node.staticMap = map;
          node.singleStaticKey = null;
          node.singleStaticChild = null;
        }
        node = child;
      }

      if (nextSlash === len) break;
      pos = nextSlash + 1;
    }

    if (node.routeId === null) {
      node.routeId = routeId;
    }
  }

  match(method: string, rawPath: string): RouteMatch | null {
    const table = this.methods.get(method);
    if (table === undefined) return null;

    const rawLen = rawPath.length;
    let end = rawPath.indexOf("?");
    if (end === -1) end = rawLen;
    if (end > 1 && rawPath.charCodeAt(end - 1) === 47) {
      end--;
    }

    const path = end === rawLen ? rawPath : rawPath.slice(0, end);

    const exactId = table.staticExact.get(path);
    if (exactId !== undefined) {
      return { routeId: exactId, params: {} };
    }

    if (end <= 1) return null;

    // Fast iterative descent when there are no ambiguous static+param/wildcard branches
    const pNames = this.scratchNames;
    const pVals = this.scratchVals;
    pNames.length = 0;
    pVals.length = 0;

    let node: TrieNode | null = table.root;
    let pos = 1;
    while (node !== null) {
      if (pos > end) {
        if (node.routeId !== null) {
          return this.buildResult(node.routeId);
        }
        return null;
      }

      // If this node has multiple viable transitions (static + param/wildcard), switch to backtracking DFS
      const hasStatic = node.staticMap !== null || node.singleStaticKey !== null;
      const hasFallback = node.paramChild !== null || node.wildcardRouteId !== null;
      if (hasStatic && hasFallback) {
        const matched = this.searchTrie(node, path, pos, end);
        return matched !== null ? this.buildResult(matched) : null;
      }

      if (hasStatic) {
        let nextSlash = path.indexOf("/", pos);
        if (nextSlash === -1) nextSlash = end;
        const nextPos = nextSlash === end ? end + 1 : nextSlash + 1;

        if (node.singleStaticKey !== null) {
          const k = node.singleStaticKey;
          if (nextSlash - pos === k.length && path.startsWith(k, pos)) {
            node = node.singleStaticChild;
            pos = nextPos;
            continue;
          }
          return null;
        } else {
          const seg = path.slice(pos, nextSlash);
          const sc = node.staticMap!.get(seg);
          if (sc === undefined) return null;
          node = sc;
          pos = nextPos;
          continue;
        }
      }

      if (node.paramChild !== null) {
        if (node.wildcardRouteId !== null) {
          const matched = this.searchTrie(node, path, pos, end);
          return matched !== null ? this.buildResult(matched) : null;
        }
        let nextSlash = path.indexOf("/", pos);
        if (nextSlash === -1) nextSlash = end;
        pNames.push(node.paramName!);
        pVals.push(path.slice(pos, nextSlash));
        node = node.paramChild;
        pos = nextSlash === end ? end + 1 : nextSlash + 1;
        continue;
      }

      if (node.wildcardRouteId !== null && pos < end) {
        pNames.push(node.wildcardParamName!);
        pVals.push(path.slice(pos, end));
        return this.buildResult(node.wildcardRouteId);
      }

      return null;
    }

    return null;
  }

  private buildResult(routeId: string): RouteMatch {
    const names = this.scratchNames;
    const vals = this.scratchVals;
    const len = names.length;
    if (len === 0) return { routeId, params: {} };
    if (len === 1) return { routeId, params: { [names[0]]: vals[0] } };
    if (len === 2) return { routeId, params: { [names[0]]: vals[0], [names[1]]: vals[1] } };
    const params: Record<string, string> = {};
    for (let i = 0; i < len; i++) {
      params[names[i]] = vals[i];
    }
    return { routeId, params };
  }

  private searchTrie(node: TrieNode, path: string, pos: number, end: number): string | null {
    if (pos > end) {
      return node.routeId;
    }

    let nextSlash = path.indexOf("/", pos);
    if (nextSlash === -1 || nextSlash > end) nextSlash = end;
    const nextPos = nextSlash === end ? end + 1 : nextSlash + 1;

    // 1. Static child
    if (node.singleStaticKey !== null) {
      const k = node.singleStaticKey;
      if (nextSlash - pos === k.length && path.startsWith(k, pos)) {
        const res = this.searchTrie(node.singleStaticChild!, path, nextPos, end);
        if (res !== null) return res;
      }
    } else if (node.staticMap !== null) {
      const sc = node.staticMap.get(path.slice(pos, nextSlash));
      if (sc !== undefined) {
        const res = this.searchTrie(sc, path, nextPos, end);
        if (res !== null) return res;
      }
    }

    // 2. Param child
    if (node.paramChild !== null) {
      const savedLen = this.scratchNames.length;
      this.scratchNames.push(node.paramName!);
      this.scratchVals.push(path.slice(pos, nextSlash));
      const res = this.searchTrie(node.paramChild, path, nextPos, end);
      if (res !== null) return res;
      this.scratchNames.length = savedLen;
      this.scratchVals.length = savedLen;
    }

    // 3. Wildcard suffix
    if (node.wildcardRouteId !== null && pos < end) {
      this.scratchNames.push(node.wildcardParamName!);
      this.scratchVals.push(path.slice(pos, end));
      return node.wildcardRouteId;
    }

    return null;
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
