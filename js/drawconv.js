// Googleドキュメントの「図形描画」で描いた図解（PDFに書き出したもの）を、図解メーカーの図に直す
// ・赤い丸付き数字（①…）→ 人（番号）。外側の円 → 黒い円、後ろの灰色の円 → 塗り
// ・楕円・四角・そのほかの閉じた形 → 楕円・四角・囲み、開いた線 → 線
// ・図の中の文字（PDFでは文字の形の線になっている）→ 字形を見比べて文字に戻す
// 座標：PDFのページ（pt・上から下）→ 舞台（横 10〜990・縦 10〜460）

import { fitPreset } from './presetfit.js';

const GLYPH_BASE = 'fonts/g/';

// ---------- 字形データ ----------
let loadJson = async (path) => { const r = await fetch(GLYPH_BASE + path); return r.ok ? r.json() : {}; };
export function setGlyphLoader(fn) { loadJson = fn; }
const chunks = new Map();
async function glyphOf(key, cp) {
  const id = `${key}/${(cp >> 8).toString(16).padStart(2, '0')}.json`;
  if (!chunks.has(id)) chunks.set(id, loadJson(id).catch(() => ({})));
  const c = await chunks.get(id);
  return c[cp] || null;
}

// ---------- 形を点の並び（多角形）にする ----------
function bez(p0, p1, p2, p3, n, out) {
  for (let i = 1; i <= n; i++) {
    const t = i / n, a = (1 - t) ** 3, b = 3 * (1 - t) ** 2 * t, c = 3 * (1 - t) * t * t, d = t ** 3;
    out.push([a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]]);
  }
}
// PDFの path（['M',x,y] ['L',x,y] ['C',…] ['Z']）→ 部分ごとの点の並び
export function subpaths(path, n = 6) {
  const out = [];
  let cur = null;
  for (const c of path) {
    if (c[0] === 'M') { cur = { pts: [[c[1], c[2]]], closed: false, ops: 'M', cmds: [c] }; out.push(cur); continue; }
    else if (!cur) continue;
    cur.cmds.push(c);
    if (c[0] === 'L') { cur.pts.push([c[1], c[2]]); cur.ops += 'L'; }
    else if (c[0] === 'C') { bez(cur.pts[cur.pts.length - 1], [c[1], c[2]], [c[3], c[4]], [c[5], c[6]], n, cur.pts); cur.ops += 'C'; }
    else if (c[0] === 'Z') { cur.closed = true; cur.ops += 'Z'; }
  }
  for (const s of out) {
    const xs = s.pts.map((p) => p[0]), ys = s.pts.map((p) => p[1]);
    s.x0 = Math.min(...xs); s.x1 = Math.max(...xs); s.y0 = Math.min(...ys); s.y1 = Math.max(...ys);
  }
  return out.filter((s) => s.pts.length > 1);
}
// 字形データ（相対 m l c q z・上向き）→ 点の並び（下向き）
function fontPolys(d) {
  const out = [];
  let cur = null, cx = 0, cy = 0;
  const re = /([mlcqz])([^mlcqz]*)/g;
  let m;
  while ((m = re.exec(d))) {
    const v = (m[2].match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
    const bx = cx, by = cy;
    if (m[1] === 'm') { cx = bx + v[0]; cy = by + v[1]; cur = [[cx, -cy]]; out.push(cur); }
    else if (!cur) continue;
    else if (m[1] === 'l') { cx = bx + v[0]; cy = by + v[1]; cur.push([cx, -cy]); }
    else if (m[1] === 'c') { bez([bx, -by], [bx + v[0], -(by + v[1])], [bx + v[2], -(by + v[3])], [bx + v[4], -(by + v[5])], 5, cur); cx = bx + v[4]; cy = by + v[5]; }
    else if (m[1] === 'q') {
      const qx = bx + v[0], qy = by + v[1], ex = bx + v[2], ey = by + v[3];
      bez([bx, -by], [bx + (2 / 3) * (qx - bx), -(by + (2 / 3) * (qy - by))], [ex + (2 / 3) * (qx - ex), -(ey + (2 / 3) * (qy - ey))], [ex, -ey], 4, cur);
      cx = ex; cy = ey;
    }
  }
  return out.filter((p) => p.length > 2);
}

// ---------- 小さな絵にして見比べる ----------
const G = 32;
// polys を、ink の枠に合わせて G×G に塗る（0/1）。box を渡すとその枠に合わせる
function raster(polys, box) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  if (box) ({ x0, y0, x1, y1 } = box);
  else for (const p of polys) for (const [x, y] of p) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const w = x1 - x0, h = y1 - y0, s = Math.max(w, h) || 1;
  const ox = x0 - (s - w) / 2, oy = y0 - (s - h) / 2;
  const bm = new Uint8Array(G * G);
  const edges = [];
  for (const p of polys) for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    edges.push([(a[0] - ox) / s * G, (a[1] - oy) / s * G, (b[0] - ox) / s * G, (b[1] - oy) / s * G]);
  }
  for (let r = 0; r < G; r++) {
    const y = r + 0.5;
    const xs = [];
    for (const [ax, ay, bx, by] of edges) {
      if ((ay <= y && by > y) || (by <= y && ay > y)) xs.push([ax + ((y - ay) / (by - ay)) * (bx - ax), by > ay ? 1 : -1]);
    }
    xs.sort((a, b) => a[0] - b[0]);
    let wnd = 0;
    for (let k = 0; k < xs.length - 1; k++) {
      wnd += xs[k][1];
      if (wnd !== 0) for (let c = Math.max(0, Math.ceil(xs[k][0] - 0.5)); c < Math.min(G, Math.ceil(xs[k + 1][0] - 0.5)); c++) bm[r * G + c] = 1;
    }
  }
  return { bm, aspect: w / (h || 1) };
}
function iou(a, b, mask) {
  let i = 0, u = 0;
  for (let k = 0; k < a.length; k++) {
    if (mask && !mask[k]) continue;
    const x = a[k], y = b[k];
    if (x && y) i++;
    if (x || y) u++;
  }
  return u ? i / u : 0;
}

// ---------- 見比べる文字の候補 ----------
const KANA = 'ぁあぃいぅうぇえぉおかがきぎくぐけげこごさざしじすずせぜそぞただちぢっつづてでとどなにぬねのはばぱひびぴふぶぷへべぺほぼぽまみむめもゃやゅゆょよらりるれろわをんァアィイゥウェエォオカガキギクグケゲコゴサザシジスズセゼソゾタダチヂッツヅテデトドナニヌネノハバパヒビピフブプヘベペホボポマミムメモャヤュユョヨラリルレロワヲンヴー';
const COMMON = '森林木花草台座土街灯石岩舞川山海空太陽月星雲雨雪風鳥鹿馬犬猫根組道門城家椅子机幕袖客席上下手前後左右中央男女王妃魔女城塔橋船車火水光影列隊群舞旋回割根っこリンゴ幹枝葉';
const ASCII = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const refCache = new Map();
async function refsFor(chars) {
  const out = [];
  for (const ch of chars) {
    const cp = ch.codePointAt(0);
    const key = cp < 0x2E80 && /[\x20-\x7e]/.test(ch) ? 'la4' : 'jp4';
    const id = key + ':' + cp;
    if (!refCache.has(id)) {
      const g = await glyphOf(key, cp);
      const polys = g && g[1] ? fontPolys(g[1]) : [];
      refCache.set(id, polys.length ? { ch, ascii: /[A-Za-z0-9]/.test(ch), common: COMMON.includes(ch), ...raster(polys) } : null);
    }
    const r = refCache.get(id);
    if (r) out.push(r);
  }
  return out;
}
// 丸付き数字 ①〜㊿（円の内側だけ見比べる）
const CIRCLED = [];
for (let i = 1; i <= 50; i++) CIRCLED.push(i <= 20 ? 0x2460 + i - 1 : i <= 35 ? 0x3251 + i - 21 : 0x32B1 + i - 36);
const INNER = (() => { const m = new Uint8Array(G * G); for (let r = 0; r < G; r++) for (let c = 0; c < G; c++) m[r * G + c] = Math.hypot(c + 0.5 - G / 2, r + 0.5 - G / 2) < G * 0.36 ? 1 : 0; return m; })();
let circledRefs = null;
async function circled() {
  if (circledRefs) return circledRefs;
  circledRefs = [];
  for (let i = 0; i < 50; i++) {
    const g = await glyphOf('jp4', CIRCLED[i]);
    if (g && g[1]) circledRefs.push({ no: String(i + 1), ...raster(fontPolys(g[1])) });
  }
  return circledRefs;
}

// ---------- 色 ----------
const gray = (c) => (c[0] + c[1] + c[2]) / 3;
// 人の塗り：これより明るい灰色（ごく薄い灰色で塗る人もいる）は白とする
export const PERSON_WHITE = 0.88;
const isRed = (c) => c[0] > 0.7 && c[1] < 0.35 && c[2] < 0.35;
function areaFill(c) {
  const v = gray(c);
  if (v > 0.97) return 'white';
  if (v > 0.88) return 'light';
  if (v > 0.6) return 'gray';
  return 'dark';
}

// ---------- 舞台の枠（背景の画像から、縦横の太い線を探す） ----------
const FRAME_DEFAULT = { fx: [0.0285, 0.1008, 0.9234, 0.9952], fy: [0.0464, 0.9883] };
export async function frameOf(fig) {
  try {
    if (!fig.load || typeof createImageBitmap === 'undefined') return FRAME_DEFAULT;
    const blob = await fig.load();
    if (!blob) return FRAME_DEFAULT;
    const bmp = await createImageBitmap(blob);
    const W = Math.min(1200, bmp.width), H = Math.round(bmp.height * (W / bmp.width));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.drawImage(bmp, 0, 0, W, H);
    const d = g.getImageData(0, 0, W, H).data;
    const dark = (x, y) => { const k = (y * W + x) * 4; return d[k] + d[k + 1] + d[k + 2] < 240; };
    const cols = [], rows = [];
    for (let x = 0; x < W; x++) { let n = 0; for (let y = 0; y < H; y++) if (dark(x, y)) n++; if (n > H * 0.45) cols.push(x); }
    for (let y = 0; y < H; y++) { let n = 0; for (let x = 0; x < W; x++) if (dark(x, y)) n++; if (n > W * 0.5) rows.push(y); }
    const runs = (a) => { const g2 = []; for (const v of a) { if (g2.length && v - g2[g2.length - 1][g2[g2.length - 1].length - 1] <= 2) g2[g2.length - 1].push(v); else g2.push([v]); } return g2.map((r) => r.reduce((s, v) => s + v, 0) / r.length); };
    const fx = runs(cols), fy = runs(rows);
    if (fx.length < 4 || fy.length < 2) return FRAME_DEFAULT;
    return { fx: [fx[0], fx[1], fx[fx.length - 2], fx[fx.length - 1]].map((v) => v / W), fy: [fy[0], fy[fy.length - 1]].map((v) => v / H) };
  } catch (e) { return FRAME_DEFAULT; }
}

