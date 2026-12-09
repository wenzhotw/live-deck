/**
 * Realtime transport. Audience publishes events; the presenter publishes
 * retained room state. Swap Firebase later by implementing the same methods:
 *   connect(), publish(topic, obj, {retain}), subscribe(topic, fn) -> unsub,
 *   onStatus(fn) with 'online' | 'offline' | 'connecting'.
 */

const LOCAL_CHANNEL = 'livedeck-local';

function parsePayload(payload) {
  if (typeof payload === 'string') {
    try { return JSON.parse(payload); } catch { return null; }
  }
  if (payload && typeof payload === 'object' && !ArrayBuffer.isView(payload)) return payload;
  try {
    const text = typeof payload?.toString === 'function' && !ArrayBuffer.isView(payload)
      ? payload.toString()
      : new TextDecoder().decode(payload);
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function createLocalTransport() {
  let bc = null;
  const handlers = new Map();
  const statusFns = new Set();
  let status = 'offline';

  function setStatus(next) {
    status = next;
    statusFns.forEach((fn) => fn(status));
  }

  function dispatch(topic, payload) {
    const msg = typeof payload === 'string' || ArrayBuffer.isView(payload) ? parsePayload(payload) : payload;
    if (!msg || !handlers.has(topic)) return;
    handlers.get(topic).forEach((fn) => {
      try { fn(msg); } catch (err) { console.error(err); }
    });
  }

  return {
    async connect() {
      bc = new BroadcastChannel(LOCAL_CHANNEL);
      bc.onmessage = (event) => {
        const data = event.data || {};
        if (data.topic) dispatch(data.topic, data.payload);
      };
      setStatus('online');
    },
    publish(topic, message, opts = {}) {
      const payload = JSON.stringify(message);
      if (opts.retain) localStorage.setItem('ldretain:' + topic, payload);
      dispatch(topic, message);
      bc?.postMessage({ topic, payload });
    },
    subscribe(topic, handler) {
      if (!handlers.has(topic)) handlers.set(topic, new Set());
      handlers.get(topic).add(handler);
      const raw = localStorage.getItem('ldretain:' + topic);
      if (raw) {
        queueMicrotask(() => {
          if (!handlers.get(topic)?.has(handler)) return;
          const msg = parsePayload(raw);
          if (msg) handler(msg);
        });
      }
      return () => handlers.get(topic)?.delete(handler);
    },
    onStatus(fn) {
      statusFns.add(fn);
      fn(status);
    },
  };
}

function connectFirst(brokers) {
  const mqtt = globalThis.mqtt;
  if (!mqtt?.connect) return Promise.reject(new Error('mqtt missing'));
  return new Promise((resolve, reject) => {
    let index = 0;
    const attempt = () => {
      if (index >= brokers.length) {
        reject(new Error('all brokers failed'));
        return;
      }
      const url = brokers[index++];
      let settled = false;
      let client;
      const fail = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { client?.end(true); } catch { /* ignore */ }
        attempt();
      };
      const timer = setTimeout(fail, 8000);
      try {
        client = mqtt.connect(url, {
          clientId: 'ld' + Math.random().toString(16).slice(2, 12),
          clean: true,
          reconnectPeriod: 0,
          connectTimeout: 7000,
          keepalive: 30,
          protocolVersion: 4,
        });
      } catch {
        fail();
        return;
      }
      client.on('error', () => {});
      client.once('connect', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.options.reconnectPeriod = 2000;
        resolve(client);
      });
      client.once('close', () => { if (!settled) fail(); });
    };
    attempt();
  });
}

function createMqttTransport(brokers) {
  let client = null;
  let status = 'connecting';
  let connecting = false;
  const statusFns = new Set();
  const subs = new Map();

  function setStatus(next) {
    status = next;
    statusFns.forEach((fn) => fn(status));
  }

  function resubscribe() {
    if (!client?.connected) return;
    for (const topic of subs.keys()) client.subscribe(topic);
  }

  async function connect() {
    if (connecting) return;
    connecting = true;
    setStatus('connecting');
    try {
      client = await connectFirst(brokers);
      client.on('message', (topic, buf) => {
        const msg = parsePayload(buf);
        if (!msg) return;
        subs.get(topic)?.forEach((fn) => {
          try { fn(msg); } catch (err) { console.error(err); }
        });
      });
      client.on('connect', () => { setStatus('online'); resubscribe(); });
      client.on('reconnect', () => setStatus('connecting'));
      client.on('offline', () => setStatus('offline'));
      client.on('close', () => { if (status !== 'connecting') setStatus('offline'); });
      client.on('error', () => {});
      setStatus('online');
      resubscribe();
    } catch {
      setStatus('offline');
      setTimeout(() => { connecting = false; connect(); }, 5000);
      connecting = false;
      return;
    }
    connecting = false;
  }

  return {
    connect,
    publish(topic, message, opts = {}) {
      if (!client?.connected) return;
      client.publish(topic, JSON.stringify(message), {
        qos: opts.retain ? 1 : 0,
        retain: !!opts.retain,
      });
    },
    subscribe(topic, handler) {
      if (!subs.has(topic)) {
        subs.set(topic, new Set());
        if (client?.connected) client.subscribe(topic);
      }
      subs.get(topic).add(handler);
      return () => subs.get(topic)?.delete(handler);
    },
    onStatus(fn) {
      statusFns.add(fn);
      fn(status);
    },
  };
}

export function createTransport(mode, brokers) {
  if (mode === 'local') return createLocalTransport();
  return createMqttTransport(brokers);
}
