const INSTALLED = Symbol.for("dripworld.intercept");
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const BODY_HEADERS = ["content-encoding", "content-language", "content-location", "content-type", "content-length"];
const SENSITIVE_HEADERS = ["authorization", "cookie", "proxy-authorization"];
const MAX_REDIRECTS = 20;

function isLoopbackHost(hostname) {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "localhost." || host.endsWith(".localhost") || host === "[::1]") {
    return true;
  }
  if (/^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/.test(host)) {
    return true;
  }
  return /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(host);
}

function gatewayOrigin() {
  const raw = process.env.DW_GATEWAY?.trim() || "3110";
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid DW_GATEWAY port: ${raw}`);
  }
  return `http://127.0.0.1:${port}`;
}

if (typeof globalThis.fetch === "function" && !globalThis.fetch[INSTALLED]) {
  const origFetch = globalThis.fetch;

  function sendHop(url, method, headers, body, signal, redirect, extraInit) {
    const loopback = isLoopbackHost(url.hostname);
    const targetUrl = loopback ? url.href : `${gatewayOrigin()}${url.pathname}${url.search}`;
    const hopHeaders = new Headers(headers);
    if (!loopback) hopHeaders.set("x-dw-host", url.host);

    const hopInit = {
      ...(extraInit ?? {}),
      method,
      headers: hopHeaders,
      redirect,
    };
    if (signal !== undefined && signal !== null) hopInit.signal = signal;
    else delete hopInit.signal;
    if (body !== undefined && body !== null) {
      hopInit.body = body;
      hopInit.duplex = extraInit?.duplex ?? "half";
    } else {
      delete hopInit.body;
      delete hopInit.duplex;
    }
    return origFetch(targetUrl, hopInit);
  }

  async function interceptedFetch(input, init) {
    const isRequest = input instanceof Request;
    const rawUrl = isRequest ? input.url : String(input);
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      return origFetch(input, init);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return origFetch(input, init);
    }
    if (url.username || url.password) {
      throw new TypeError("Request cannot be constructed from a URL that includes credentials");
    }

    const redirect = init?.redirect ?? (isRequest ? input.redirect : "follow");
    if (isLoopbackHost(url.hostname) && redirect !== "follow") {
      return origFetch(input, init);
    }

    const method = init?.method ?? (isRequest ? input.method : "GET");
    const baseHeaders = new Headers(init?.headers !== undefined ? init.headers : isRequest ? input.headers : undefined);
    const signal = init?.signal !== undefined ? init.signal : isRequest ? input.signal : undefined;
    let currentBody = init?.body !== undefined ? init.body : isRequest ? input.body : undefined;

    if (redirect !== "follow") {
      return sendHop(url, method, baseHeaders, currentBody, signal, redirect, init);
    }

    let currentUrl = url;
    let currentMethod = method;
    let currentHeaders = baseHeaders;
    let usingRequestBody = isRequest && init?.body === undefined && input.body !== null;
    let redirects = 0;

    for (;;) {
      if (signal?.aborted) {
        if (usingRequestBody) input.body?.cancel().catch(() => {});
        throw signal.reason;
      }

      const hopBody = usingRequestBody ? input.clone().body : currentBody;
      let response;
      try {
        response = await sendHop(currentUrl, currentMethod, currentHeaders, hopBody, signal, "manual", init);
      } catch (error) {
        if (usingRequestBody) input.body?.cancel().catch(() => {});
        throw error;
      }

      const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get("location") : null;
      if (location === null) {
        if (usingRequestBody) input.body?.cancel().catch(() => {});
        return response;
      }

      let nextUrl;
      try {
        nextUrl = new URL(location, currentUrl);
      } catch {
        if (usingRequestBody) input.body?.cancel().catch(() => {});
        return response;
      }

      if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
        await response.body?.cancel().catch(() => {});
        if (usingRequestBody) input.body?.cancel().catch(() => {});
        throw new TypeError(`Redirect to unsupported protocol: ${nextUrl.protocol}`);
      }

      redirects += 1;
      if (redirects > MAX_REDIRECTS) {
        await response.body?.cancel().catch(() => {});
        if (usingRequestBody) input.body?.cancel().catch(() => {});
        throw new TypeError("redirect count exceeded");
      }

      await response.body?.cancel().catch(() => {});

      const upper = currentMethod.toUpperCase();
      if (
        ((response.status === 301 || response.status === 302) && upper === "POST") ||
        (response.status === 303 && upper !== "GET" && upper !== "HEAD")
      ) {
        currentMethod = "GET";
        currentBody = undefined;
        if (usingRequestBody) {
          input.body?.cancel().catch(() => {});
          usingRequestBody = false;
        }
        currentHeaders = new Headers(currentHeaders);
        for (const name of BODY_HEADERS) currentHeaders.delete(name);
      }

      if (nextUrl.origin !== currentUrl.origin) {
        currentHeaders = new Headers(currentHeaders);
        for (const name of SENSITIVE_HEADERS) currentHeaders.delete(name);
      }

      currentUrl = nextUrl;
    }
  }

  Object.defineProperty(interceptedFetch, INSTALLED, { value: true });
  globalThis.fetch = interceptedFetch;
}