// ---------- 丸付き数字の中の数字を読む ----------
// 円（外と内の輪）を除いた残りの形を数字ごとに分け、0〜9 の形と見比べる
let digitRefs = null;
async function digits() {
  if (digitRefs) return digitRefs;
  digitRefs = [];
  for (const key of ['la4', 'jp4', 'la7']) {
    for (let d = 0; d <= 9; d++) {
      const g = await glyphOf(key, 48 + d);
      if (g && g[1]) digitRefs.push({ d: String(d), ...rasterStretch(fontPolys(g[1])) });
    }
  }
  return digitRefs;
}
// 縦横をそれぞれ枠いっぱいに伸ばして塗る（細い数字と太い数字を同じ形で比べる）
function rasterStretch(polys) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of polys) for (const [x, y] of p) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const w = x1 - x0 || 1, h = y1 - y0 || 1;
  const sq = polys.map((p) => p.map(([x, y]) => [((x - x0) / w) * h + x0, y]));
  const r = raster(sq, { x0, y0, x1: x0 + h, y1 });
  return { bm: r.bm, aspect: w / h };
}
async function numberOf(sp, p) {
  const D = Math.max(p.x1 - p.x0, p.y1 - p.y0);
  const cx = (p.x0 + p.x1) / 2, cy = (p.y0 + p.y1) / 2;
  // 輪：中心がほぼ同じで、大きい部分
  const inner = sp.filter((s) => {
    const w = s.x1 - s.x0, h = s.y1 - s.y0;
    const ringLike = Math.abs(w - h) < Math.max(w, h) * 0.15 && Math.hypot((s.x0 + s.x1) / 2 - cx, (s.y0 + s.y1) / 2 - cy) < D * 0.08 && w > D * 0.6;
    return !ringLike;
  });
  if (!inner.length) return '';
  const refs = await digits();
  // 数字ごとに分ける（横に重ならないまとまり）
  const groups = [];
  for (const s of inner.sort((a, b) => a.x0 - b.x0)) {
    const g = groups[groups.length - 1];
    if (g && s.x0 < g.x1 - (s.x1 - s.x0) * 0.2) { g.sp.push(s); g.x1 = Math.max(g.x1, s.x1); }
    else groups.push({ x0: s.x0, x1: s.x1, sp: [s] });
  }
  let out = '';
  for (const g of groups) {
    const r = rasterStretch(g.sp.map((s) => s.pts));
    // 細長いのは 1（書体によって 1 の形がちがうため、形より幅で決める）
    if (groups.length === 1 ? r.aspect < 0.45 : (g.x1 - g.x0) / D < 0.26) { out += '1'; continue; }
    let best = '', bs = -1;
    for (const ref of refs) {
      const a = Math.min(r.aspect, ref.aspect) / Math.max(r.aspect, ref.aspect);
      const v = iou(r.bm, ref.bm) * (0.3 + 0.7 * a);
      if (v > bs) { bs = v; best = ref.d; }
    }
    out += best;
  }
  return out.replace(/^0+/, '');
}

