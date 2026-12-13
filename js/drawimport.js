// 取り込んだ図形描画（PDFのベクター）を、図解メーカーの図（diagram）として保存する形にする
import { newId } from './db.js';
import { LAYER, insideShape, shapeArea, textBox, isRegion, shapeCenter, NAME_FS, textW } from './stage.js';
import { packSpots } from './pack.js';
import { numberCast, roleLink } from './cast.js';
import { convertDrawing, frameOf, svgToPage } from './drawconv.js';

// 役の表記・役名（1字のものも）。人の円の中の名前を読むときの候補
function labelsOf({ cast = [], roleList = [] } = {}) {
  const out = new Set();
  const add = (v) => { const t = String(v || '').replace(/\s/g, ''); if (t) out.add(t); };
  for (const c of cast) for (const r of c.roles || []) { add(r.label); add(r.name); }
  for (const r of roleList) { add(r.label); add(r.name); }
  return [...out];
}
// 図の中の文字を読み違えたとき、近い名前に直すための言葉（メンバーの名前・役名・役の表記）
function vocabOf({ cast = [], roleList = [] } = {}) {
  const out = new Set();
  const add = (v) => { const t = String(v || '').replace(/\s/g, ''); if (t.length >= 2) out.add(t); };
  for (const c of cast) { add(c.name); for (const r of c.roles || []) { add(r.name); add(r.label); } }
  for (const r of roleList) { add(r.name); add(r.label); }
  return [...out];
}

// 舞台の図らしいか（横長の背景画像）
export function isStageFig(f) {
  if (!f || f.kind !== 'image') return false;
  const ar = (f.x1 - f.x0) / Math.max(1, f.y1 - f.y0);
  return ar > 1.9 && ar < 2.7 && f.x1 - f.x0 > 80;
}

