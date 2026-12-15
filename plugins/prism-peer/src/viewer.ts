/**
 * Same-origin viewer carrier. An index request with `?prism-peer=<device>`
 * routes the Prism client's RPC and Gateway streams through the local Host,
 * which forwards them over the authenticated Peer link.
 */
export const PEER_QUERY_PARAM = 'prism-peer'

/** The inline script that installs `__DSH_TRANSPORT__` for a peer viewer page. */
export const VIEWER_CARRIER_SCRIPT = `
(function () {
  var params = new URL(location.href).searchParams;
  var device = params.get('prism-peer');
  if (!device) return;
  var nativeFetch = globalThis.fetch.bind(globalThis);
  var nextStreamId = (crypto.getRandomValues(new Uint32Array(1))[0] || 1) % 0x7fffffff;
  function absolutePath(input) {
    var raw = input && typeof input === 'object' && 'url' in input ? input.url : String(input);
    var url = new URL(raw, document.baseURI);
    return url.pathname + url.search;
  }
  function post(path, body, signal) {
    return nativeFetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal
    }).then(function (response) {
      return response.json().then(function (value) {
        if (!response.ok || value.error) throw new Error(value.error || ('peer request failed: HTTP ' + response.status));
        return value;
      });
    });
  }
  function forwardFetch(input, init) {
    var path = absolutePath(input);
    var headers = {};
    var source = input && typeof input === 'object' && 'headers' in input ? input.headers : null;
    if (source && typeof source.forEach === 'function') source.forEach(function (value, key) { headers[key] = value; });
    if (init && init.headers) {
      var target = init.headers;
      if (typeof target.forEach === 'function') target.forEach(function (value, key) { headers[key] = value; });
      else if (Array.isArray(target)) target.forEach(function (pair) { headers[pair[0]] = pair[1]; });
      else Object.keys(target).forEach(function (key) { headers[key] = target[key]; });
    }
    var body = init && init.body !== undefined ? init.body : (input && typeof input === 'object' && 'body' in input ? input.body : undefined);
    if (body !== undefined && typeof body !== 'string') body = new TextDecoder().decode(body instanceof ArrayBuffer ? new Uint8Array(body) : body);
    return post('/api/peer/forward', {
      deviceId: device,
      path: path,
      method: (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET',
      headers: headers,
      body: body
    }, init && init.signal).then(function (answer) {
      var bytes = answer.body ? Uint8Array.from(atob(answer.body), function (c) { return c.charCodeAt(0); }) : null;
      return new Response(bytes, { status: answer.status, headers: answer.headers || {} });
    });
  }
  var fetchCall = function (input, init) {
    return forwardFetch(input, init || {});
  };
  var openStream = function (endpoint, payload, signal, uplink) {
    return {
      async *[Symbol.asyncIterator]() {
        var streamId = 'viewer-' + (nextStreamId++);
        await post('/api/peer/stream', { deviceId: device, op: 'open', streamId: streamId, endpoint: endpoint, payload: payload }, signal);
        try {
          for (;;) {
            if (signal && signal.aborted) return;
            var frame = await post('/api/peer/stream', { deviceId: device, op: 'next', streamId: streamId }, signal);
            if (frame.pending === true) continue;
            if (frame.done === true) return;
            if (frame.error) throw new Error(frame.error);
            yield frame.value;
          }
        } finally {
          try { await post('/api/peer/stream', { deviceId: device, op: 'cancel', streamId: streamId }); } catch (e) {}
        }
      }
    };
  };
  globalThis.__DSH_TRANSPORT__ = { fetch: fetchCall, openStream: openStream };
  var oldFetch = globalThis.fetch;
  globalThis.fetch = function (input, init) {
    var path = absolutePath(input);
    if (path.indexOf('/api/') === 0 && path.indexOf('/api/peer/') !== 0) return forwardFetch(input, init || {});
    return oldFetch.call(globalThis, input, init);
  };
})();
`;

/** Inject the viewer carrier into one index document; it is inert without the query parameter. */
export function injectViewerCarrier(html: string): string {
  if (!html.includes('</head>')) return html
  return html.replace('</head>', `<script>${VIEWER_CARRIER_SCRIPT}</script></head>`)
}