// ---------- 本体 ----------
// page: readPdf の1ページ / fig: 図の範囲（x0,y0,x1,y1 上から下）/ chars: 文字の候補（文字列）
// 形から読んだ文字が、知っている言葉（名前・役名）と1〜2字だけ違うなら、その言葉に直す（アユ→アニ など）
export function snapWord(t, words) {
  const s = String(t || '');
  if (!words || !words.length || s.length < 2 || s.length > 8 || /\s/.test(s)) return s;
  let best = null, bd = Infinity, tie = false;
  for (const w of words) {
    if (w.length !== s.length) continue;
    let d = 0;
    let ok = true;
    for (let i = 0; i < s.length && d <= bd; i++) {
      if (w[i] === s[i]) continue;
      d++;
      // 英数字の違い（ドA と ドC など）は読み違いではなく別の名前なので、直さない
      if (/[A-Za-z0-9]/.test(w[i] + s[i])) ok = false;
    }
    if (!ok) continue;
    if (d < bd) { bd = d; best = w; tie = false; } else if (d === bd && w !== best) tie = true;
  }
  const limit = s.length <= 3 ? 1 : 2;
  return best && bd > 0 && bd <= limit && !tie ? best : s;
}
export async function convertDrawing(page, fig, { chars = '', frame = null, words = [], labels = [] } = {}) {
  const fr = frame || FRAME_DEFAULT;
  const W = fig.x1 - fig.x0, H = fig.y1 - fig.y0;
  const FX = fr.fx.map((v) => fig.x0 + v * W), FY = fr.fy.map((v) => fig.y0 + v * H);
  const DX = [10, 90, 910, 990];
  const mx = (x) => { for (let i = 0; i < 3; i++) if (x <= FX[i + 1] || i === 2) return DX[i] + ((x - FX[i]) * (DX[i + 1] - DX[i])) / (FX[i + 1] - FX[i]); return x; };
  const my = (y) => 10 + ((y - FY[0]) * 450) / (FY[1] - FY[0]);
  const scale = 980 / (FX[3] - FX[0]);
  const M = (p) => [Math.round(mx(p[0]) * 10) / 10, Math.round(my(p[1]) * 10) / 10];
  const tol = 2;
  // 線だけの形は、舞台の外にはみ出していても入れる（はみ出した部分はあとで切る）
  const inside = (p) => p.x0 >= fig.x0 - tol && p.x1 <= fig.x1 + tol && p.y0 >= fig.y0 - tol && p.y1 <= fig.y1 + tol;
  const overlaps = (p) => p.stroke && !p.fill && p.x1 > fig.x0 && p.x0 < fig.x1 && p.y1 > fig.y0 && p.y0 < fig.y1;
  const vis = page.paths.filter((p) => (inside(p) || overlaps(p))
    && ((p.fill && (p.fa ?? 1) > 0.05) || (p.stroke && (p.sa ?? 1) > 0.05))
    && !((p.x1 - p.x0) > W * 0.9 && (p.y1 - p.y0) > H * 0.9));
  const used = new Set();
  const ctr = (p) => [(p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2];
  const size = (p) => Math.max(p.x1 - p.x0, p.y1 - p.y0);
  const isCircle = (p) => { const w = p.x1 - p.x0, h = p.y1 - p.y0; return Math.abs(w - h) < Math.max(w, h) * 0.12 && /^MC{4,6}Z?$/.test(p.path.map((c) => c[0]).join('')); };
  const shapes = [];
  let seq = 0;

  // 人：赤い丸付き数字
  const persons = [];
  for (const p of vis) {
    if (!p.fill || !isRed(p.fc)) continue;
    const w = p.x1 - p.x0, h = p.y1 - p.y0;
    if (Math.abs(w - h) > Math.max(w, h) * 0.15 || w < 5 || w > 40) continue;
    const sp = subpaths(p.path);
    if (sp.length < 2) continue;
    used.add(p);
    persons.push({ p, c: ctr(p), d: w, no: await numberOf(sp, p), seq: p.seq, ring: false, fill: 'white' });
  }
  // 番号なしの人：黒く塗った円（人の大きさ）
  const pd = persons.length ? persons.map((x) => x.d).sort((a, b) => a - b)[Math.floor(persons.length / 2)] : 13;
  for (const p of vis) {
    if (used.has(p) || !p.fill || p.stroke || !isCircle(p) || gray(p.fc) > 0.25) continue;
    const d = size(p);
    if (d < pd * 0.7 || d > pd * 1.4) continue;
    used.add(p);
    persons.push({ p, c: ctr(p), d, no: '', seq: p.seq, ring: true, fill: 'white', plain: true });
  }
  // 線で描いた小さな円（中に名前を書いた人）：黒い円の人。中の文字は、あとで名前にする
  // 円が重なり合っているとき（人の円をくっつけて並べた図）、丸付き数字は、いちばん真ん中に近い円のものにする（隣の円に数えない）
  const smallCircles = vis.filter((p) => !used.has(p) && p.stroke && isCircle(p) && !isRed(p.sc) && size(p) >= 6 && size(p) <= 40);
  // 数字がすっぽり入っている円を先に決め、端にかかっているだけの数字は、すっぽり入った数字のない円にだけ入れる（隣の人が円に少しかかっただけの㉒を㉔の円に数えない）
  const home = new Map();
  const nums = persons.filter((x) => !x.circle && !x.plain);
  const dist = (x, p) => Math.hypot(x.c[0] - ctr(p)[0], x.c[1] - ctr(p)[1]);
  const strict = (x, p) => dist(x, p) + x.d * 0.25 <= size(p) / 2;
  const hasStrict = new Set(smallCircles.filter((p) => nums.some((x) => strict(x, p))));
  for (const x of nums) {
    let best = null, bv = Infinity;
    const inS = smallCircles.filter((p) => strict(x, p));
    const cand = inS.length ? inS : smallCircles.filter((p) => !hasStrict.has(p) && dist(x, p) < size(p) / 2);
    for (const p of cand) { const v = dist(x, p) / (size(p) / 2); if (v < bv) { bv = v; best = p; } }
    if (best) home.set(x, best);
  }
  for (const p of vis) {
    if (used.has(p) || !p.stroke || !isCircle(p) || isRed(p.sc)) continue;
    const d = size(p), c = ctr(p);
    if (d < 6 || d > 40) continue;
    // 中に丸付き数字の人が2人以上いる円は、人ではなく図形（「㉔木㉓」の木など）。あとで楕円になり、中の文字はその名前になる
    if (persons.filter((x) => !x.circle && !x.plain && (home.has(x) ? home.get(x) === p : Math.hypot(x.c[0] - c[0], x.c[1] - c[1]) + x.d * 0.25 <= d / 2)).length >= 2) continue;
    // 丸付き数字が円の中に1つだけ（真ん中からずれていても）：その人のまわりの黒い円。別の人にはしない
    const within = persons.filter((x) => !x.circle && !x.plain && (home.has(x) ? home.get(x) === p : Math.hypot(x.c[0] - c[0], x.c[1] - c[1]) + x.d * 0.25 <= d / 2));
    const k = within.length === 1 ? d / within[0].d : 0;
    // 数字の 3 倍より大きい円でも、中に名前（「ダル」など）を書いてあれば、その数字の人の円と名前
    const named = () => vis.some((q) => q !== p && !used.has(q) && q.fill && !q.stroke && !isRed(q.fc) && gray(q.fc) < 0.6 && !isCircle(q) && size(q) < d * 0.7 && Math.hypot(ctr(q)[0] - c[0], ctr(q)[1] - c[1]) < d * 0.4 && q.path.length > 6);
    if (within.length === 1 && k > 1.15 && (k < 3 || named()) && gray(p.sc) < 0.6) {
      within[0].ring = true;
      // 円の中に書いた名前（「ダル」など）は、その人の名前にする（円の中心と大きさを覚えておく）
      within[0].nc = c; within[0].nd = d;
      used.add(p);
      const tw = vis.find((q) => q !== p && !used.has(q) && q.fill && isCircle(q) && Math.abs(size(q) - d) < 1.5 && Math.hypot(ctr(q)[0] - c[0], ctr(q)[1] - c[1]) < 1.5);
      if (tw) { used.add(tw); if ((tw.fa ?? 1) > 0.05 && gray(tw.fc) < PERSON_WHITE) within[0].fill = gray(tw.fc) < 0.3 ? 'black' : 'gray'; }
      continue;
    }
    if (persons.some((x) => Math.hypot(x.c[0] - c[0], x.c[1] - c[1]) < x.d * 0.25)) continue;
    used.add(p);
    const twin = vis.find((q) => q !== p && !used.has(q) && q.fill && isCircle(q) && Math.abs(size(q) - d) < 1.5 && Math.hypot(ctr(q)[0] - c[0], ctr(q)[1] - c[1]) < 1.5);
    let fill = 'white';
    if (twin) { used.add(twin); if ((twin.fa ?? 1) > 0.05) { const v = gray(twin.fc); if (v < 0.3) fill = 'black'; else if (v < PERSON_WHITE) fill = 'gray'; } }
    persons.push({ p, c, d, no: '', seq: p.seq, ring: true, fill, circle: true });
  }
  // 人のまわりの円：大きい円 → 黒い円、同じ大きさの塗り → 塗り
  for (const q of vis) {
    if (used.has(q) || !isCircle(q)) continue;
    const c = ctr(q), d = size(q);
    const who = persons.find((x) => Math.hypot(x.c[0] - c[0], x.c[1] - c[1]) < x.d * 0.25);
    if (!who) continue;
    const k = d / who.d;
    if (k > 1.15 && k < 2.4 && q.stroke && gray(q.sc) < 0.6) { who.ring = true; used.add(q); }
    else if (k > 0.8 && k <= 1.15) {
      if (q.fill && (q.fa ?? 1) > 0.05) { const v = gray(q.fc); if (v < 0.3) who.fill = 'black'; else if (v < PERSON_WHITE) who.fill = 'gray'; }
      used.add(q);
    }
  }
  // 人のまわりの四角・三角（丸のかわりに、見分けるために使うことがある）
  for (const q of vis) {
    if (used.has(q) || !q.stroke || isCircle(q)) continue;
    const sp = subpaths(q.path);
    if (sp.length !== 1 || !/^ML+Z?$/.test(q.path.map((c) => c[0]).join(''))) continue;
    const n = dedupe(sp[0].pts).length;
    const kind = n === 4 ? 'square' : n === 3 ? 'tri' : null;
    if (!kind) continue;
    const c = ctr(q), d = size(q);
    // 三角は、重心（下寄り）のあたりに番号がある
    const cc = kind === 'tri' ? [sp[0].pts.slice(0, 3).reduce((a, v) => a + v[0], 0) / 3, sp[0].pts.slice(0, 3).reduce((a, v) => a + v[1], 0) / 3] : c;
    const who = persons.find((x) => !x.outline && (Math.hypot(x.c[0] - cc[0], x.c[1] - cc[1]) < x.d * 0.35 || Math.hypot(x.c[0] - c[0], x.c[1] - c[1]) < x.d * 0.35));
    if (!who) continue;
    const k = d / who.d;
    if (k < 1.1 || k > 2.8) continue;
    used.add(q);
    who.ring = true; who.outline = kind;
    const twin = vis.find((f) => f !== q && !used.has(f) && f.fill && !f.stroke && Math.abs(f.x0 - q.x0) < 1.5 && Math.abs(f.x1 - q.x1) < 1.5 && Math.abs(f.y0 - q.y0) < 1.5 && Math.abs(f.y1 - q.y1) < 1.5);
    const fc = q.fill && (q.fa ?? 1) > 0.05 ? q.fc : twin && (twin.fa ?? 1) > 0.05 ? twin.fc : null;
    if (twin) used.add(twin);
    if (fc) { const v = gray(fc); if (v < 0.3) who.fill = 'black'; else if (v < PERSON_WHITE) who.fill = 'gray'; }
  }
  const personShape = new Map();
  for (const x of persons) {
    const [px, py] = M(x.c);
    const s = { t: 'person', x: Math.round(px), y: Math.round(py), no: x.no, seq: x.seq };
    personShape.set(x, s);
    if (x.ring) s.ring = true;
    if (x.fill !== 'white') s.fill = x.fill;
    if (x.outline) s.outline = x.outline;
    shapes.push(s);
  }

  // 文字：小さな、塗りだけの形（文字の線）
  // 文字は濃い色の塗りだけ。薄い塗りで同じ枠の線がある形（白抜きの小さな矢印など）は文字ではない
  const outlined = (p) => vis.some((q) => q !== p && q.stroke && Math.abs(q.x0 - p.x0) < 1.5 && Math.abs(q.x1 - p.x1) < 1.5 && Math.abs(q.y0 - p.y0) < 1.5 && Math.abs(q.y1 - p.y1) < 1.5);
  // 斜めに書いた文字（「ドゥルソイ」を楕円に沿って傾けたものなど）は、まっすぐに戻してから読む（p._rot に傾きと、戻した形）
  const slanted = (p) => {
    if ((p.x1 - p.x0) >= 160 || (p.y1 - p.y0) >= 160) return false;
    const a = slantOf(p);
    if (!a) return false;
    const q = rotatePath(p, -a);
    if (q.y1 - q.y0 >= 18 || q.x1 - q.x0 >= 160) return false;
    p._rot = { a, q };
    return true;
  };
  // 黒い円の人の中の白い文字（名前）も文字として読む
  const inDark = (p) => {
    const c = ctr(p);
    return persons.some((x) => (x.fill === 'black' || x.plain) && ((Math.hypot(x.c[0] - c[0], x.c[1] - c[1]) < x.d * 0.5 && size(p) < x.d) ||
      // 黒く塗った円の中（数字が円の端にあって、名前が円の真ん中にあるとき）
      (x.nc && Math.hypot(x.nc[0] - c[0], x.nc[1] - c[1]) < x.nd * 0.5 && size(p) < x.nd)));
  };
  const textPaths = vis.filter((p) => !used.has(p) && p.fill && !p.stroke && !isRed(p.fc) && (gray(p.fc) < 0.6 || (gray(p.fc) > 0.85 && inDark(p))) && !outlined(p) && (((p.y1 - p.y0) < 18 && (p.x1 - p.x0) < 160) || slanted(p)) && !isCircle(p) && p.path.length > 6);
  const pool = [...new Set([...String(chars || '').normalize('NFKC'), ...COMMON, ...KANA, ...ASCII])].filter((ch) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}A-Za-z0-9ー々]/u.test(ch));
  // 図形描画を PDF でも取り出せたときは、PDF の中の本当の文字を使う（形から読むと、アニ→アユのように間違えることがある）
  const claimed = new Set();
  // 丸付き数字（①〜㊿）は人の番号。近くの文字（「玉座」など）の一部にしない
  const CIRCLED_RE = /^[\u2460-\u2473\u3251-\u325f\u32b1-\u32bf]+$/;
  // 文字は、まず真ん中が形の枠の中にあるものをその形に、残りを枠のまわり（3pt）にある形に割り当てる
  // （「ド」と「B」が別の形で間が狭いとき、「ド」の形が隣の「B」まで取らないように）
  const grab = (p, m) => {
    const gs = (page.texts || []).filter((g) => !claimed.has(g) && !CIRCLED_RE.test(g.text) && g.x + g.w / 2 >= p.x0 - m && g.x + g.w / 2 <= p.x1 + m && g.y - g.size * 0.35 >= p.y0 - m && g.y - g.size * 0.35 <= p.y1 + m);
    for (const g of gs) claimed.add(g);
    return gs;
  };
  const got = new Map(textPaths.map((p) => [p, grab(p, 0)]));
  for (const p of textPaths) got.get(p).push(...grab(p, 3));
  const realText = (p) => {
    let gs = got.get(p);
    if (!gs || !gs.length) return null;
    // 斜めの文字：まっすぐに戻した位置で並べる
    if (p._rot) { const c = ctr(p); gs = gs.map((g) => { const [x, y] = rotPt([g.x, g.y], c, -p._rot.a); return { ...g, x, y }; }); }
    const lines = [];
    for (const g of gs.slice().sort((a, b) => a.y - b.y || a.x - b.x)) {
      const L = lines[lines.length - 1];
      if (L && Math.abs(g.y - L.y) < g.size * 0.5) L.gs.push(g); else lines.push({ y: g.y, gs: [g] });
    }
    const txt = lines.map((L) => {
      const sorted = L.gs.sort((a, b) => a.x - b.x);
      let t = '';
      sorted.forEach((g, i) => { if (i && g.x - (sorted[i - 1].x + sorted[i - 1].w) > g.size * 0.25 && /[A-Za-z0-9]$/.test(t)) t += ' '; t += g.text; });
      return t.trim();
    }).filter(Boolean);
    return txt.length ? { lines: txt, em: Math.max(...gs.map((g) => g.size)) } : null;
  };
  const reals = new Map(textPaths.map((p) => [p, realText(p)]));
  const textRefs = textPaths.some((p) => !reals.get(p)) ? await refsFor(pool) : [];
  const label1 = [...new Set((labels || []).map((v) => String(v || '').replace(/\s/g, '')).filter((v) => [...v].length === 1))];
  const labelRefs = label1.length && textPaths.some((p) => !reals.get(p)) ? await refsFor(label1) : [];
  for (const p of textPaths) {
    used.add(p);
    const real = reals.get(p);
    // PDF の文字があるのに、この形には1字も来なかった：隣の形がこの形の字も取っている（PDF と図の字の幅のずれ）。形から読み直すと同じ字が2回出るので、読まない
    if (!real && page.texts && page.texts.length && page.texts.some((g) => claimed.has(g) && g.x < p.x1 && g.x + g.w > p.x0 && g.y - g.size * 0.8 < p.y1 && g.y > p.y0)) continue;
    const q = p._rot ? p._rot.q : p;
    const sp = subpaths(q.path);
    // 行に分ける（縦にはっきり空いているところで分ける。「森」のように上下に分かれた字は分けない）
    const maxH = Math.max(...sp.map((s) => s.y1 - s.y0));
    const lines = [];
    for (const s of sp.slice().sort((a, b) => a.y0 - b.y0)) {
      const L = lines[lines.length - 1];
      if (L && s.y0 < L.y1 + maxH * 0.22) { L.sp.push(s); L.y1 = Math.max(L.y1, s.y1); }
      else lines.push({ y0: s.y0, y1: s.y1, sp: [s] });
    }
    lines.sort((a, b) => a.y0 - b.y0);
    // 「ニ」「こ」「三」のような横線だけの行は、本当の行ではない（となりの行とまとめる）
    const PW = q.x1 - q.x0;
    for (let guard = 0; guard < 20 && lines.length > 1; guard++) {
      const k = lines.findIndex((l) => l.y1 - l.y0 < PW * 0.25);
      if (k < 0) break;
      const L0 = lines[k];
      const up = k > 0 ? L0.y0 - lines[k - 1].y1 : Infinity, dn = k < lines.length - 1 ? lines[k + 1].y0 - L0.y1 : Infinity;
      const j = up <= dn ? k - 1 : k + 1;
      const T2 = lines[j];
      T2.sp.push(...L0.sp); T2.y0 = Math.min(T2.y0, L0.y0); T2.y1 = Math.max(T2.y1, L0.y1);
      lines.splice(k, 1);
    }
    let em = real ? real.em : 0;
    const out = real ? real.lines.slice() : [];
    for (const L of real ? [] : lines) {
      const e = (L.y1 - L.y0) / 0.86;
      em = Math.max(em, e);
      // 文字ごとに分ける：横に重なる部分をまとめ（かたまり）、続くかたまりを1字にするかどうかを、
      // 字形の似かたがいちばん高くなるように決める
      const atoms = [];
      for (const s2 of L.sp.sort((a2, b2) => a2.x0 - b2.x0)) {
        const c = atoms[atoms.length - 1];
        if (c && s2.x0 < c.x1 - Math.min(s2.x1 - s2.x0, c.x1 - c.x0) * 0.3) { c.sp.push(s2); c.x1 = Math.max(c.x1, s2.x1); }
        else atoms.push({ x0: s2.x0, x1: s2.x1, sp: [s2] });
      }
      const memo = new Map();
      const judge = (i, j) => {
        const k = i + ':' + j;
        if (memo.has(k)) return memo.get(k);
        const sps = atoms.slice(i, j + 1).flatMap((x) => x.sp);
        const r = raster(sps.map((s2) => s2.pts));
        let best = '', bs = 0;
        for (const ref of textRefs) {
          const a2 = Math.min(r.aspect, ref.aspect) / Math.max(r.aspect, ref.aspect);
          const v = iou(r.bm, ref.bm) * (0.6 + 0.4 * a2) * (ref.ascii ? 0.85 : 1) * (ref.common ? 1.04 : 1);
          if (v > bs) { bs = v; best = ref.ch; }
        }
        // 小さい「ァ」と大きい「ア」は形が同じなので、行の高さに対する大きさで決める
        const hh = Math.max(...sps.map((s2) => s2.y1)) - Math.min(...sps.map((s2) => s2.y0));
        const SMALL = 'ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ', BIG = 'あいうえおつやゆよわアイウエオツヤユヨワ';
        if (SMALL.includes(best) && hh > e * 0.53) best = BIG[SMALL.indexOf(best)];
        else if (BIG.includes(best) && hh < e * 0.44) best = SMALL[BIG.indexOf(best)];
        const res = { ch: bs > 0.3 ? best : '？', score: bs };
        memo.set(k, res);
        return res;
      };
      const n = atoms.length;
      const dp = new Array(n + 1).fill(-Infinity), from = new Array(n + 1).fill(-1);
      dp[0] = 0;
      for (let j = 1; j <= n; j++) {
        for (let i = j - 1; i >= 0; i--) {
          const w = atoms[j - 1].x1 - atoms[i].x0;
          if (i < j - 1 && w > e * 1.3) break;
          const r = judge(i, j - 1);
          const v = dp[i] + r.score * w - e * 0.06; // 字は少なめに
          if (v > dp[j]) { dp[j] = v; from[j] = i; }
        }
      }
      const parts = [];
      for (let j = n; j > 0; j = from[j]) parts.unshift(judge(from[j], j - 1).ch);
      let t = parts.join('');
      // 長音：カタカナのあとの「一」は「ー」
      t = t.replace(/([ァ-ヴー])[一⼀－—]/g, '$1ー');
      out.push(snapWord(t, words));
    }
    // 円の中の文字は、その人の名前（縦書きの名前もあるので、行はつなげる）
    const tc = ctr(p);
    const owner = persons.find((x) => (x.circle || x.plain || x.fill === 'black') && Math.hypot(x.c[0] - tc[0], x.c[1] - tc[1]) < x.d * 0.55) ||
      persons.filter((x) => x.nc && Math.hypot(x.nc[0] - tc[0], x.nc[1] - tc[1]) < x.nd * 0.55).sort((a, b) => Math.hypot(a.nc[0] - tc[0], a.nc[1] - tc[1]) - Math.hypot(b.nc[0] - tc[0], b.nc[1] - tc[1]))[0];
    // 人の円の中の1字（「根」「幹」など）：斜めに傾けて書いてあることが多いので、まっすぐに戻してから読み直す。
    // 1字だけだと並びから傾きがわからないので、線の向き（漢字は縦横の線が多い）から傾きを決め、90度ずつ4通り試す
    if (owner && !real && !p._rot && out.join('').length === 1) {
      const a0 = strokeAngle(sp);
      // かなは斜めの線が多くて向きを読み違えるので、まっすぐでない漢字1字のときだけ読み直す
      const rots = Math.abs(a0) > (5 * Math.PI) / 180 ? [0, 1, 2, 3].map((k) => a0 + (k * Math.PI) / 2) : [];
      // 役の表記（1字）は少しだけ優先する
      const refs = [...labelRefs.map((r) => ({ ...r, label: true })), ...textRefs];
      let best = '', bs = 0;
      for (const a of rots) {
        const rq = a ? rotatePath(p, -a) : p;
        const r = raster(subpaths(rq.path).map((s2) => s2.pts));
        for (const ref of refs) {
          const a2 = Math.min(r.aspect, ref.aspect) / Math.max(r.aspect, ref.aspect);
          const v = iou(r.bm, ref.bm) * (0.6 + 0.4 * a2) * (ref.label ? 1.08 : 1) * (ref.ascii ? 0.85 : 1);
          if (v > bs) { bs = v; best = ref.ch; }
        }
      }
      if (best && bs > 0.3 && /\p{Script=Han}/u.test(best)) out.splice(0, out.length, best);
    }
    if (owner) { (owner.texts = owner.texts || []).push({ y: p.y0, x: p.x0, t: out.join('') }); continue; }
    const [tx, ty] = M(ctr(p));
    shapes.push({ t: 'text', text: out.join('\n'), x: Math.round(tx), y: Math.round(ty), size: Math.max(10, Math.round(em * scale)), seq: p.seq, _c: ctr(p), _box: [p.x0, p.y0, p.x1, p.y1], ...(p._rot ? { rot: Math.round((p._rot.a * 180) / Math.PI) } : {}) });
  }

  // 同じ行で隣り合う文字のかけら（「ド」と「A」が別々の形になっていることがある）は、1つの文字にまとめる
  for (let again = true; again;) {
    again = false;
    const ts = shapes.filter((t) => t.t === 'text' && t._box && !/\n/.test(t.text) && !t.rot);
    for (const a of ts) {
      const b = ts.find((o) => {
        if (o === a) return false;
        const [ax0, ay0, ax1, ay1] = a._box, [bx0, by0, bx1, by1] = o._box;
        const em = Math.max(ay1 - ay0, by1 - by0);
        const ov = Math.min(ay1, by1) - Math.max(ay0, by0);
        return ov > Math.min(ay1 - ay0, by1 - by0) * 0.5 && bx0 >= ax0 && bx0 - ax1 < em * 0.6 && bx0 - ax1 > -em * 0.3;
      });
      if (!b) continue;
      a.text = a.text + b.text;
      a._box = [Math.min(a._box[0], b._box[0]), Math.min(a._box[1], b._box[1]), Math.max(a._box[2], b._box[2]), Math.max(a._box[3], b._box[3])];
      a._c = [(a._box[0] + a._box[2]) / 2, (a._box[1] + a._box[3]) / 2];
      const [tx, ty] = M(a._c); a.x = Math.round(tx); a.y = Math.round(ty);
      shapes.splice(shapes.indexOf(b), 1);
      again = true;
      break;
    }
  }

  // 円のすぐ隣に書いた名前（「兵A」「ダル」など）：番号も中の名前もない円の、その人の名前にする
  // 文字の枠と円のふちのすきまが小さい組から順に、1つの円に1つの文字を結びつける
  {
    const free = persons.filter((x) => !x.no && !x.texts);
    const pairs = [];
    for (const t of shapes) {
      if (t.t !== 'text' || !t._box || /\n/.test(t.text) || !t.text.trim() || [...t.text.trim()].length > 6) continue;
      const [x0, y0, x1, y1] = t._box;
      const em = Math.max(y1 - y0, 1);
      for (const x of free) {
        const r = x.d / 2;
        const dx = Math.max(x0 - x.c[0], 0, x.c[0] - x1), dy = Math.max(y0 - x.c[1], 0, x.c[1] - y1);
        const gap = Math.hypot(dx, dy) - r;
        if (gap < Math.max(r * 0.8, em * 1.2)) pairs.push({ t, x, gap });
      }
    }
    pairs.sort((a, b) => a.gap - b.gap);
    const usedT = new Set(), usedX = new Set();
    for (const { t, x } of pairs) {
      if (usedT.has(t) || usedX.has(x)) continue;
      usedT.add(t); usedX.add(x);
      x.texts = [{ y: t._box[1], x: t._box[0], t: t.text.trim() }];
      // 名前は、元の図と同じ側に置く（あとで動かせる）
      const [cx, cy] = M(x.c), [tx, ty] = M(t._c);
      personShape.get(x).labelOff = [Math.round(tx - cx), Math.round(ty - cy)];
    }
    for (let i = shapes.length - 1; i >= 0; i--) if (usedT.has(shapes[i])) shapes.splice(i, 1);
  }

  // 円の中の名前（上から、左から順につなぐ）
  for (const x of persons) if (x.texts) personShape.get(x).label = x.texts.sort((a, b) => a.y - b.y || a.x - b.x).map((v) => v.t).join('');
  // 人の名前にしたのと同じ文字が、その人のそばに別に残っていたら消す（同じ文字が二重に出ないように）
  for (let i = shapes.length - 1; i >= 0; i--) {
    const t = shapes[i];
    if (t.t !== 'text' || !t._c) continue;
    const tt = t.text.replace(/\s/g, '');
    if (persons.some((x) => x.texts && Math.hypot(x.c[0] - t._c[0], x.c[1] - t._c[1]) < x.d * 1.5 && personShape.get(x).label.replace(/\s/g, '') === tt)) shapes.splice(i, 1);
  }

  // そのほかの形
  const rest = vis.filter((p) => !used.has(p));
  const fillOnly = rest.filter((p) => p.fill && !p.stroke);
  const strokes = rest.filter((p) => p.stroke);
  const bboxArea = (p) => (p.x1 - p.x0) * (p.y1 - p.y0);
  // 囲み・線になった形が曲がった太い矢印なら、矢印にする（sibs：同じ図形の塗りの部分。矢印に含めて捨てる）
  const asBent = (p, list, sibs) => {
    if (list.length !== 1 || !(list[0].t === 'blob' || (list[0].t === 'line' && !list[0].style))) return list;
    const a = bentArrowFor(p, sibs, M);
    if (!a) return list;
    for (const f of sibs) used.add(f);
    // スライドの図形（カーブ矢印など）と同じ形なら、その図形として置く（元と同じ式で描く）
    const polys = [p, ...sibs].flatMap((f) => subpaths(f.path, 8).map((x) => x.pts.map(M)));
    return [fitPreset(polys) || a];
  };
  for (const p of strokes) {
    // 同じ形の塗り（別の命令で塗っていることがある）
    let fc = p.fill && (p.fa ?? 1) > 0.05 ? p.fc : null;
    const twin = fillOnly.find((f) => !used.has(f) && Math.abs(f.x0 - p.x0) < 1.5 && Math.abs(f.x1 - p.x1) < 1.5 && Math.abs(f.y0 - p.y0) < 1.5 && Math.abs(f.y1 - p.y1) < 1.5);
    if (twin) { fc = twin.fc; used.add(twin); }
    used.add(p);
    // 同じ図形の塗りの部分：すぐ前後に描かれていて、線の枠の中に入っているもの
    const e = Math.max(3, Math.max(p.x1 - p.x0, p.y1 - p.y0) * 0.1);
    const sibs = [...(twin ? [twin] : []), ...fillOnly.filter((f) => !used.has(f) && Math.abs(f.seq - p.seq) <= 3 && f.x0 > p.x0 - e && f.x1 < p.x1 + e && f.y0 > p.y0 - e && f.y1 < p.y1 + e)];
    for (const s of asBent(p, shapesOf(p, M, scale, fc, false), sibs)) { s.seq = p.seq; shapes.push(s); }
  }
  for (const p of fillOnly) {
    if (used.has(p) || bboxArea(p) < 4) continue;
    used.add(p);
    for (const s of asBent(p, shapesOf(p, M, scale, p.fc, true), [])) { s.seq = p.seq; shapes.push(s); }
  }
  shapes.sort((a, b) => a.seq - b.seq);
  // 人のそばの文字（キャラ名かもしれない）
  for (const s of shapes) {
    if (s.t !== 'text') continue;
    const near = shapes.filter((x) => x.t === 'person').map((x) => ({ x, d: Math.hypot(x.x - s.x, x.y - s.y) })).sort((a, b) => a.d - b.d)[0];
    if (near && near.d < 75) s.nearNo = near.x.no;
    delete s._c; delete s._box;
  }
  return shapes;
}

