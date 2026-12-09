const ZERO_WIDTH = /[\u200B-\u200D\uFEFF\u2060\u180E\u00AD]/g;
const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|io|tw|jp|cn|me|co|xyz)\b)/i;

export function normalize(raw) {
  return String(raw ?? '')
    .replace(ZERO_WIDTH, '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .replace(/\s+/g, ' ');
}

export function moderate(raw, { maxChars = 40, badWords = [] } = {}) {
  const text = normalize(raw);
  if (!text) return { ok: false, reason: 'empty' };
  if (Array.from(text).length > maxChars) return { ok: false, reason: 'long' };
  const folded = text.toLowerCase();
  if (URL_RE.test(folded)) return { ok: false, reason: 'url' };
  for (const word of badWords) {
    const n = normalize(word).toLowerCase();
    if (!n) continue;
    if (/^[a-z0-9]+$/.test(n)) {
      if (new RegExp(`(^|[^a-z0-9])${n}([^a-z0-9]|$)`, 'i').test(folded)) {
        return { ok: false, reason: 'word' };
      }
    } else if (folded.includes(n)) {
      return { ok: false, reason: 'word' };
    }
  }
  return { ok: true, text };
}

export function tooSoon(last, now, gap) {
  if (!gap) return false;
  return !!last && now - last < gap;
}

export function randomId(len) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

export function reasonText(reason) {
  if (reason === 'long') return '最多 40 字';
  if (reason === 'empty') return '請輸入內容';
  if (reason === 'rate') return '請稍候再送';
  return '此內容無法送出';
}
