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
export function colorOf(id) {
  id = String(id || '');
  const { map, free } = assigned();
  return map[id] || free[hash(id, free.length)];
}
// by：{ name, email }。写したコメントは email が空
export const colorBy = (by) => colorOf(by && (by.email || by.name));
export const myColor = () => colorOf(S.user && S.user.email);

function photoOf(by) {
  const email = by && by.email;
  if (!email) return '';
  if (S.user && S.user.email === email) return S.user.photo || '';
  return profileOf(email, rerender).photo || '';
}
// アカウントの写真。写真がない・読めないときは、その人の色の丸に頭文字
export function Avatar(by, cls = 'cmt-av') {
  const n = (by && (by.name || by.email)) || '?', src = photoOf(by);
  return h('span', { class: cls, 'aria-hidden': 'true', style: { background: colorBy(by) } }, [...n][0],
    src ? h('img', { key: src, src, alt: '', referrerpolicy: 'no-referrer', onerror: (e) => { e.target.style.display = 'none'; } }) : null);
}