// 線だけの形で、離れた線が何本も入っているもの（2本線など）は、1本ずつの線にする。舞台の外にはみ出した部分は切る
const STAGE = [0, 0, 1000, 470];
function shapesOf(p, M, scale, fc, noline) {
  const sp = subpaths(p.path, 8);
  const open = !p.fill && sp.length > 1 && sp.every((x) => !x.closed);
  const list = open ? sp.map((x) => shapeOf({ ...p, path: x.cmds }, M, scale, fc, noline)) : [shapeOf(p, M, scale, fc, noline)];
  const out = [];
  for (const s of list) {
    if (!s) continue;
    if (s.t !== 'line') { out.push(s); continue; }
    for (const pts of clipPoly(s.pts, STAGE)) if (pts.length >= 2) out.push({ ...s, pts });
  }
  return out;
}
// 折れ線を四角の中だけに切る（はみ出したところで切れて、何本かに分かれることもある）
function clipPoly(pts, [x0, y0, x1, y1]) {
  const inR = (q) => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1;
  if (pts.every(inR)) return [pts];
  const cut = (a, b) => {
    // a から b へ進んで、四角の境目を越える点（a が中、b が外）
    let lo = 0, hi = 1;
    for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (inR([a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m])) lo = m; else hi = m; }
    return [Math.round((a[0] + (b[0] - a[0]) * lo) * 10) / 10, Math.round((a[1] + (b[1] - a[1]) * lo) * 10) / 10];
  };
  const out = [];
  let cur = null;
  for (let i = 0; i < pts.length; i++) {
    const q = pts[i], prev = pts[i - 1];
    if (inR(q)) {
      if (!cur) { cur = []; if (prev) cur.push(cut(q, prev)); }
      cur.push(q);
    } else if (cur) { cur.push(cut(prev, q)); out.push(cur); cur = null; }
  }
  if (cur) out.push(cur);
  return out;
}
// 文字の形の傾き（字の並ぶ向き。ほぼ横なら 0）。字の中心をつないだ線の向きで決める
function slantOf(p) {
  const sp = subpaths(p.path, 4);
  if (sp.length < 3) return 0;
  const cs = sp.map((s) => [(s.x0 + s.x1) / 2, (s.y0 + s.y1) / 2]);
  const mx = cs.reduce((a, c) => a + c[0], 0) / cs.length, my = cs.reduce((a, c) => a + c[1], 0) / cs.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const [x, y] of cs) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
  const a = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const tr = sxx + syy, det = sxx * syy - sxy * sxy, l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = tr - l1;
  // 細長く並んでいて、はっきり傾いているときだけ
  if (l1 < l2 * 6 || Math.abs(a) < (12 * Math.PI) / 180 || Math.abs(a) > (78 * Math.PI) / 180) return 0;
  return a;
}
// 字の線の向き（-45〜45度）。輪郭の辺の向きを、長さの重みで 90 度ごとにまとめていちばん多い向き
function strokeAngle(sp) {
  const bins = new Array(90).fill(0);
  for (const s of sp) for (let i = 0; i < s.pts.length; i++) {
    const a = s.pts[i], b = s.pts[(i + 1) % s.pts.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    let d = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    d = ((d % 90) + 90) % 90;
    bins[Math.floor(d) % 90] += len;
  }
  let bi = 0, bv = -1;
  for (let i = 0; i < 90; i++) { const v = bins[(i + 89) % 90] + bins[i] * 2 + bins[(i + 1) % 90]; if (v > bv) { bv = v; bi = i; } }
  const deg = bi + 0.5 > 45 ? bi + 0.5 - 90 : bi + 0.5;
  return (deg * Math.PI) / 180;
}
function rotPt(pt, c, a) {
  const co = Math.cos(a), si = Math.sin(a), dx = pt[0] - c[0], dy = pt[1] - c[1];
  return [c[0] + dx * co - dy * si, c[1] + dx * si + dy * co];
}
function rotatePath(p, a) {
  const c = [(p.x0 + p.x1) / 2, (p.y0 + p.y1) / 2];
  const path = p.path.map((cmd) => {
    const out = [cmd[0]];
    for (let j = 1; j + 1 < cmd.length; j += 2) out.push(...rotPt([cmd[j], cmd[j + 1]], c, a));
    return out;
  });
  const xs = [], ys = [];
  for (const cmd of path) for (let j = 1; j + 1 < cmd.length; j += 2) { xs.push(cmd[j]); ys.push(cmd[j + 1]); }
  return { ...p, path, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}
function shapeOf(p, M, scale, fc, noline) {
  const ops = p.path.map((c) => c[0]).join('');
  const sw = Math.max(1.5, Math.round((p.lw || 0.75) * scale * 10) / 10);
  const dashed = p.dash && p.dash.length && p.dash.some((v) => v > 0);
  const fill = fc ? areaFill(fc) : null;
  const base = {};
  if (dashed) base.dashed = true;
  if (sw !== 3) base.sw = Math.min(8, sw);
  if (fill && fill !== 'white') base.fill = fill; else if (fill === 'white') base.fill = 'white';
  if (noline) base.noline = true;
  // 楕円（ベジエ4本）
  if (/^MCCCCZ?$/.test(ops)) {
    const e = ellipseFit(p.path, M);
    if (e) return { t: 'ellipse', x: R1(e.cx), y: R1(e.cy), rx: R1(e.rx), ry: R1(e.ry), rot: R1(e.rot), ...base };
  }
  // 輪（ドーナツ）：同じ中心の楕円2つ（外と内）。内側は穴（hole：輪の太さ）
  if (/^MC{4,6}Z?MC{4,6}Z?$/.test(ops)) {
    const k = p.path.findIndex((c, i) => i > 0 && c[0] === 'M');
    const o = ellipseFit(p.path.slice(0, k), M), n = ellipseFit(p.path.slice(k), M);
    const [out, inn] = o && n && o.rx * o.ry >= n.rx * n.ry ? [o, n] : [n, o];
    if (out && inn && Math.hypot(out.cx - inn.cx, out.cy - inn.cy) < Math.max(2, out.rx * 0.05)) {
      const hole = ((out.rx - inn.rx) + (out.ry - inn.ry)) / 2;
      if (hole > 1 && hole < Math.min(out.rx, out.ry) * 0.95) return { t: 'ellipse', x: R1(out.cx), y: R1(out.cy), rx: R1(out.rx), ry: R1(out.ry), rot: R1(out.rot), hole: R1(hole), ...base };
    }
  }
  const sp = subpaths(p.path, 8);
  if (!sp.length) return null;
  // 四角（軸に沿った4点）
  if (sp.length === 1 && /^ML{3,4}Z$/.test(ops)) {
    const q = sp[0].pts.map(M);
    const xs = q.map((v) => v[0]), ys = q.map((v) => v[1]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const axis = q.every((v) => (Math.abs(v[0] - x0) < 1.5 || Math.abs(v[0] - x1) < 1.5) && (Math.abs(v[1] - y0) < 1.5 || Math.abs(v[1] - y1) < 1.5));
    if (axis && x1 - x0 > 3 && y1 - y0 > 3) return { t: 'rect', x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2), w: Math.round(x1 - x0), h: Math.round(y1 - y0), ...base };
  }
  const main = sp.sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0))[0];
  const pts = dedupe(main.pts.map(M));
  // 線で描いた形でも、始まりと終わりがほぼ同じなら閉じた形（白抜き矢印の外形など）
  const nearlyClosed = pts.length >= 4 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 6;
  if ((main.closed || nearlyClosed) && pts.length >= 3) return blockArrowOf(pts) || { t: 'blob', sharp: true, pts, ...base };
  if (pts.length >= 2) { const s = { t: 'line', pts, ...base }; delete s.fill; delete s.noline; return s; }
  return null;
}
const R1 = (v) => Math.round(v * 10) / 10;
// 4本のベジエで描いた楕円の中心・半径・傾き（楕円でなければ null。三日月のように、4本の曲線でも楕円でない形もある）
function ellipseFit(path, M) {
  const nC = path.filter((c) => c[0] === 'C').length;
  let cx, cy, rx, ry, ca;
  if (nC === 4) {
    const P = [path[0].slice(1, 3), ...path.slice(1, 5).map((c) => c.slice(5, 7))].slice(0, 4).map(M);
    cx = (P[0][0] + P[1][0] + P[2][0] + P[3][0]) / 4; cy = (P[0][1] + P[1][1] + P[2][1] + P[3][1]) / 4;
    const ax = (P[0][0] - P[2][0]) / 2, ay = (P[0][1] - P[2][1]) / 2, bx = (P[1][0] - P[3][0]) / 2, by = (P[1][1] - P[3][1]) / 2;
    rx = Math.hypot(ax, ay); ry = Math.hypot(bx, by); ca = Math.atan2(ay, ax);
  } else {
    // 曲線が5本・6本のとき（弧の分け方が違う）：点の広がりの向きから軸を決める
    const pts = subpaths(path, 8).flatMap((q) => q.pts).map(M);
    const xs = pts.map((q) => q[0]), ys = pts.map((q) => q[1]);
    cx = (Math.min(...xs) + Math.max(...xs)) / 2; cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    let sxx = 0, syy = 0, sxy = 0;
    for (const [x, y] of pts) { sxx += (x - cx) ** 2; syy += (y - cy) ** 2; sxy += (x - cx) * (y - cy); }
    ca = Math.abs(sxy) < 1e-9 * (sxx + syy) ? (sxx >= syy ? 0 : Math.PI / 2) : 0.5 * Math.atan2(2 * sxy, sxx - syy);
    const u = pts.map(([x, y]) => Math.abs((x - cx) * Math.cos(ca) + (y - cy) * Math.sin(ca))), v = pts.map(([x, y]) => Math.abs(-(x - cx) * Math.sin(ca) + (y - cy) * Math.cos(ca)));
    rx = Math.max(...u); ry = Math.max(...v);
    // 中心は、回した向きで見た両端の真ん中
    const pu = pts.map(([x, y]) => (x - cx) * Math.cos(ca) + (y - cy) * Math.sin(ca)), pv = pts.map(([x, y]) => -(x - cx) * Math.sin(ca) + (y - cy) * Math.cos(ca));
    const mu = (Math.min(...pu) + Math.max(...pu)) / 2, mv = (Math.min(...pv) + Math.max(...pv)) / 2;
    cx += mu * Math.cos(ca) - mv * Math.sin(ca); cy += mu * Math.sin(ca) + mv * Math.cos(ca);
    rx = (Math.max(...pu) - Math.min(...pu)) / 2; ry = (Math.max(...pv) - Math.min(...pv)) / 2;
    // ほぼ円なら、向きは決まらないので、傾けずに枠の大きさで
    if (Math.abs(rx - ry) < Math.max(rx, ry) * 0.05) {
      ca = 0; cx = (Math.min(...xs) + Math.max(...xs)) / 2; cy = (Math.min(...ys) + Math.max(...ys)) / 2;
      rx = (Math.max(...xs) - Math.min(...xs)) / 2; ry = (Math.max(...ys) - Math.min(...ys)) / 2;
    }
  }
  const cc = Math.cos(-ca), ss = Math.sin(-ca);
  const onEllipse = subpaths(path, 8).every((q) => q.pts.every((pt) => {
    const [X, Y] = M(pt), dx = X - cx, dy = Y - cy, u = dx * cc - dy * ss, v = dx * ss + dy * cc;
    return Math.abs(Math.hypot(u / rx, v / ry) - 1) < 0.12;
  }));
  if (!onEllipse || rx <= 2 || ry <= 2) return null;
  return { cx, cy, rx, ry, rot: (ca * 180) / Math.PI };
}
function dedupe(pts) {
  const out = [];
  for (const q of pts) { const l = out[out.length - 1]; if (!l || Math.hypot(l[0] - q[0], l[1] - q[1]) > 0.8) out.push(q); }
  if (out.length > 2) { const a = out[0], b = out[out.length - 1]; if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.8) out.pop(); }
  return out;
}

