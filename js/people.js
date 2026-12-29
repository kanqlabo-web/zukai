// 人ごとの色とアイコン（コメント・提案・同時に開いている人で共通。同じ人はどこでも同じ色）
import { h } from './vdom.js';
import { S, rerender } from './state.js';
import { profileOf } from './access.js';

// 白い紙の上の文字にも使うので、濃いめの色だけ。文字の飾りの色（赤・青・ピンク）とまぎらわしい色は入れない
const COLORS = ['#188038', '#c2550a', '#8430ce', '#007b83', '#b80672', '#827000', '#0277bd', '#7b4a32', '#546e7a'];
const hash = (s, n = COLORS.length) => { let x = 0; for (const c of s) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x % n; };

// ライブラリーのメンバー（participants の順）に、なるべく重ならないように割り当てる。
// 並びは全員同じなので、だれの画面でも同じ色になる。メンバーでない人（ドキュメントから写したコメントの人など）は名前から、メンバーが使っていない色の中で決める
let made = { key: null, map: {}, free: COLORS };
function assigned() {
  const d = S.d || {}, work = d.work || (d.print && d.print.work); // 閲覧モード・書き出しでは print の中
  const ps = (work && work.participants) || [];
  const key = ps.join('\n');
  if (made.key !== key) {
    const map = {}, used = COLORS.map(() => 0);
    for (const e of ps) {
      const min = Math.min(...used);
      let i = hash(e);
      while (used[i] > min) i = (i + 1) % COLORS.length;
      used[i]++;
      map[e] = COLORS[i];
    }
    const free = COLORS.filter((c, i) => !used[i]);
    made = { key, map, free: free.length ? free : COLORS };
  }
  return made;
}
// ---------- アイコンの写真の色 ----------
// 写真でいちばん目立つ色を、白い紙の上でも読める濃さにして、その人の色にする（写真ごとに1回だけ計算し、このブラウザに覚える）
const TONE_KEY = 'zukai.tones1';
let tones = {};
try { tones = JSON.parse(localStorage.getItem(TONE_KEY)) || {}; } catch (e) { /* 覚えられない */ }
const asked = new Set();
function toneOf(src) {
  if (src in tones) return tones[src];
  if (asked.has(src)) return '';
  asked.add(src);
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.referrerPolicy = 'no-referrer';
  img.onload = () => {
    try { tones[src] = toneFrom(img); } catch (e) { return; } // 色を読めない写真は、割り当てた色のまま
    const ks = Object.keys(tones);
    if (ks.length > 200) for (const k of ks.slice(0, ks.length - 200)) delete tones[k];
    try { localStorage.setItem(TONE_KEY, JSON.stringify(tones)); } catch (e) { /* 覚えられない */ }
    if (tones[src]) rerender();
  };
  // 画面のアイコンとは別の大きさで取る（そちらのキャッシュは色を読めないことがある）
  img.src = src.replace(/=s\d+(-c)?$/, '=s48-c');
  return '';
}
function toneFrom(img) {
  const N = 32, cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(img, 0, 0, N, N);
  const px = cx.getImageData(0, 0, N, N).data;
  const bins = Array.from({ length: 24 }, () => ({ w: 0, x: 0, y: 0, s: 0 }));
  let seen = 0, vivid = 0;
  for (let i = 0; i < N * N; i++) {
    // アイコンは丸く切り抜かれるので、円の外は見ない
    if (Math.hypot((i % N) - N / 2 + 0.5, Math.floor(i / N) - N / 2 + 0.5) > N / 2 || px[i * 4 + 3] < 128) continue;
    seen++;
    const [hue, sat, lig] = toHsl(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
    const chroma = sat * (1 - Math.abs(2 * lig - 1));
    if (chroma < 0.15) continue;
    vivid++;
    // 顔写真がみんな同じ茶色にならないように、肌の色は軽く数える
    const w = chroma * (hue >= 8 && hue <= 42 && sat < 0.75 ? 0.25 : 1), b = bins[Math.floor(hue / 15) % 24], a = hue * Math.PI / 180;
    b.w += w; b.x += w * Math.cos(a); b.y += w * Math.sin(a); b.s += w * sat;
  }
  if (!seen || vivid / seen < 0.08) return ''; // 白黒に近い写真
  const top = bins.reduce((m, b) => (b.w > m.w ? b : m));
  const hue = (Math.atan2(top.y, top.x) * 180 / Math.PI + 360) % 360, sat = Math.min(0.85, Math.max(0.4, top.s / top.w));
  let c = [0, 0, 0];
  for (let l = 0.45; l > 0.1; l -= 0.02) { c = toRgb(hue, sat, l); if (1.05 / (lum(c) + 0.05) >= 4.8) break; }
  return '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
}
function toHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const M = Math.max(r, g, b), m = Math.min(r, g, b), d = M - m, l = (M + m) / 2;
  if (!d) return [0, 0, l];
  const x = M === r ? ((g - b) / d + 6) % 6 : M === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [x * 60, d / (1 - Math.abs(2 * l - 1)), l];
}
function toRgb(hue, s, l) {
  const f = (n) => { const k = (n + hue / 30) % 12; return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return [f(0), f(8), f(4)];
}
const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

// ---------- 人の色とアイコン ----------
const photoOf = (email) => (!email || !email.includes('@') ? '' : S.user && S.user.email === email ? S.user.photo || '' : profileOf(email, rerender).photo || '');
export function colorOf(id) {
  id = String(id || '');
  const src = photoOf(id), tone = src ? toneOf(src) : '';
  if (tone) return tone;
  const { map, free } = assigned();
  return map[id] || free[hash(id, free.length)];
}
// by：{ name, email }。ドキュメントから写したコメントは email が空なので、ライブラリーのメンバーに同じ名前の人が
// 1人だけいれば、その人とみなす（アイコンと色だけ。編集・削除の権限には使わない）
const plain = (n) => String(n || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
function emailOf(by) {
  if (!by) return '';
  if (by.email) return by.email;
  const n = plain(by.name);
  if (!by.copied || !n) return '';
  const hit = Object.keys(assigned().map).filter((e) => plain(S.user && S.user.email === e ? S.user.name : profileOf(e, rerender).name) === n);
  return hit.length === 1 ? hit[0] : '';
}
export const colorBy = (by) => colorOf(emailOf(by) || (by && by.name));
export const myColor = () => colorOf(S.user && S.user.email);
// アカウントの写真（まわりにその人の色の輪）。写真がない・読めないときは、その人の色の丸に頭文字
export function Avatar(by, cls = 'cmt-av') {
  const n = (by && (by.name || by.email)) || '?', src = photoOf(emailOf(by)), c = colorBy(by);
  return h('span', { class: cls + (src ? ' has-photo' : ''), 'aria-hidden': 'true', style: { background: c, '--who': c } }, [...n][0],
    src ? h('img', { key: src, src, alt: '', referrerpolicy: 'no-referrer', onerror: (e) => { e.target.style.display = 'none'; } }) : null);
}