// page・fig：readPdf の結果 / cast：メンバー一覧（番号→人）/ chars：文字の候補
export async function diagramFromPdf(page, fig, opts = {}) {
  const frame = await frameOf(fig);
  return toDiagram(await convertDrawing(page, fig, { chars: opts.chars || '', frame, words: vocabOf(opts), labels: labelsOf(opts) }), opts);
}
// Googleの図形描画の SVG から
// opts.pdf：同じ図形描画の PDF（readPdf のページ）。あれば図の中の文字をそこから取る
export async function diagramFromSvg(svg, opts = {}) {
  const { page, fig } = svgToPage(svg, opts.pdf || null);
  const frame = await frameOf(fig);
  return toDiagram(await convertDrawing(page, fig, { chars: opts.chars || '', frame, words: vocabOf(opts), labels: labelsOf(opts) }), opts);
}
// SVG を写真（PNG）にする（「写真のまま入れる」とき・図に直せなかったとき）
export function svgToPng(svg) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    const im = new Image();
    im.onload = () => {
      const vb = (/viewBox="([^"]+)"/.exec(svg) || [])[1];
      const [, , vw, vh] = vb ? vb.split(/[\s,]+/).map(Number) : [0, 0, 800, 600];
      const k = 1600 / vw;
      const cv = document.createElement('canvas'); cv.width = 1600; cv.height = Math.round(vh * k);
      const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.drawImage(im, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      // まわりの余白を切る
      const d = g.getImageData(0, 0, cv.width, cv.height).data;
      let x0 = cv.width, y0 = cv.height, x1 = -1, y1 = -1;
      for (let y = 0; y < cv.height; y += 2) for (let x = 0; x < cv.width; x += 2) {
        const k = (y * cv.width + x) * 4;
        if (d[k] + d[k + 1] + d[k + 2] < 740) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      if (x1 < 0) { cv.toBlob((b) => resolve(b), 'image/png'); return; }
      const pad = 8;
      x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(cv.width, x1 + pad); y1 = Math.min(cv.height, y1 + pad);
      const c2 = document.createElement('canvas'); c2.width = x1 - x0; c2.height = y1 - y0;
      c2.getContext('2d').drawImage(cv, x0, y0, c2.width, c2.height, 0, 0, c2.width, c2.height);
      c2.toBlob((b) => resolve(b), 'image/png');
    };
    im.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    im.src = url;
  });
}
// すでに舞台の座標になっている形の並びから（Googleスライドの図形など）
export function diagramFromShapes(list, opts = {}) { return toDiagram(list, opts); }
async function toDiagram(list, { cast = [], roleList = [] } = {}) {
  const persons = list.filter((s) => s.t === 'person');
  const placedNos = new Set(persons.filter((p) => p.no && !p.drop).map((p) => String(p.no)));
  if (persons.length + list.filter((s) => s.t !== 'person' && s.t !== 'text').length < 1) return null;
  const nums = numberCast(cast);
  const byNo = {};
  for (const c of nums) byNo[c.no] = c;
  const shapes = {};
  const roleVis = {};
  const shown = new Set();
  const byRole = new Set();
  let k = 0;
  const base = Date.now();
  // その人の役の表記。メンバーの役に表記がなければ、役の一覧の表記（図に出るキャラ名と同じ）
  const labelOf = (c) => {
    const r = c && c.roles && c.roles[0];
    if (!r) return '';
    const hit = r.label ? null : roleLink(r, roleList);
    return r.label || (hit && hit.label) || '';
  };
  // キャラ名（人のそばの、その人の役の表記と同じ文字）は、図の文字ではなく「キャラ名を表示」にする
  for (const s of list) {
    if (s.t !== 'text' || !s.nearNo) continue;
    const c = byNo[s.nearNo];
    const label = labelOf(c);
    if (label && label.replace(/\s/g, '') === s.text.replace(/\s/g, '')) { shown.add(c.id); s.drop = true; }
  }
  // 図形の中に書いてある文字は、その図形の名前にする（いちばん小さい、文字がすっぽり入る図形）
  nameRegions(list);
  for (const s of list) {
    if (s.drop) continue;
    const id = newId(8);
    // imp：取り込みで作った図形の印。取り込み直したとき、印のない図形（アプリで足した図形）は残す
    const o = { ...s, id, imp: 1, z: (LAYER[s.t] || 0) * 1e13 + base + k++ };
    delete o.seq; delete o.nearNo;
    if (s.t === 'person') {
      let c = s.no && byNo[s.no];
      const same = (v) => v && String(v).replace(/\s/g, '') === String(s.label).replace(/\s/g, '');
      // 円の中の文字が、役の一覧の役の表記（呼び方）や役名と同じなら、その役として置く（役者が決まっていればその人になる）
      // 読み取りで余計な字が付いたとき（「コン」が「コンまー」など）は、読んだ文字の頭が役の表記と同じ役（いちばん長いもの）にする
      const norm = (v) => String(v || '').replace(/\s/g, '');
      const head = () => roleList.filter((r) => norm(r.label).length >= 2 && norm(s.label).startsWith(norm(r.label)))
        .sort((a, b) => norm(b.label).length - norm(a.label).length)[0] || null;
      const role = !c && !s.no && s.label ? roleList.find((r) => same(r.label)) || roleList.find((r) => same(r.name)) || head() : null;
      // そうでなければ：メンバー一覧の表記・役名・名前と同じ（またはその頭）なら、その人
      if (!c && !role && s.label) {
        const L = s.label.replace(/\s/g, '');
        c = nums.find((m) => (m.roles || []).some((r) => (r.label || '').replace(/\s/g, '') === L)) ||
          nums.find((m) => [m.name, ...(m.roles || []).map((r) => r.name)].some((v) => v && L.length >= 2 && String(v).replace(/\s/g, '').startsWith(L)));
        // 役に表記があればそれを出す。表記がなければ、円の中に書いてあった文字（「グン」など）を残して出す
        // 同じ人が番号でも図にいるときは、キャラ名の表示（メンバーごと）にせず、この人にだけ名前を書く（番号の人に名前が付かないように）
        if (c && placedNos.has(String(c.no))) { o.no = undefined; o.label = labelOf(c) || s.label; }
        else if (c) { o.no = undefined; if (labelOf(c)) { delete o.label; shown.add(c.id); } }
      }
      // 番号の人の円の中の名前が、その人の役の表記と同じなら、キャラ名の表示にする（二重に出さない）
      if (c && s.no && s.label && norm(s.label) === norm(labelOf(c))) { delete o.label; shown.add(c.id); }
      if (c) { o.cid = c.id; delete o.no; } else if (role) {
        o.rid = role.id; delete o.no; delete o.label;
        // その役のメンバー（役者）の表示の設定は決めない。決めないと、役で置いた人にはキャラ名が出て、番号で置いた同じ人には出ない
        for (const m of nums) (m.roles || []).forEach((r) => { if (roleLink(r, roleList) === role) byRole.add(m.id); });
      } else if (!s.no) delete o.no;
    }
    shapes[id] = o;
  }
  // 役の表記がある人：図にキャラ名が書いてあった人だけ表示
  for (const s of Object.values(shapes)) {
    // 番号で置いた人も同じ（決めないと、黒い円の人は既定でキャラ名が出てしまう）
    if (s.t !== 'person' || (!s.cid && !s.no)) continue;
    const c = s.cid ? nums.find((x) => x.id === s.cid) : byNo[s.no];
    if (!c) continue;
    // 役で置いた人（役の一覧の役）は 2.60.6 からいつもキャラ名が出るので、同じ人の番号の人には、図に書いてなければ出さない
    if (labelOf(c)) roleVis[`${c.id}_0`] = shown.has(c.id);
  }
  // 図の編集と同じ仕上げ：舞台下の四角（マイク）に入った人は並べる（袖は図形描画のまま。「袖を整列」で並べられる）
  const numOf = (p) => { const c = p.cid && nums.find((x) => x.id === p.cid); const n = parseInt(p.no || (c && c.no), 10); return Number.isFinite(n) ? n : 1e6; };
  Object.assign(shapes, packSpots(shapes, ['micL', 'micR'], numOf));
  // 図形の名前を元の場所に置くと人にかぶるときは、自動の位置（人や文字をよける）にする
  const people = Object.values(shapes).filter((p) => p.t === 'person');
  for (const s of Object.values(shapes)) {
    if (!Array.isArray(s.nameOff) || !s.name) continue;
    const [ax, ay] = shapeCenter(s);
    const cx = ax + s.nameOff[0], cy = ay + s.nameOff[1];
    const w = textW(String(s.name), NAME_FS) / 2 + 2, hh = (NAME_FS * 1.15) / 2 + 2;
    if (people.some((p) => { const r = (p.r || 20) * 0.7; return Math.abs(p.x - cx) < w + r && Math.abs(p.y - cy) < hh + r; })) delete s.nameOff;
  }
  return { shapes, roleVis };
}

