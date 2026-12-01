const utf8Encoder = new TextEncoder();

export function safeName(title, maxBytes = 200) {
  const clean = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim();
  let truncated = '';
  let bytes = 0;
  for (const ch of clean) {
    const chBytes = utf8Encoder.encode(ch).length;
    if (bytes + chBytes > maxBytes) break;
    truncated += ch;
    bytes += chBytes;
  }
  const name = truncated.replace(/[ .]+$/, '') || '스캔 문서';
  return /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³]) *(?:\.|$)/i.test(name) ? `_${name}` : name;
}
