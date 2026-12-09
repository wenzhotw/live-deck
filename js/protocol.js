import { randomId } from './moderation.js';

export function cleanRoom(raw) {
  return String(raw || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
}

export function topicsFor(prefix, room) {
  const base = `${prefix}/${room}`;
  return { inbox: `${base}/in`, state: `${base}/state`, ledger: `${base}/ledger` };
}

export function deviceId() {
  const q = new URLSearchParams(location.search);
  if (q.get('transport') === 'local' && q.get('device')) {
    const id = ('d' + q.get('device').toLowerCase().replace(/[^a-z0-9]/g, '')).slice(0, 40);
    if (/^d[a-z0-9]{8,40}$/.test(id)) return id;
  }
  const key = 'livedeck:device';
  let id = localStorage.getItem(key);
  if (!id || !/^d[a-z0-9]{8,40}$/.test(id)) {
    id = 'd' + randomId(16);
    localStorage.setItem(key, id);
  }
  return id;
}

export function audienceLink(room) {
  const url = new URL('join.html', location.href);
  url.hash = '';
  url.search = '';
  url.searchParams.set('room', room);
  const src = new URLSearchParams(location.search);
  for (const key of ['transport', 'rateMs']) {
    if (src.get(key)) url.searchParams.set(key, src.get(key));
  }
  return url.toString();
}

export function emptyLedger() {
  return { pollVotes: {}, upvotes: {}, msgAt: {}, reactAt: {}, seen: {} };
}