export function textInRegion(t, regions) {
  const b = textBox(t);
  const m = 1;
  let best = null, ba = Infinity;
  for (const r of regions) {
    if (!isRegion(r)) continue;
    const ok = insideShape(r, t.x, t.y) && [[b[0] + m, b[1] + m], [b[2] - m, b[1] + m], [b[0] + m, b[3] - m], [b[2] - m, b[3] - m]].every(([x, y]) => insideShape(r, x, y));
    if (!ok) continue;
    const a = shapeArea(r);
    if (a < ba) { ba = a; best = r; }
  }
  return best;
}
function nameRegions(list) {
  const regions = list.filter((s) => isRegion(s) && !s.name);
  const got = new Map();
  for (const s of list) {
    // 斜めに書いた文字は、図形の名前にせず、傾いた文字のまま置く
    if (s.t !== 'text' || s.drop || s.rot || !String(s.text || '').trim()) continue;
    const r = textInRegion(s, regions);
    if (!r) continue;
    // 囲んでいる図形のなかに、ほかの小さな図形が入っていたら（エリアの中の文字など）名前にしない
    if (regions.some((o) => o !== r && shapeArea(o) < shapeArea(r) && insideShape(r, o.x, o.y))) continue;
    if (!got.has(r)) got.set(r, []);
    got.get(r).push(s);
  }
  // 縦書きで図形の下（上）に少しはみ出した字（「石こ」＋「ろ」）も、すぐ上下に並んでいればその名前に入れる
  for (const s of list) {
    if (s.t !== 'text' || s.drop || s.rot || !String(s.text || '').trim() || [...got.values()].some((ts) => ts.includes(s))) continue;
    for (const [, ts] of got) {
      if (ts.some((t) => Math.abs(t.x - s.x) < (t.size || 16) * 0.5 && Math.abs(t.y - s.y) < ((t.size || 16) + (s.size || 16)) * 0.8)) { ts.push(s); break; }
    }
  }
  for (const [r, ts] of got) {
    ts.sort((a, b) => a.y - b.y || a.x - b.x);
    r.name = ts.map((t) => String(t.text).replace(/\n/g, '')).join('');
    r.showName = true;
    // 名前は、図形の中の元の文字の場所に置く（あとで動かせる）
    const [ax, ay] = shapeCenter(r);
    const mx = ts.reduce((a, t) => a + t.x, 0) / ts.length, my = ts.reduce((a, t) => a + t.y, 0) / ts.length;
    r.nameOff = [Math.round(mx - ax), Math.round(my - ay)];
    for (const t of ts) t.drop = true;
  }
}
