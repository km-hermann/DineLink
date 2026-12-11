// App configuration for backend host. Change BACKEND_HOST to your dev machine IP:port when testing on LAN.
(function () {
  window.APP_CONFIG = window.APP_CONFIG || {};
  // adjust this value when your dev machine IP changes
  // If the page is opened from another device on the LAN, prefer using location.hostname
  const autoHost = (location && location.hostname && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1')
    ? `${location.hostname}:3000`
    : null;

  window.APP_CONFIG.BACKEND_HOST = window.APP_CONFIG.BACKEND_HOST || autoHost || 'localhost:3000';

  // helper to build HTTP(s) backend URLs
  window.getBackendUrl = function (path = '/') {
    if (!path.startsWith('/')) path = '/' + path;
    const protocol = (location.protocol === 'https:') ? 'https:' : 'http:';
    return `${protocol}//${window.APP_CONFIG.BACKEND_HOST}${path}`;
  };

  // helper to build WS(s) URL
  window.getWsUrl = function () {
    const proto = (location.protocol === 'https:') ? 'wss:' : 'ws:';
    const token = sessionStorage.getItem('adminToken');
    const base = `${proto}//${window.APP_CONFIG.BACKEND_HOST}`;
    return token ? `${base}?token=${encodeURIComponent(token)}` : base;
  };

  // Attach the server-issued staff token to API requests and send cookies.
  // Guests do not receive a token, so public API routes remain unchanged.
  const nativeFetch = window.fetch.bind(window);
  window.dinelinkFetch = function (input, init = {}) {
    const token = sessionStorage.getItem('adminToken');
    const headers = new Headers(init.headers || {});
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
    return nativeFetch(input, {
      ...init,
      headers,
      credentials: init.credentials || 'include'
    });
  };
  window.fetch = window.dinelinkFetch;

  // Robust WebSocket connector: tries primary ws/wss and falls back to the alternate if the first fails.
  // handlers: { onopen, onmessage, onerror, onclose, onStatusChange }
  window.connectWebSocket = function (handlers = {}) {
    const primary = getWsUrl();
    const alt = primary.startsWith('ws:') ? primary.replace('ws:', 'wss:') : primary.replace('wss:', 'ws:');
    let currentWs = null;
    let retryCount = 0;
    let currentUrl = primary;
    let reconnectTimeout = null;
    let lastSeenRevision = 0;

    function setStatus(status, details = '') {
      if (handlers.onStatusChange) {
        handlers.onStatusChange(status, details);
      }
    }

    function connect() {
      if (currentWs) {
        currentWs.close();
      }

      console.log(`[WebSocket] Connecting to ${currentUrl}...`);
      setStatus('connecting', `Connecting to ${currentUrl}...`);

      const ws = new WebSocket(currentUrl);
      currentWs = ws;

      ws.onopen = (e) => {
        console.log(`[WebSocket] Connected to ${currentUrl} ✅`);
        retryCount = 0; // Reset on success
        setStatus('open', 'Connected');
        if (handlers.onopen) handlers.onopen(e);
      };

      ws.onmessage = (e) => {
        try {
          const message = JSON.parse(e.data);
          if (Number.isInteger(message.rev)) {
            if (lastSeenRevision > 0 && message.rev > lastSeenRevision + 1) {
              if (handlers.onresync) {
                handlers.onresync(lastSeenRevision, message.rev);
              } else {
                window.location.reload();
              }
            }
            lastSeenRevision = message.rev;
            window.dineLinkRevision = message.rev;
          }
        } catch {
          // The page-specific message handler reports malformed payloads.
        }
        if (handlers.onmessage) handlers.onmessage(e);
      };

      ws.onclose = (e) => {
        console.warn(`[WebSocket] Closed: ${e.reason || 'No reason'} (code: ${e.code})`);

        // Clean up current instance if it was the active one
        if (currentWs === ws) {
          currentWs = null;
        }

        if (handlers.onclose) handlers.onclose(e);

        // Auto-reconnect
        scheduleReconnect();
      };

      ws.onerror = (e) => {
        console.error('[WebSocket] Error occurred');
        // Close triggers onclose which handles the reconnect
        ws.close();
      };

      return ws;
    }

    function scheduleReconnect() {
      if (reconnectTimeout) clearTimeout(reconnectTimeout);

      // Exponential backoff: 1s, 2s, 4s, 8s... max 30s
      const delay = Math.min(1000 * Math.pow(2, retryCount), 30000);
      retryCount++;

      // Switch protocols on second attempt if primary failed immediately
      if (retryCount === 1) {
        currentUrl = alt;
      } else if (retryCount === 2) {
        currentUrl = primary; // Swap back to try again
      }

      console.log(`[WebSocket] Reconnecting in ${delay / 1000}s...`);
      setStatus('closed', `Disconnected. Retrying in ${delay / 1000}s...`);

      reconnectTimeout = setTimeout(() => {
        connect();
      }, delay);
    }

    return connect();
  };

  /**
   * Session Management for Multi-Client support
   */
  window.getSessionId = function () {
    let sid = localStorage.getItem('orderSessionId');
    if (!sid) {
      sid = 'sess_' + Math.random().toString(36).substring(2, 9) + '_' + Date.now().toString(36);
      localStorage.setItem('orderSessionId', sid);
    }
    return sid;
  };

  window.resetSessionId = function () {
    localStorage.removeItem('orderSessionId');
    localStorage.removeItem('cart');
    localStorage.removeItem('tableNumber');
    localStorage.removeItem('customerName');
    return window.getSessionId();
  };

  window.handleNewClient = function () {
    if (confirm("Starting a new session will clear your current active orders and cart from view. Proceed?")) {
      window.resetSessionId();
      location.href = 'home.html?welcome=true';
    }
  };
})();
