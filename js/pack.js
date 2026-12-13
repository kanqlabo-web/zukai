// 人が「はまる」場所：袖（はけている所）と、舞台下の四角（ナレーションのマイクの位置）
// その場所に入った人は、細かい位置は関係ないので、番号順にきれいに並べる。
// 図の編集（editor.js の commit）と、図形描画の取り込み（drawimport.js）の両方で使う。
export const SPOTS = {
  left: { x0: 10, x1: 90, y0: 10, y1: 460, wing: true },
  right: { x0: 910, x1: 990, y0: 10, y1: 460, wing: true },
  micL: { x0: 90, x1: 152, y0: 395, y1: 460 },
  micR: { x0: 848, x1: 910, y0: 395, y1: 460 },
};

// 人のいる場所（袖・マイク）。どこでもなければ null
export function spotOf(s) {
  if (!s || s.t !== 'person') return null;
  if (s.x <= SPOTS.left.x1) return 'left';
  if (s.x >= SPOTS.right.x0) return 'right';
  for (const k of ['micL', 'micR']) {
    const a = SPOTS[k];
    if (s.x >= a.x0 && s.x <= a.x1 && s.y >= a.y0) return k;
  }
  return null;
}

// all：図のすべての図形（id → 図形）、spots：並べ直す場所の名前、num：人の番号（並べる順）
// 返すのは動かす人だけ（id → 新しい図形）
export function packSpots(all, spots, num) {
  const out = {};
  for (const k of spots) {
    const a = SPOTS[k];
    if (!a) continue;
    const ps = Object.values(all).filter((p) => p && spotOf(p) === k).sort((p, q) => num(p) - num(q) || p.y - q.y || p.x - q.x);
    if (!ps.length) continue;
    const r = Math.max(...ps.map((p) => p.r || 20)) * 0.7; // 見えている丸の大きさ
    const cx = (a.x0 + a.x1) / 2;
    const dx = Math.max(0, Math.min(r + 2, (a.x1 - a.x0) / 2 - r));
    let pos;
    if (a.wing) {
      // 袖：2人ずつ横に並べて上から詰める。入りきらなければ間を詰める
      const top = a.y0 + r + 4, bottom = a.y1 - r - 4;
      const rows = Math.ceil(ps.length / 2);
      const step = rows > 1 ? Math.min(2 * r + 6, (bottom - top) / (rows - 1)) : 0;
      pos = (i) => [cx + (i % 2 ? dx : -dx), top + Math.floor(i / 2) * step];
    } else {
      // マイク：1人なら四角の真ん中。2人以上は2人ずつ横に並べ、段は四角の中に収める
      const cy = (a.y0 + a.y1) / 2;
      const rows = Math.ceil(ps.length / 2);
      const step = rows > 1 ? Math.min(2 * r + 4, (a.y1 - a.y0 - 2 * r - 4) / (rows - 1)) : 0;
      const y0 = cy - ((rows - 1) * step) / 2;
      pos = (i) => (ps.length === 1 ? [cx, cy] : [ps.length % 2 && i === ps.length - 1 ? cx : cx + (i % 2 ? dx : -dx), y0 + Math.floor(i / 2) * step]);
    }
    ps.forEach((p, i) => {
      const [x, y] = pos(i).map(Math.round);
      if (p.x !== x || p.y !== y) out[p.id] = { ...p, x, y };
    });
  }
  return out;
}
