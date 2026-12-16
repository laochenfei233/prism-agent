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
  var storagePrefix = 'prism-peer:' + device + ':';
  function isolateStorage() {
    if (typeof Storage === 'undefined') return;
    var proto = Storage.prototype;
    var getItem = proto.getItem;
    var setItem = proto.setItem;
    var removeItem = proto.removeItem;
    var clear = proto.clear;
    var keyAt = proto.key;
    var lengthDescriptor = Object.getOwnPropertyDescriptor(proto, 'length');
    if (!getItem || !setItem || !removeItem || !clear || !keyAt || !lengthDescriptor || !lengthDescriptor.get) return;
    function prefixedKeys(storage) {
      var result = [];
      var total = lengthDescriptor.get.call(storage);
      for (var index = 0; index < total; index += 1) {
        var key = keyAt.call(storage, index);
        if (key !== null && key.indexOf(storagePrefix) === 0) result.push(key);
      }
      return result;
    }
    proto.getItem = function (name) { return getItem.call(this, storagePrefix + String(name)); };
    proto.setItem = function (name, value) { return setItem.call(this, storagePrefix + String(name), String(value)); };
    proto.removeItem = function (name) { return removeItem.call(this, storagePrefix + String(name)); };
    proto.clear = function () {
      var keys = prefixedKeys(this);
      for (var index = 0; index < keys.length; index += 1) removeItem.call(this, keys[index]);
    };
    proto.key = function (index) {
      var key = prefixedKeys(this)[index];
      return key === undefined ? null : key.slice(storagePrefix.length);
    };
    Object.defineProperty(proto, 'length', { configurable: true, get: function () { return prefixedKeys(this).length; } });
  }
  isolateStorage();
  var pendingSession = params.get('prism-peer-session') || null;
  globalThis.__PRISM_PEER_VIEWER__ = {
    deviceId: device,
    takeSession: function () {
      var value = pendingSession;
      pendingSession = null;
      return value;
    },
    peekSession: function () { return pendingSession; }
  };
  if (typeof addEventListener === 'function') {
    addEventListener('message', function (event) {
      if (event.origin !== location.origin) return;
      var data = event.data;
      if (!data || typeof data !== 'object' || data.type !== 'prism-peer:open-session') return;
      if (data.deviceId !== undefined && data.deviceId !== device) return;
      if (typeof data.sessionId !== 'string' || data.sessionId.length === 0 || data.sessionId.length > 200) return;
      pendingSession = data.sessionId;
      if (typeof CustomEvent === 'function' && typeof globalThis.dispatchEvent === 'function') {
        globalThis.dispatchEvent(new CustomEvent('prism-peer:session-request', { detail: data.sessionId }));
      }
    });
  }
  var nativeFetch = globalThis.fetch.bind(globalThis);
  function installTargetBadge() {
    var badgeId = 'prism-peer-target-badge';
    var badge = null;
    var lastConnectedAt = null;
    var deviceName = device;
    var online = true;
    function languageIsChinese() {
      var lang = (navigator.languages && navigator.languages[0]) || navigator.language || 'en';
      return String(lang).toLowerCase().indexOf('zh') === 0;
    }
    function render() {
      if (!document.body) return;
      if (badge === null) {
        badge = document.getElementById(badgeId);
        if (badge === null) {
          badge = document.createElement('div');
          badge.id = badgeId;
          badge.setAttribute('role', 'status');
          badge.style.position = 'fixed';
          badge.style.right = '12px';
          badge.style.bottom = '12px';
          badge.style.zIndex = '2147483647';
          badge.style.maxWidth = '46vw';
          badge.style.padding = '4px 10px';
          badge.style.borderRadius = '999px';
          badge.style.font = '12px/1.4 system-ui, -apple-system, sans-serif';
          badge.style.pointerEvents = 'none';
          badge.style.boxShadow = '0 4px 18px rgba(0,0,0,.25)';
          document.body.appendChild(badge);
        }
      }
      var zh = languageIsChinese();
      var label;
      if (online) {
        badge.style.background = 'rgba(17,24,39,.92)';
        badge.style.color = '#fff';
        label = (zh ? '执行端：' : 'Runs on: ') + deviceName;
      } else {
        badge.style.background = 'rgba(180,35,24,.94)';
        badge.style.color = '#fff';
        var when = lastConnectedAt === null ? '' : new Date(lastConnectedAt).toLocaleTimeString();
        label = (zh ? '远端 ' + deviceName + ' 已断开' : 'Remote ' + deviceName + ' disconnected')
          + (when ? (zh ? ' · 最后更新 ' : ' · last update ') + when : '');
      }
      badge.textContent = label;
      badge.setAttribute('data-prism-peer-target', device);
      badge.setAttribute('data-prism-peer-state', online ? 'connected' : 'offline');
    }
    function refresh() {
      nativeFetch('/api/peer/status', { credentials: 'same-origin' }).then(function (response) {
        return response.json();
      }).then(function (status) {
        if (status && typeof status === 'object' && Array.isArray(status.devices)) {
          var entry = null;
          for (var index = 0; index < status.devices.length; index += 1) {
            if (status.devices[index] && status.devices[index].key && status.devices[index].key.id === device) {
              entry = status.devices[index];
              break;
            }
          }
          if (entry && entry.key && typeof entry.key.name === 'string') deviceName = entry.key.name;
          var nextOnline = !!(entry && entry.connected === true);
          if (nextOnline) lastConnectedAt = Date.now();
          online = nextOnline;
        }
        render();
      }).catch(function () {
        online = false;
        render();
      });
    }
    refresh();
    setInterval(refresh, 3000);
  }
  if (typeof document !== 'undefined' && typeof document.createElement === 'function'
    && typeof document.addEventListener === 'function' && typeof navigator !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installTargetBadge);
    else installTargetBadge();
  }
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
    // The local Host returns the remote Response itself (status, headers, bytes),
    // so pass it straight through instead of decoding a JSON envelope.
    return nativeFetch('/api/peer/forward', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId: device,
        path: path,
        method: (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET',
        headers: headers,
        body: body
      }),
      signal: init && init.signal
    }).then(function (response) {
      if (response.ok) return response;
      return response.text().then(function (text) {
        var message = 'peer request failed: HTTP ' + response.status;
        try {
          var parsed = JSON.parse(text);
          if (parsed && typeof parsed.error === 'string') message = parsed.error;
          else if (parsed && parsed.error && typeof parsed.error.message === 'string') message = parsed.error.message;
        } catch (error) {
          // Non-JSON failure body keeps the status message.
        }
        var rpcId = null;
        try {
          var incoming = typeof body === 'string' ? JSON.parse(body) : null;
          if (incoming && typeof incoming.rpcId === 'string') rpcId = incoming.rpcId;
        } catch (error) {
          // Non-RPC requests keep their HTTP failure status.
        }
        if (rpcId === null) {
          return new Response(text, { status: response.status, headers: response.headers });
        }
        return new Response(JSON.stringify({
          type: 'server-response',
          rpcId: rpcId,
          result: { ok: false, error: { code: 'gateway/internal', message: message, details: {} } }
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      });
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
    var url = new URL(String(input && typeof input === 'object' && 'url' in input ? input.url : input), document.baseURI);
    if (url.origin !== location.origin) return oldFetch.call(globalThis, input, init);
    var path = url.pathname + url.search;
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