// 白抜きの太い矢印の外形（片方向は角7つ、両方向は角10）なら、図解メーカーの太い矢印にする。違えば null
// 向き・長さ・位置（矢の元から先まで）と軸の太さを元のまま使う。先の三角の大きさは図解メーカーの決まりの形になる
function blockArrowOf(pts) {
  // 角だけを残す（まっすぐ並んだ点・ごく近い点は除く）
  let q = pts.slice();
  if (q.length > 3 && Math.hypot(q[0][0] - q[q.length - 1][0], q[0][1] - q[q.length - 1][1]) < 6) q.pop();
  for (let changed = true; changed && q.length > 3;) {
    changed = false;
    for (let i = 0; i < q.length; i++) {
      const a = q[(i + q.length - 1) % q.length], b = q[i], c = q[(i + 1) % q.length];
      const ab = Math.hypot(b[0] - a[0], b[1] - a[1]), bc = Math.hypot(c[0] - b[0], c[1] - b[1]);
      const turn = ab && bc ? Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) / (ab * bc) : 0;
      const dot = (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]);
      if (ab < 1 || (turn < 0.1 && dot > 0)) { q.splice(i, 1); changed = true; break; }
    }
  }
  const n = q.length;
  if (n !== 7 && n !== 10) return null;
  const P = (i) => q[((i % n) + n) % n];
  const r1 = (v) => Math.round(v * 10) / 10;
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  // 軸 s→e に対して、a と b が向かい合っているか（中点が軸の上、a-b が軸に直角）。ずれの大きさを返す
  const pairErr = (s, e, a, b) => {
    const L = dist(s, e), ux = (e[0] - s[0]) / L, uy = (e[1] - s[1]) / L;
    const m = mid(a, b), w = dist(a, b) || 1;
    const off = Math.abs((m[0] - s[0]) * -uy + (m[1] - s[1]) * ux);
    const tilt = Math.abs((b[0] - a[0]) * ux + (b[1] - a[1]) * uy) / w;
    return { off, tilt, w, along: (m[0] - s[0]) * ux + (m[1] - s[1]) * uy };
  };
  let best = null;
  for (let i = 0; i < n; i++) {
    if (n === 7) {
      // 先・返し・首・元・元・首・返し
      const tip = P(i), T = mid(P(i + 3), P(i + 4)), L = dist(T, tip);
      if (L < 10) continue;
      const pr = [[P(i + 1), P(i + 6)], [P(i + 2), P(i + 5)], [P(i + 3), P(i + 4)]].map(([a, b]) => pairErr(T, tip, a, b));
      const [barb, neck, tail] = pr;
      const tol = Math.max(1.5, barb.w * 0.12);
      if (pr.some((x) => x.off > tol || x.tilt > 0.12)) continue;
      if (Math.abs(neck.w - tail.w) > tol || barb.w < neck.w * 1.15) continue;
      if (Math.abs(neck.along - barb.along) > tol || neck.along < L * 0.1 || neck.along > L - 3) continue;
      const err = pr.reduce((a, x) => a + x.off + x.tilt * x.w, 0);
      if (!best || err < best.err) best = { err, s: { t: 'arrow', style: 'block', head: 'end', width: Math.max(6, Math.round(neck.w)), x1: r1(T[0]), y1: r1(T[1]), x2: r1(tip[0]), y2: r1(tip[1]) } };
    } else {
      // 先A・返し・首・首・返し・先B・返し・首・首・返し
      const A = P(i), B = P(i + 5), L = dist(A, B);
      if (L < 10) continue;
      const pr = [[P(i + 1), P(i + 9)], [P(i + 2), P(i + 8)], [P(i + 3), P(i + 7)], [P(i + 4), P(i + 6)]].map(([a, b]) => pairErr(A, B, a, b));
      const [ba, na, nb, bb] = pr;
      const tol = Math.max(1.5, Math.max(ba.w, bb.w) * 0.12);
      if (pr.some((x) => x.off > tol || x.tilt > 0.12)) continue;
      if (Math.abs(na.w - nb.w) > tol || ba.w < na.w * 1.15 || bb.w < nb.w * 1.15) continue;
      if (Math.abs(na.along - ba.along) > tol || Math.abs(nb.along - bb.along) > tol || !(na.along > 3 && na.along < nb.along && nb.along < L - 3)) continue;
      const err = pr.reduce((a, x) => a + x.off + x.tilt * x.w, 0);
      if (!best || err < best.err) best = { err, s: { t: 'line', style: 'block', head: 'both', width: Math.max(6, Math.round((na.w + nb.w) / 2)), pts: [[r1(A[0]), r1(A[1])], [r1(B[0]), r1(B[1])]] } };
    }
  }
  return best ? best.s : null;
}

