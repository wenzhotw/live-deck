export function renderQr(el, text) {
  el.replaceChildren();
  const qrcode = globalThis.qrcode;
  if (!text || typeof qrcode !== 'function') return;
  try {
    if (qrcode.stringToBytesFuncs?.['UTF-8']) {
      qrcode.stringToBytes = qrcode.stringToBytesFuncs['UTF-8'];
    }
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const wrap = document.createElement('div');
    wrap.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    const svg = wrap.querySelector('svg');
    if (svg) el.appendChild(svg);
  } catch (err) {
    console.error(err);
  }
}
