// スマホかどうか（起動したときに1回だけ決める。向きを変えても切り替えない）
// スマホ（指だけで使う小さな画面）では、閲覧モード・コメント・写真メモだけの簡単な画面にする（phone.js）。
// アカウントのメニューの「パソコン版の画面で見る」で、この端末だけパソコンと同じ画面にできる（localStorage）。
const KEY = 'zukai.pcView';
const mm = (q) => !!(window.matchMedia && window.matchMedia(q).matches);
const small = () => Math.min(screen.width || 9999, screen.height || 9999) <= 600;
export const phoneDevice = mm('(pointer: coarse)') && !mm('(any-pointer: fine)') && small();
let pcView = false;
try { pcView = localStorage.getItem(KEY) === '1'; } catch (e) { /* 使えない環境 */ }
export const PHONE = phoneDevice && !pcView;
// パソコン版とスマホ版を切り替える（読み込み直す）
export function setPcView(v) {
  try { if (v) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch (e) { /* noop */ }
  location.reload();
}