// 曲がった白抜きの太い矢印（U ターン矢印・曲がり矢印・上へ曲がって横を向く矢印など）なら、中心線に沿った太い矢印にする。違えば null
// p：外形の線の形、sibs：同じ図形の塗りの部分（曲がり矢印の裏側など）
function bentArrowFor(p, sibs, M) {
  const lines = subpaths(p.path, 8).map((x) => {
    const pts = dedupe(x.pts.map(M));
    const near = pts.length >= 4 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 6;
    return { pts, closed: x.closed || near || p.fill };
  });
  const regions = [...lines.filter((l) => l.closed).map((l) => l.pts), ...sibs.flatMap((f) => subpaths(f.path, 8).map((x) => dedupe(x.pts.map(M))))].filter((q) => q.length >= 3);
  return bentArrowOf(lines, regions);
}
// lines：外形の線（{ pts, closed } の並び）、regions：矢印の中の範囲（多角形の並び。どれかの中なら矢印の中）
// 矢の先（首・返し・先・返し・首）を見つけ、首の真ん中から元のほうへ、矢印の中の幅の真ん中をたどって中心線を作る
// 矢印の外に出たところ（元の端）まで行けたら矢印とする
function bentArrowOf(lines, regions) {
  if (!regions.length) return null;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  // 矢の先：首・返し・先・返し・首 が続き、返しどうし・首どうしが先の向きに対して向かい合っている
  let head = null;
  for (const l of lines) {
    const p = l.pts, n = p.length;
    if (n < 5) continue;
    for (let i = 0; i < n; i++) {
      if (!l.closed && (i < 2 || i > n - 3)) continue;
      const Q = (k) => p[(((i + k) % n) + n) % n];
      const n1 = Q(-2), b1 = Q(-1), tip = Q(0), b2 = Q(1), n2 = Q(2);
      const Nm = mid(n1, n2), L = dist(Nm, tip), wn = dist(n1, n2), wb = dist(b1, b2);
      if (L < 3 || wn < 4 || wb < wn * 1.15) continue;
      const ux = (tip[0] - Nm[0]) / L, uy = (tip[1] - Nm[1]) / L;
      const along = (q) => (q[0] - Nm[0]) * ux + (q[1] - Nm[1]) * uy;
      const off = (q) => (q[0] - Nm[0]) * -uy + (q[1] - Nm[1]) * ux;
      const tol = Math.max(1.5, wb * 0.15);
      const Bm = mid(b1, b2);
      if (Math.abs(off(Bm)) > tol || Math.abs(along(b1)) > tol || Math.abs(along(b2)) > tol) continue;
      if (Math.abs(dist(tip, b1) - dist(tip, b2)) > Math.max(dist(tip, b1), dist(tip, b2)) * 0.2) continue;
      if (Math.sign(off(b1)) === Math.sign(off(b2)) || Math.sign(off(n1)) !== Math.sign(off(b1))) continue;
      const err = Math.abs(off(Bm)) + Math.abs(along(b1)) + Math.abs(along(b2));
      if (!head || err < head.err) head = { err, tip, Nm, wn, wb, u: [ux, uy] };
    }
  }
  if (!head) return null;
  const inPoly = (q, poly) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < ((b[0] - a[0]) * (q[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  };
  const inside = (q) => regions.some((r) => inPoly(q, r));
  const w = head.wn, step = Math.max(2, w * 0.25), fine = Math.max(0.5, w / 24);
  // q から向き d へ、矢印の外に出るまでの長さ（far まで）
  const reach = (q, d, far) => { let t = 0; while (t < far && inside([q[0] + d[0] * (t + fine), q[1] + d[1] * (t + fine)])) t += fine; return t; };
  let C = head.Nm, dir = [-head.u[0], -head.u[1]];
  const center = [C];
  let total = 0, done = false;
  const widths = [];
  for (let it = 0; it < 4000 && total < 5000; it++) {
    let P = [C[0] + dir[0] * step, C[1] + dir[1] * step];
    if (!inside(P)) {
      // 少し先（向きを少し変えた先も）がまた矢印の中なら、ねじれて細くなったところなので進む。そうでなければ元の端
      let next = null;
      for (const a of [0, 15, -15, 30, -30, 45, -45, 60, -60]) {
        const r = (a * Math.PI) / 180, d = [dir[0] * Math.cos(r) - dir[1] * Math.sin(r), dir[0] * Math.sin(r) + dir[1] * Math.cos(r)];
        for (let k = a ? 3 : 2; k <= 6 && !next; k++) { const Q = [C[0] + d[0] * step * k, C[1] + d[1] * step * k]; if (inside(Q)) next = Q; }
        if (next) break;
      }
      if (!next) {
        const t = reach(C, dir, step);
        center.push([C[0] + dir[0] * t, C[1] + dir[1] * t]);
        done = true;
        break;
      }
      P = next;
    }
    // 向きに直角に両側へ、矢印の外までの長さ。幅の真ん中へ寄せる
    const nx = -dir[1], ny = dir[0];
    const da = reach(P, [nx, ny], w * 2), db = reach(P, [-nx, -ny], w * 2);
    widths.push([total, da + db]);
    const sh = (da - db) / 2;
    const Cn = [P[0] + nx * sh, P[1] + ny * sh];
    const d = dist(C, Cn);
    if (d < 1e-6) return null;
    dir = [(Cn[0] - C[0]) / d, (Cn[1] - C[1]) / d];
    total += d;
    C = Cn;
    center.push(C);
  }
  if (!done || total < w) return null;
  // 元の端の手前で幅が広がっていたら、そこにも矢の先がある（両方向・曲がった両方向の矢印など）ので、矢印にしない
  if (widths.some(([d, ww]) => d > total - w * 1.5 && ww > w * 1.35)) return null;
  // 元 → 先 の順。ねじれたところのがたつきをならし（両端はそのまま）、点を間引く（まっすぐなところは端だけ）
  let pts = center.reverse();
  for (let r = 0; r < 3; r++) pts = pts.map((q, i) => (i === 0 || i === pts.length - 1 ? q : [(pts[i - 1][0] + q[0] * 2 + pts[i + 1][0]) / 4, (pts[i - 1][1] + q[1] * 2 + pts[i + 1][1]) / 4]));
  pts.push(head.tip);
  // 矢印の中が、ほぼ中心線のまわり（軸の幅。矢の先は返しの幅）に収まること。収まらない（先が2つある矢印など）なら矢印にしない
  {
    const segD = (q, a, b) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L2));
      return Math.hypot(q[0] - a[0] - dx * t, q[1] - a[1] - dy * t);
    };
    const xs = regions.flat().map((q) => q[0]), ys = regions.flat().map((q) => q[1]);
    const g = Math.max(1, w / 6), r = w / 2 + g * 1.5, rh = head.wb / 2 + g;
    let all = 0, near = 0;
    for (let x = Math.min(...xs) + g / 2; x < Math.max(...xs); x += g) for (let y = Math.min(...ys) + g / 2; y < Math.max(...ys); y += g) {
      if (!inside([x, y])) continue;
      all++;
      if (segD([x, y], head.Nm, head.tip) <= rh) { near++; continue; }
      for (let i = 0; i + 1 < pts.length; i++) if (segD([x, y], pts[i], pts[i + 1]) <= r) { near++; break; }
    }
    if (!all || near / all < 0.95) return null;
  }
  const keep = (a, z) => {
    let k = -1, dm = 0;
    const L = dist(pts[a], pts[z]) || 1;
    for (let i = a + 1; i < z; i++) {
      const dd = Math.abs((pts[z][0] - pts[a][0]) * (pts[a][1] - pts[i][1]) - (pts[a][0] - pts[i][0]) * (pts[z][1] - pts[a][1])) / L;
      if (dd > dm) { dm = dd; k = i; }
    }
    return dm > 1 ? [...keep(a, k), ...keep(k, z).slice(1)] : [pts[a], pts[z]];
  };
  const r1 = (v) => Math.round(v * 10) / 10;
  const out = keep(0, pts.length - 1).map((q) => [r1(q[0]), r1(q[1])]);
  return { t: 'line', style: 'block', head: 'end', width: Math.max(6, Math.round(w)), ...(out.length > 2 ? { mode: 'smooth' } : {}), pts: out };
}

