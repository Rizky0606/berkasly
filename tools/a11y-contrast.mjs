// One-shot WCAG 2.1 contrast checker for Berkasly theme tokens (M4-10).
const tokens = {
  light: { bg: '#f5f7f8', surface: '#ffffff', surfaceMuted: '#eef2f3', text: '#172126', textMuted: '#5f6f76', accent: '#0d756b', accentStrong: '#07564f' },
  dark: { bg: '#11191c', surface: '#192326', surfaceMuted: '#223034', text: '#edf5f3', textMuted: '#a9b9ba', accent: '#61c7b7', accentStrong: '#9de1d5' }
};
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
let failures = 0;
for (const [theme, t] of Object.entries(tokens)) {
  const pairs = [
    ['text on surface', t.text, t.surface, 4.5],
    ['text on bg', t.text, t.bg, 4.5],
    ['muted on surface', t.textMuted, t.surface, 4.5],
    ['muted on bg', t.textMuted, t.bg, 4.5],
    ['muted on surfaceMuted', t.textMuted, t.surfaceMuted, 4.5],
    ['accent on surface', t.accent, t.surface, 4.5],
    ['accentStrong on surface', t.accentStrong, t.surface, 4.5],
    ['accent on bg', t.accent, t.bg, 4.5],
    ['text on accent (buttons)', t.surface, t.accent, 4.5],
    ['text on accentStrong', t.surface, t.accentStrong, 4.5]
  ];
  for (const [name, fg, bg, min] of pairs) {
    const r = ratio(fg, bg);
    const ok = r >= min;
    if (!ok) failures += 1;
    console.log(`${ok ? 'PASS' : 'FAIL'} ${theme}: ${name} ${r.toFixed(2)}:1 (min ${min})`);
  }
}
process.exitCode = failures === 0 ? 0 : 1;
