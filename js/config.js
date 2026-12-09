// Per-deck settings. Edit this file before class; no build step.
export const CONFIG = {
  brokers: [
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
  ],
  topicPrefix: 'wenzho/live-deck',
  openingSlide: 1,
  openingPrompt: '你想到哪句動畫角色的口頭禪？例：〜じゃ、〜でござる',
  // Deck page 4 contains 鄭（2007） and 正答率 (Korean 44.2% / Japanese 89.6%).
  // Presenter also scans the PDF and prefers a detected page over this fallback.
  poll: {
    slide: 4,
    autoCloseMs: 30000,
    question: '猜猜看：韓國人看日文原作的正答率是多少？',
    options: [
      { id: 'a', label: '約30%' },
      { id: 'b', label: '約45%', correct: true },
      { id: 'c', label: '約60%' },
      { id: 'd', label: '約75%' },
    ],
    answerNote: '正解 44.2%（日本人 89.6%）',
  },
  reactions: [
    { id: 'naruhodo', label: 'なるほど', burst: '💡' },
    { id: 'hee', label: 'へえ～', burst: '😮' },
    { id: 'qmark', label: '？', burst: '❓' },
  ],
  limits: {
    maxChars: 40,
    messageGapMs: 5000,
    reactionGapMs: 1200,
    maxOnScreen: 6,
  },
  badWords: [
    'fuck', 'shit', 'bitch', 'asshole', 'cunt', 'dick', 'bastard',
    '傻逼', '傻b', '白癡', '白痴', '他媽', '他妈', '媽的', '妈的', '操你', '幹你', '干你', '王八蛋', '去死',
    'くそ', 'クソ', 'しね', '死ね', 'まんこ', 'ちんこ', 'チンポ', 'おまんこ',
  ],
};

export function loadConfig() {
  const cfg = structuredClone(CONFIG);
  const q = new URLSearchParams(location.search);
  if (q.get('transport') === 'local') {
    if (q.has('rateMs')) {
      const n = Number(q.get('rateMs'));
      if (Number.isFinite(n) && n >= 0 && n <= 60000) {
        cfg.limits.messageGapMs = n;
        cfg.limits.reactionGapMs = n === 0 ? 0 : Math.min(cfg.limits.reactionGapMs, n);
      }
    }
    if (q.has('pollMs')) {
      const n = Number(q.get('pollMs'));
      if (Number.isFinite(n) && n >= 200 && n <= 120000) cfg.poll.autoCloseMs = n;
    }
  }
  return cfg;
}

export function detectMode() {
  return new URLSearchParams(location.search).get('transport') === 'local' ? 'local' : 'mqtt';
}
