const COLORS = ['#fff', '#ffe56a', '#b8f3ff', '#ffd0ea'];

export function createDanmaku(layer, maxOnScreen = 6) {
  const queue = [];
  let active = 0;
  const duration = 9000;
  const lanes = [
    { y: '2%', busyUntil: 0 },
    { y: '9%', busyUntil: 0 },
    { y: '16%', busyUntil: 0 },
    { y: '76%', busyUntil: 0 },
    { y: '83%', busyUntil: 0 },
    { y: '90%', busyUntil: 0 },
  ];

  function burst(emoji) {
    for (let i = 0; i < 7; i++) {
      const el = document.createElement('span');
      el.className = 'burst';
      el.textContent = emoji;
      el.style.left = (28 + Math.random() * 44) + '%';
      el.style.top = (32 + Math.random() * 30) + '%';
      layer.appendChild(el);
      el.addEventListener('animationend', () => el.remove());
    }
  }

  function spawn(item, lane) {
    const el = document.createElement('div');
    el.className = 'danmaku-item' + (item.kind === 'reaction' ? ' reaction' : '');
    el.style.top = lane.y;
    el.style.color = item.kind === 'reaction' ? '#ffe56a' : COLORS[active % COLORS.length];
    el.style.animationDuration = duration + 'ms';
    el.textContent = item.text;
    layer.appendChild(el);
    if (item.burst) burst(item.burst);
    el.addEventListener('animationend', () => {
      el.remove();
      active = Math.max(0, active - 1);
      pump();
    });
  }

  function pump() {
    if (!queue.length || active >= maxOnScreen) return;
    const now = performance.now();
    let lane = lanes.find((item) => item.busyUntil <= now);
    if (!lane) {
      const next = Math.min(...lanes.map((item) => item.busyUntil));
      setTimeout(pump, Math.max(30, next - now));
      return;
    }
    const item = queue.shift();
    active += 1;
    lane.busyUntil = now + duration * 0.36;
    spawn(item, lane);
    if (queue.length) pump();
  }

  return {
    push(item) {
      if (queue.length > 24) queue.shift();
      queue.push(item);
      pump();
    },
    fadeAll() {
      queue.length = 0;
      layer.querySelectorAll('.danmaku-item').forEach((el) => el.classList.add('out'));
      setTimeout(() => {
        layer.querySelectorAll('.danmaku-item.out').forEach((el) => el.remove());
        active = layer.querySelectorAll('.danmaku-item').length;
      }, 700);
    },
    clear() {
      queue.length = 0;
      layer.replaceChildren();
      active = 0;
      lanes.forEach((lane) => { lane.busyUntil = 0; });
    },
  };
}