// ---------- Googleの図形描画（SVG）を、PDFのページと同じ形にする ----------
// 返り値：{ page: { paths, figs }, fig }（座標は pt に近い大きさにそろえる：舞台の背景画像の幅 ≒ 335）
function parseColor(c) {
  if (!c || c === 'none') return null;
  const m = /^#([0-9a-f]{6})$/i.exec(c.trim());
  if (m) { const n = parseInt(m[1], 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }
  const r = /rgba?\(([^)]+)\)/.exec(c);
  if (r) { const p = r[1].split(/[\s,]+/).map(Number); return [p[0] / 255, p[1] / 255, p[2] / 255]; }
  if (/^#([0-9a-f]{3})$/i.test(c)) { const h = c.slice(1); return [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16) / 255); }
  return [0, 0, 0];
}
const mulM = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
function parseTransform(t) {
  let m = [1, 0, 0, 1, 0, 0];
  if (!t) return m;
  const re = /(matrix|translate|scale)\(([^)]*)\)/g;
  let x;
  while ((x = re.exec(t))) {
    const v = x[2].split(/[\s,]+/).filter(Boolean).map(Number);
    if (x[1] === 'matrix') m = mulM(m, v);
    else if (x[1] === 'translate') m = mulM(m, [1, 0, 0, 1, v[0] || 0, v[1] || 0]);
    else if (x[1] === 'scale') m = mulM(m, [v[0], 0, 0, v[1] ?? v[0], 0, 0]);
  }
  return m;
}
// SVG の d（相対・絶対の m l h v c s q t z）→ ['M',x,y] ['L',x,y] ['C',…] ['Z']（行列をかける）
function svgD(d, M) {
  const P = (x, y) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]];
  const toks = String(d).match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || [];
  const out = [];
  let i = 0, cmd = '', cx = 0, cy = 0, sx = 0, sy = 0, lc = null, lq = null;
  const n = () => Number(toks[i++]);
  const num = () => i < toks.length && !/^[a-zA-Z]$/.test(toks[i]);
  while (i < toks.length) {
    if (/^[a-zA-Z]$/.test(toks[i])) cmd = toks[i++];
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase();
    if (C === 'Z') { out.push(['Z']); cx = sx; cy = sy; lc = lq = null; continue; }
    if (!num()) { i++; continue; }
    if (C === 'M') { let x = n(), y = n(); if (rel) { x += cx; y += cy; } out.push(['M', ...P(x, y)]); cx = sx = x; cy = sy = y; cmd = rel ? 'l' : 'L'; lc = lq = null; }
    else if (C === 'L') { let x = n(), y = n(); if (rel) { x += cx; y += cy; } out.push(['L', ...P(x, y)]); cx = x; cy = y; lc = lq = null; }
    else if (C === 'H') { let x = n(); if (rel) x += cx; out.push(['L', ...P(x, cy)]); cx = x; lc = lq = null; }
    else if (C === 'V') { let y = n(); if (rel) y += cy; out.push(['L', ...P(cx, y)]); cy = y; lc = lq = null; }
    else if (C === 'C' || C === 'S') {
      let x1, y1;
      if (C === 'C') { x1 = n(); y1 = n(); if (rel) { x1 += cx; y1 += cy; } } else { x1 = lc ? 2 * cx - lc[0] : cx; y1 = lc ? 2 * cy - lc[1] : cy; }
      let x2 = n(), y2 = n(), x = n(), y = n();
      if (rel) { x2 += cx; y2 += cy; x += cx; y += cy; }
      out.push(['C', ...P(x1, y1), ...P(x2, y2), ...P(x, y)]); lc = [x2, y2]; lq = null; cx = x; cy = y;
    } else if (C === 'Q' || C === 'T') {
      let qx, qy;
      if (C === 'Q') { qx = n(); qy = n(); if (rel) { qx += cx; qy += cy; } } else { qx = lq ? 2 * cx - lq[0] : cx; qy = lq ? 2 * cy - lq[1] : cy; }
      let x = n(), y = n(); if (rel) { x += cx; y += cy; }
      out.push(['C', ...P(cx + (2 / 3) * (qx - cx), cy + (2 / 3) * (qy - cy)), ...P(x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y)), ...P(x, y)]);
      lq = [qx, qy]; lc = null; cx = x; cy = y;
    } else i++;
  }
  return out;
}
// pdf：同じ図形描画を PDF で取り出したページ（{ width, height, glyphs }）。あれば、その文字を page.texts にする
export function svgToPage(svg, pdf = null) {
  const items = []; // { kind:'path'|'image', attrs, m }
  const stack = [[1, 0, 0, 1, 0, 0]];
  const attrsOf = (s) => { const a = {}; const re = /([\w:-]+)="([^"]*)"/g; let x; while ((x = re.exec(s))) a[x[1]] = x[2]; return a; };
  const re = /<(\/?)(g|path|image|clipPath|svg)\b([^>]*?)(\/?)>/g;
  let x, inClip = 0, clipId = '';
  const clips = {}; // 切り抜きの形（id → path の d）。写真のトリミングに使う
  while ((x = re.exec(svg))) {
    const [, close, tag, rest, self] = x;
    if (tag === 'clipPath') { if (close) inClip--; else if (!self) { inClip++; clipId = attrsOf(rest).id || ''; } continue; }
    if (inClip && tag === 'path' && clipId && !clips[clipId]) clips[clipId] = attrsOf(rest).d || '';
    if (tag === 'g') {
      if (close) stack.pop();
      else { const a = attrsOf(rest); const m = mulM(stack[stack.length - 1], parseTransform(a.transform)); if (!self) stack.push(m); }
      continue;
    }
    if (inClip || close) continue;
    if (tag === 'path') items.push({ kind: 'path', a: attrsOf(rest), m: stack[stack.length - 1] });
    if (tag === 'image') items.push({ kind: 'image', a: attrsOf(rest), m: stack[stack.length - 1] });
  }
  // 背景の画像（舞台の枠）
  const imgs = items.filter((it) => it.kind === 'image').map((it) => {
    const a = it.a, m = mulM(it.m, parseTransform(a.transform));
    const x = +a.x || 0, y = +a.y || 0, w = +a.width || 0, hh = +a.height || 0;
    // トリミングした写真：見えているのは切り抜きの形の中だけ（写真の中の割合 crop を覚えて、枠を探すときも切り取る）
    let bx = [x, x + w], by = [y, y + hh], crop = null;
    const cid = (/url\(#([^)]+)\)/.exec(a['clip-path'] || '') || [])[1];
    if (cid && clips[cid] && w > 0 && hh > 0) {
      const cp = svgD(clips[cid], [1, 0, 0, 1, 0, 0]);
      const cxs = [], cys = [];
      for (const c of cp) for (let j = 1; j < c.length; j += 2) { cxs.push(c[j]); cys.push(c[j + 1]); }
      if (cxs.length) {
        const nx = [Math.max(x, Math.min(...cxs)), Math.min(x + w, Math.max(...cxs))], ny = [Math.max(y, Math.min(...cys)), Math.min(y + hh, Math.max(...cys))];
        if (nx[1] - nx[0] > 1 && ny[1] - ny[0] > 1 && (nx[1] - nx[0] < w - 1 || ny[1] - ny[0] < hh - 1)) {
          bx = nx; by = ny;
          crop = [(nx[0] - x) / w, (ny[0] - y) / hh, (nx[1] - x) / w, (ny[1] - y) / hh];
        }
      }
    }
    const xs = bx.map((v) => m[0] * v + m[4]), ys = by.map((v) => m[3] * v + m[5]);
    return { it, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), href: a['xlink:href'] || a.href || '', crop };
  }).sort((p, q) => (q.x1 - q.x0) * (q.y1 - q.y0) - (p.x1 - p.x0) * (p.y1 - p.y0));
  // 舞台の枠の画像：横長（1.8倍より横長）のいちばん大きい画像。なければ、いちばん大きい画像が少し横長（1.4倍より）ならそれ
  //（AI などで作った図解の絵を敷いて、その上に人を置いた図。絵の中の舞台の枠は frameOf で探す）
  const ratio = (im) => (im.x1 - im.x0) / Math.max(1, im.y1 - im.y0);
  const bg = imgs.find((im) => ratio(im) > 1.8) || (imgs[0] && ratio(imgs[0]) > 1.4 ? imgs[0] : null);
  const vb = (/viewBox="([^"]+)"/.exec(svg) || [])[1];
  const [vx, vy, vw, vh] = vb ? vb.split(/[\s,]+/).map(Number) : [0, 0, 800, 600];
  const frameBox = bg || { x0: vx, y0: vy, x1: vx + vw, y1: vy + vh };
  const k = 335 / (frameBox.x1 - frameBox.x0);
  const S = [k, 0, 0, k, -frameBox.x0 * k, -frameBox.y0 * k];
  const paths = [];
  let seq = 0;
  // 絵（舞台の枠の画像など）の後ろに隠れた図形は、図形描画でも見えないので取り込まない
  //（古い図の上に枠の絵をもう1枚重ねて描き直した図がある）
  const covers = items.map((it, i) => ({ it, i })).filter(({ it }) => it.kind === 'image').map(({ it, i }) => {
    const im = imgs.find((q) => q.it === it);
    return { i, x0: im.x0 * k - frameBox.x0 * k, x1: im.x1 * k - frameBox.x0 * k, y0: im.y0 * k - frameBox.y0 * k, y1: im.y1 * k - frameBox.y0 * k };
  });
  for (let ii = 0; ii < items.length; ii++) {
    const it = items[ii];
    if (it.kind !== 'path') continue;
    const a = it.a;
    const M = mulM(S, mulM(it.m, parseTransform(a.transform)));
    const fill = a.fill && a.fill !== 'none' ? parseColor(a.fill) : null;
    const stroke = a.stroke && a.stroke !== 'none' ? parseColor(a.stroke) : null;
    if (!fill && !stroke) continue;
    const path = svgD(a.d || '', M);
    if (!path.length) continue;
    const xs = [], ys = [];
    for (const c of path) for (let j = 1; j < c.length; j += 2) { xs.push(c[j]); ys.push(c[j + 1]); }
    const sc = Math.sqrt(Math.abs(M[0] * M[3] - M[1] * M[2]));
    const bx = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    if (covers.some((c) => c.i > ii && bx[0] >= c.x0 - 0.5 && bx[1] <= c.x1 + 0.5 && bx[2] >= c.y0 - 0.5 && bx[3] <= c.y1 + 0.5)) continue;
    paths.push({
      seq: seq++, path, fill: !!fill, stroke: !!stroke, eo: a['fill-rule'] === 'evenodd',
      fa: fill ? (a['fill-opacity'] != null ? +a['fill-opacity'] : 1) : 0, sa: stroke ? (a['stroke-opacity'] != null ? +a['stroke-opacity'] : 1) : 0,
      fc: fill || [0, 0, 0], sc: stroke || [0, 0, 0], lw: (a['stroke-width'] != null ? +a['stroke-width'] : 1) * sc,
      dash: a['stroke-dasharray'] && a['stroke-dasharray'] !== 'none' ? a['stroke-dasharray'].split(/[\s,]+/).map((v) => +v * sc) : [],
      x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys),
    });
  }
  const T = (v, o) => v * k + o;
  const fig = { kind: 'image', x0: 0, y0: 0, x1: (frameBox.x1 - frameBox.x0) * k, y1: (frameBox.y1 - frameBox.y0) * k, seq: -1 };
  if (bg && /^data:/.test(bg.href)) {
    fig.load = async () => {
      const blob = await (await fetch(bg.href)).blob();
      if (!bg.crop || typeof createImageBitmap === 'undefined') return blob;
      // トリミングした写真は、見えている所だけにして枠を探す
      const bmp = await createImageBitmap(blob);
      const [a0, b0, a1, b1] = bg.crop;
      const sx = Math.round(a0 * bmp.width), sy = Math.round(b0 * bmp.height), sw = Math.max(1, Math.round((a1 - a0) * bmp.width)), sh = Math.max(1, Math.round((b1 - b0) * bmp.height));
      const cv = document.createElement('canvas'); cv.width = sw; cv.height = sh;
      cv.getContext('2d').drawImage(bmp, sx, sy, sw, sh, 0, 0, sw, sh);
      return await new Promise((res) => cv.toBlob((b) => res(b || blob), 'image/png'));
    };
  }
  void T;
  // PDF の文字の位置（PDF のページ ＝ 図形描画の全体 ＝ SVG の viewBox）を、上の paths と同じ座標にする
  const texts = [];
  if (pdf && pdf.glyphs && pdf.width && pdf.height) {
    const kx = vw / pdf.width, ky = vh / pdf.height;
    for (const g of pdf.glyphs) {
      if (!g.text || !String(g.text).trim()) continue;
      texts.push({ text: g.text, x: (vx + g.x * kx - frameBox.x0) * k, y: (vy + g.y * ky - frameBox.y0) * k, w: (g.w || 0) * kx * k, size: (g.size || 10) * ky * k });
    }
  }
  return { page: { paths, figs: [fig], glyphs: [], texts }, fig, hasFrame: !!bg };
}
