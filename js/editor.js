// 図の編集画面（パソコン・スマホ・タブレット対応、同時編集は図形ごとに反映）
import { h, render } from './vdom.js';
import { Select } from './select.js';
import { db, DEL, newId } from './db.js';
import { S, rerender, toast, pickFile, go } from './state.js';
import { P, createImage, thumbOf } from './model.js';
import { loadPhoto, loadPhotoSrc, warpToStage, TracePicker, TraceChooser, initialCorners, detectCorners, prepareInk, inkDataUrl, photoForSave } from './trace.js';
import { textInRegion } from './drawimport.js';
import { shapesFromClipboard, MARK } from './clippaste.js';
import { W, H, stageFrame, StageSVG, shapeNode, sortShapes, moveShape, shapeCenter, shapeBBox, simplify, LAYER, layoutLabels, isRegion, isFillable, canName, insideShape, linePoints } from './stage.js';
import { PRESET_NAMES } from './preset.js';
import { fillWeight, pointsFor } from './fill.js';
import { castWithActor, duplicatePersons, workIndex, roleListOf, roleLink, personCast, personNo, personRole, roleShort, rolesOf, roleText, roleVisible, roleKey } from './cast.js';
import { isDialogOpen } from './dialog.js';
import { UndoButtons, undoAll, redoAll } from './undo.js';
import { icon } from './icons.js';
import { MenuBar, openContextMenu, closeMenus, menuOpen, openMenu, MOD } from './menubar.js';
import { ask } from './dialog.js';
import { previousShapes, minCostAssign, diagramSequence } from './assign.js';
import { neighborDrafts, loadNeighbor, edgeDiagram } from './neighbors.js';
import { setPresence, others, sharePointer } from './presence.js';
import { colorOf } from './people.js';
import { EditorMovesSection, EditorMovesLayer } from './moves.js';
import { clashesOf, ClashSection, ClashLayer } from './clash.js';
import { betaOn } from './beta.js';
import { spotOf, packSpots } from './pack.js';

let E = null;
let unsub = null;
let clipboard = [];
let zSeq = 0;
const ZOOMS = [1, 1.5, 2, 3];

export function openEditor(w, id) {
  if (unsub) unsub();
  E = {
    w, id, shapes: {}, loaded: false, tool: 'select', sel: new Set(), temp: {}, drag: null,
    zoom: 1, undo: [], redo: [], personCid: null, personRid: null, personFill: 'white', personRing: false, multi: false, lastTap: null,
    filter: 'all', roleVis: {}, focusText: null, fillCount: '', fillMode: null, hmode: null, inline: null, poly: null,
    propagate: false, linkPeople: false, // 図を開くたびに、どちらもオフから始める
    ghost: ghostPref(), swap: swapPref(),
  };
  S.ui.editDiagram = id;
  fingers.clear();
  setPresence(w, { g: id, sel: [] });
  unsub = db.watchDoc(P.doc(w, 'diagrams', id), (g) => {
    if (!E) return;
    if (!g) { toast('この図は削除されました'); closeEditor(); return; }
    E.shapes = g.shapes || {};
    E.roleVis = g.roleVis || {};
    E.draftId = g.draftId;
    E.trace = g.trace || null;
    loadTrace();
    E.loaded = true;
    for (const sid of [...E.sel]) if (!E.shapes[sid]) E.sel.delete(sid);
    draw();
  });
  document.body.classList.add('modal-open');
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // 後ろのページの欄に打ち込まないように
  window.addEventListener('keydown', onKey);
  // ブラウザの「戻る」（スマホの戻るジェスチャー）で、ページではなく図の編集だけを閉じるよう、履歴を1つ足す
  if (!(window.history.state && window.history.state.zukaiEditor)) window.history.pushState({ zukaiEditor: id }, '');
  // 前後のトラックの図を読む（左の一覧と、前の図の重ね表示・最小ストレッチに使う）
  const nb = neighborDrafts(S.route.params.d);
  for (const k of ['prev', 'next']) if (nb[k]) loadNeighbor(w, nb[k].draft, draw);
  rerender();
}

// 前の図を薄く重ねるか（この端末で覚えておく。はじめは重ねる）
// 同じ人と入れ替える（番号・役の付け替え、置いてある人を選んで置く）。ふだんはオフで、同じ人を2人置ける
function swapPref() { try { return localStorage.getItem('zukai.swap') === '1'; } catch (e) { return false; } }
function setSwap(v) { E.swap = v; try { localStorage.setItem('zukai.swap', v ? '1' : '0'); } catch (e) { /* noop */ } draw(); }
function ghostPref() { try { return localStorage.getItem('zukai.ghost') !== '0'; } catch (e) { return true; } }
function setGhost(v) { E.ghost = v; try { localStorage.setItem('zukai.ghost', v ? '1' : '0'); } catch (e) { /* noop */ } draw(); }

// 別のトラック（稿）の図を開く：そのトラックのページに移ってから、図の編集を開く
let pending = null;
function openOther(draftId, gid) {
  const w = E.w;
  closeEditor(true);
  pending = { w, d: draftId, g: gid };
  location.replace(`#/w/${w}/d/${draftId}`); // 図の編集のために足した履歴を、移った先のページに置き換える
}
// ほかのページ（閲覧モードなど）から、稿のページに移ってその図を開く
export function openEditorAfter(w, d, g) {
  pending = { w, d, g };
  if (S.route.name === 'draft' && S.route.params.d === d) openPendingEditor();
  else go(`#/w/${w}/d/${d}`);
}
// 閲覧モードで、いま編集している図から見る
function openShow() {
  const w = E.w, d = S.route.params.d, g = E.id;
  closeEditor(true);
  location.replace(`#/w/${w}/show/d/${d}?g=${g}`); // 図の編集のために足した履歴を、閲覧モードに置き換える（戻るで稿のページへ）
}
// ページのデータが届いたら、待っていた図を開く
export function openPendingEditor() {
  if (!pending || E) return;
  const { w, d, g } = pending;
  if (S.route.name !== 'draft') return;
  if (S.route.params.d !== d) { pending = null; return; }
  if (!S.d.blocks || !S.d.drafts || !(S.d.diagrams || []).some((x) => x.id === g)) return;
  pending = null;
  openEditor(w, g);
  requestAnimationFrame(() => { const el = document.querySelector('.strip-item.on'); if (el) el.scrollIntoView({ block: 'nearest' }); });
}

export const isEditorOpen = () => !!E;

// noBack：「戻る」やページの移動で閉じるとき（足した履歴はもう戻っている）
export function closeEditor(noBack) {
  if (!noBack && window.history.state && window.history.state.zukaiEditor) window.history.back();
  closeMenus();
  if (E) setPresence(E.w, { g: null, sel: null });
  // ホームのカードの絵は、舞台の上の人・図形がいちばん多い図（履歴には残さない）
  // 直した図が今のカードより多ければ入れ替える。カードの図そのものを直して減ったときは、次にホームを開いたときに選び直す
  if (E && E.changed) {
    const cur = (S.d.work && S.d.work.thumb) || null;
    const t = thumbOf({ id: E.id, shapes: E.shapes, roleVis: E.roleVis });
    const patch = !cur || cur.n == null || t.n > cur.n ? t : cur.g === E.id ? (t.n === cur.n ? t : { ...t, stale: true }) : null;
    if (patch) db.updateQuiet(P.work(E.w), { thumb: patch }).catch(() => {});
  }
  if (unsub) unsub();
  unsub = null;
  E = null;
  S.ui.editDiagram = null;
  document.body.classList.remove('modal-open');
  window.removeEventListener('keydown', onKey);
  rerender();
}

window.addEventListener('popstate', () => {
  if (E && !(window.history.state && window.history.state.zukaiEditor)) closeEditor(true);
});

let raf = 0;
function draw() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    if (E) render(document.getElementById('modal'), EditorView());
  });
}

const path = () => P.doc(E.w, 'diagrams', E.id);
const clone = (o) => (o == null ? null : JSON.parse(JSON.stringify(o)));
const cur = (id) => (id in E.temp ? E.temp[id] : E.shapes[id]);
function merged() {
  const o = { ...E.shapes };
  for (const k in E.temp) { if (E.temp[k] == null) delete o[k]; else o[k] = E.temp[k]; }
  return o;
}
function zFor(t) { return (LAYER[t] || 0) * 1e13 + Date.now() + (zSeq++ % 1000) / 1000; }

// ---------- 後の図にも反映 ----------
// 変えた「項目」ごとに、あとの図でもその項目が変える前と同じなら、同じように変える。
//   位置・大きさ・色や塗り・黒い円・名前・番号など、項目は別々に判定する
//   あとの図でその項目がすでに違っていたら、その項目はそこで止める（それより後の図にも反映しない）
// 人：
//   あとの図で、この図から大きく動いている（PERSON_FAR より離れている）人には、番号の入れ替え以外は反映しない
//   動かしたときは、あとの図で近くにいれば、同じだけ動かす
//   番号の入れ替えは、あとの図でもその人が同じ番号のままなら、どこにいても反映する（同じ番号の人が2人になるときは反映しない）
// 消す：あとの図でも変える前とまったく同じなら消す
// 新しく置いたもの：あとの図が、この図の背景をすべて含んでいる（この図から続いている）あいだは追加する。
//   人は、黒い円のない人だけ追加する（その番号の人がすでにいる図には追加しない）
const PERSON_FAR = 200;
function setPropPref(v) { E.propagate = v; draw(); }
function distToPoly(pts, x, y) {
  let best = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L));
    best = Math.min(best, Math.hypot(ax + dx * t - x, ay + dy * t - y));
  }
  return best;
}
const isPerson = (s) => !!s && s.t === 'person';
const stable = (o) => (o == null ? 'null' : typeof o !== 'object' ? JSON.stringify(o) : Array.isArray(o) ? '[' + o.map(stable).join(',') + ']' : '{' + Object.keys(o).sort().map((k) => k + ':' + stable(o[k])).join(',') + '}');
const same = (a, b) => stable(a) === stable(b);
const POS = ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'pts'];
const IDENT = ['cid', 'no'];
const PROP_GROUPS = [POS, ['rx', 'ry', 'w', 'h'], IDENT];
const IGNORE = new Set(['id', 't']); // 前面へ・背面へ（z）も反映する
function changedGroups(b, a) {
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !IGNORE.has(k) && !same(b[k], a[k]));
  const groups = [];
  const used = new Set();
  for (const g of PROP_GROUPS) if (keys.some((k) => g.includes(k))) { groups.push(g); g.forEach((k) => used.add(k)); }
  for (const k of keys) if (!used.has(k)) groups.push([k]);
  return groups;
}
// 人が誰か（メンバーの id。役で置いた人は、役が決まっていればそのメンバー、未定なら役）
function cidOf(s) {
  if (!isPerson(s)) return null;
  if (s.cid) return s.cid;
  if (!s.rid) return null;
  const c = personCast(s, idx());
  return c ? c.id : 'r:' + s.rid;
}

// あとの図の中から、同じ図形を探す（id が同じもの。なければ、種類・中身・場所がほぼ同じもの）
const MATCH_TOL = 40;
const bodyOf = (s) => { const o = { ...s }; delete o.id; delete o.z; return o; };
function centerOf(s) {
  if (Array.isArray(s.pts) && s.pts.length) {
    let x = 0, y = 0, n = 0;
    for (const p of s.pts) { const q = Array.isArray(p) ? p : [p.x, p.y]; x += q[0] || 0; y += q[1] || 0; n++; }
    return [x / n, y / n];
  }
  if (s.x1 !== undefined) return [((s.x1 || 0) + (s.x2 || 0)) / 2, ((s.y1 || 0) + (s.y2 || 0)) / 2];
  return [(s.x || 0) + (s.w || 0) / 2, (s.y || 0) + (s.h || 0) / 2];
}
function shiftShape(s, dx, dy) {
  const o = {};
  const r = (v) => Math.round(v * 10) / 10;
  if (s.x !== undefined) { o.x = r(s.x + dx); o.y = r((s.y || 0) + dy); }
  if (s.x1 !== undefined) { o.x1 = r(s.x1 + dx); o.y1 = r(s.y1 + dy); o.x2 = r(s.x2 + dx); o.y2 = r(s.y2 + dy); }
  if (Array.isArray(s.pts)) o.pts = s.pts.map((p) => (Array.isArray(p) ? [r(p[0] + dx), r(p[1] + dy), ...p.slice(2)] : { ...p, x: r(p.x + dx), y: r(p.y + dy) }));
  return o;
}
// b→a が形を変えない平行移動なら、そのずれを返す
function moveDelta(b, a) {
  const cb = centerOf(b), ca = centerOf(a);
  const dx = ca[0] - cb[0], dy = ca[1] - cb[1];
  const t = shiftShape(b, dx, dy);
  const near = (u, v) => (Array.isArray(u) ? Array.isArray(v) && u.length === v.length && u.every((x, i) => near(x, v[i]))
    : u && typeof u === 'object' ? v && Object.keys(u).every((k) => near(u[k], v[k]))
    : typeof u === 'number' ? typeof v === 'number' && Math.abs(u - v) < 1.5 : u === v);
  return Object.keys(t).every((k) => near(t[k], a[k])) ? [dx, dy] : null;
}
function matchLater(sh, id, b, used) {
  if (sh[id] && !used.has(id) && (!b || sh[id].t === b.t)) return id;
  if (!b) return null;
  if (isPerson(b)) {
    const key = cidOf(b);
    if (!key) return null;
    const hit = Object.keys(sh).filter((k) => !used.has(k) && cidOf(sh[k]) === key);
    return hit.length === 1 ? hit[0] : null;
  }
  const bb = stable(bodyOf(b)), cb = centerOf(b);
  let best = null, bd = Infinity;
  for (const k of Object.keys(sh)) {
    const x = sh[k];
    if (!x || x.t !== b.t || used.has(k)) continue;
    if (stable(bodyOf(x)) === bb) return k;
    const sameWord = (b.t === 'text' && (x.text || '') === (b.text || '')) || (b.name && x.name === b.name);
    const c = centerOf(x);
    const d = Math.hypot(c[0] - cb[0], c[1] - cb[1]) * (sameWord ? 0.3 : 1) + (sameWord ? 0 : MATCH_TOL);
    if (d < bd) { bd = d; best = k; }
  }
  return bd <= MATCH_TOL ? best : null;
}

function propagation(changes, beforeShapes) {
  if (!E.propagate) return [];
  const seq = diagramSequence();
  const i = seq.indexOf(E.id);
  if (i < 0) return [];
  const later = seq.slice(i + 1).map((id) => (S.d.diagrams || []).find((g) => g.id === id)).filter(Boolean);
  const sceneIds = Object.keys(beforeShapes).filter((id) => beforeShapes[id] && !isPerson(beforeShapes[id]));
  // 図形ごとの、まだ反映を続けている項目
  const act = {};
  for (const id of Object.keys(changes)) {
    const b = beforeShapes[id] || null, a = changes[id];
    if (b && a) act[id] = { kind: 'mod', groups: changedGroups(b, a) };
    else if (b && !a) act[id] = { kind: 'del' };
    else if (!b && a) act[id] = { kind: 'add' };
  }
  const refOf = {};
  const out = [];
  out.skipped = new Set(); // 大きく離れていて反映しなかった人の番号
  for (const g of later) {
    const ids = Object.keys(act);
    if (!ids.length) break;
    const sh = g.shapes || {};
    const used = new Set();
    const lidOf = {};
    for (const id of ids) { const m = matchLater(sh, id, refOf[id] || beforeShapes[id] || null, used); if (m) { used.add(m); lidOf[id] = m; } }
    // 背景の図形がおおむね同じなら、同じ場面の続きの図とみなす（追加を反映する）
    const scUsed = new Set(used);
    const matchedScene = sceneIds.filter((id) => { const m = matchLater(sh, id, beforeShapes[id], scUsed); if (m) scUsed.add(m); return m; }).length;
    const linked = !sceneIds.length || matchedScene >= Math.ceil(sceneIds.length * 0.6);
    const ch = {};
    const idOfL = {};
    for (const id of ids) {
      const st = act[id], b = beforeShapes[id], a = changes[id];
      const lid = lidOf[id] || id;
      const l = lidOf[id] ? sh[lid] : null;
      idOfL[lid] = id;
      if (st.kind === 'del') {
        // 消す：あとの図にもあれば消す（人は、大きく離れていなければ）
        const farP = l && isPerson(b) && Math.hypot((l.x || 0) - (b.x || 0), (l.y || 0) - (b.y || 0)) > PERSON_FAR;
        if (l && !farP) ch[lid] = null; else delete act[id];
      } else if (st.kind === 'add') {
        const c = cidOf(a);
        if (linked && !sh[id] && !(c && Object.values(sh).some((x) => cidOf(x) === c))) ch[id] = a; else delete act[id];
      } else {
        if (!l) { delete act[id]; continue; }
        const person = isPerson(b);
        const far = person && Math.hypot((l.x || 0) - (b.x || 0), (l.y || 0) - (b.y || 0)) > PERSON_FAR;
        const n = { ...l };
        st.groups = st.groups.filter((grp) => {
          if (grp === IDENT) {
            if (!grp.every((k) => same(l[k], b[k]))) return false;
          } else if (person && far) {
            out.skipped.add(personNo(b, idx()) || '番号なし');
            return false; // 大きく動いている人には反映しない
          } else if (!person && grp === POS && !grp.every((k) => same(l[k], b[k]))) {
            // 場所が少しずれている図形：ただの平行移動なら、同じだけ動かす
            const d = moveDelta(b, a);
            if (!d) return false;
            Object.assign(n, shiftShape(l, d[0], d[1]));
            return true;
          } else if (person && grp === POS) {
            // 近くにいれば、同じだけ動かす
            n.x = Math.round((l.x || 0) + (a.x - b.x));
            n.y = Math.round((l.y || 0) + (a.y - b.y));
            return true;
          } else if (!grp.every((k) => same(l[k], b[k]))) return false;
          for (const k of grp) { if (a[k] === undefined) delete n[k]; else n[k] = a[k]; }
          return true;
        });
        if (!st.groups.length) delete act[id];
        else refOf[id] = l; // 次の図では、この図での（変える前の）形を手がかりに探す
        if (!same(n, l)) ch[lid] = n;
      }
    }
    // 同じ番号の人が2人になる変更は、この図から先には反映しない
    const res = { ...sh };
    for (const id in ch) { if (ch[id] == null) delete res[id]; else res[id] = ch[id]; }
    const count = {};
    for (const x of Object.values(res)) { const c = cidOf(x); if (c) count[c] = (count[c] || 0) + 1; }
    for (const id of Object.keys(ch)) {
      const c = cidOf(ch[id]);
      if (!c || count[c] < 2 || same(c, cidOf(sh[id]))) continue;
      const st = act[idOfL[id] || id];
      if (!sh[id]) { delete ch[id]; delete act[idOfL[id] || id]; continue; }
      const n = { ...ch[id] };
      for (const k of IDENT) { if (sh[id][k] === undefined) delete n[k]; else n[k] = sh[id][k]; }
      if (st) { st.groups = st.groups.filter((grp) => grp !== IDENT); if (!st.groups.length) delete act[idOfL[id] || id]; }
      if (same(n, sh[id])) delete ch[id]; else ch[id] = n;
    }
    const keys = Object.keys(ch);
    if (keys.length) out.push({ gid: g.id, after: ch, before: Object.fromEntries(keys.map((id) => [id, sh[id] ? clone(sh[id]) : null])) });
  }
  return out;
}
let propToastAt = 0;
function applyProp(list, which) {
  for (const p of list || []) {
    const patch = {};
    for (const id in p[which]) patch['shapes.' + id] = p[which][id] == null ? DEL : p[which][id];
    db.update(P.doc(E.w, 'diagrams', p.gid), patch).catch((e) => toast('あとの図に反映できませんでした: ' + (e.message || e), 'error'));
  }
}

async function commit(changes, record = true) {
  if (record) changes = packWings(changes);
  const ids = Object.keys(changes);
  if (!ids.length) return;
  const before = {};
  for (const id of ids) before[id] = clone(E.shapes[id]) || null;
  const prop = record ? propagation(changes, clone(E.shapes)) : [];
  if (record) {
    E.undo.push({ before, after: clone(changes), prop });
    if (E.undo.length > 150) E.undo.shift();
    E.redo = [];
  }
  const patch = {};
  for (const id of ids) {
    if (changes[id] == null) { delete E.shapes[id]; patch['shapes.' + id] = DEL; E.sel.delete(id); }
    else { E.shapes[id] = changes[id]; patch['shapes.' + id] = changes[id]; }
  }
  E.temp = {};
  draw();
  if (prop.length) {
    applyProp(prop, 'after');
    if (Date.now() - propToastAt > 4000 && !(prop.skipped && prop.skipped.size)) { propToastAt = Date.now(); toast(`あとの${prop.length}枚の図にも反映しました`); }
  }
  if (prop.skipped && prop.skipped.size) {
    toast(`${[...prop.skipped].join('・')}は、あとの図で離れた場所にいるため、あとの図は変えていません`, 'info', 5000);
  }
  E.changed = true;
  try { await db.update(path(), patch); } catch (e) { toast('図を保存できませんでした: ' + (e.message || e), 'error', 6000); }
}

function undo() {
  const op = E.undo.pop();
  if (!op) return;
  E.redo.push(op);
  commit(clone(op.before), false);
  applyProp(op.prop, 'before');
}
function redo() {
  const op = E.redo.pop();
  if (!op) return;
  E.undo.push(op);
  commit(clone(op.after), false);
  applyProp(op.prop, 'after');
}

// ---------- 座標 ----------
function svgEl() { return document.getElementById('ed-svg'); }
function svgPt(e) {
  const svg = svgEl();
  const pt = svg.createSVGPoint();
  pt.x = e.clientX; pt.y = e.clientY;
  const p = pt.matrixTransform(svg.getScreenCTM().inverse());
  return [p.x, p.y];
}
function unitPx() {
  const svg = svgEl();
  return svg ? svg.getBoundingClientRect().width / W : 1;
}
const rot = (x, y, deg) => {
  const a = (deg * Math.PI) / 180;
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
};

// ---------- メンバー ----------
function idx() { return workIndex(S.d.work); }
// 舞台に立つメンバー（CD係など記号の人は図解に出さない）
const onStage = (ix) => ix.list.filter((c) => c.id && !c.tag);
// ひとつ前の図での各メンバーの位置
function prevPositions(ix = idx()) {
  const prev = previousShapes(E.id);
  if (!prev) return null;
  const pos = {};
  for (const s of Object.values(prev)) if (s && s.t === 'person') { const c = personCast(s, ix); if (c && c.id) pos[c.id] = [s.x, s.y]; }
  return pos;
}
const FAR = 1500; // 前の図にいない人の移動コスト
function placedCids(shapes, ix = idx()) {
  const set = new Set();
  for (const s of Object.values(shapes)) if (s && s.t === 'person') { const c = personCast(s, ix); if (c && c.id) set.add(c.id); }
  return set;
}
function nextCid(shapes, after) {
  const ix = idx();
  const placed = placedCids(shapes, ix);
  const list = onStage(ix);
  let start = 0;
  if (after) { const i = list.findIndex((c) => c.id === after); if (i >= 0) start = i + 1; }
  for (let k = 0; k < list.length; k++) {
    const c = list[(start + k) % list.length];
    if (!placed.has(c.id) && c.id !== after) return c.id;
  }
  return '';
}
// 人にメンバーを割り当てる（古い番号データは消す）
function withCid(s, cid) {
  const n = { ...s };
  delete n.no; delete n.rid;
  if (cid) n.cid = cid; else { delete n.cid; n.no = ''; }
  return n;
}
// 人を役で置く（メンバーは、その役を付けた人が自動でなる）。rid が空なら役をやめて番号なしに
function withRid(s, rid) {
  if (!rid) return withCid(s, '');
  const n = { ...s, rid };
  delete n.no; delete n.cid; delete n.label; // 役で置いた人には書き添えを付けない
  return n;
}
// その役の人（役で置いた人か、その役のメンバーで置いた人）
function findPersonOfRole(shapes, ix, rid, exceptId) {
  const a = ix.byRid[rid];
  return Object.values(shapes).find((s) => s && s.t === 'person' && s.id !== exceptId
    && ((s.rid === rid && !s.cid) || (a && (personCast(s, ix) || {}).id === a.c.id)));
}
function nextRid(shapes, after) {
  const ix = idx();
  const list = ix.roles;
  let start = 0;
  if (after) { const i = list.findIndex((r) => r.id === after); if (i >= 0) start = i + 1; }
  for (let k = 0; k < list.length; k++) {
    const r = list[(start + k) % list.length];
    if (r.id !== after && !findPersonOfRole(shapes, ix, r.id)) return r.id;
  }
  return null;
}
function placeRole(shapes, ix, rid, x, y) {
  const role = ix.roleById[rid];
  if (!role) { E.personRid = null; draw(); return; }
  const existing = E.swap ? findPersonOfRole(shapes, ix, rid) : null;
  if (existing) {
    commit({ [existing.id]: { ...existing, x, y } });
    toast(`「${role.name || role.label}」を移動しました`);
    E.personRid = null;
    return;
  }
  const id = newId(8);
  const s = { id, t: 'person', rid, x, y, fill: E.personFill, r: 20, z: zFor('person'), ...(E.personRing ? { ring: true } : {}) };
  commit({ [id]: s });
  E.personRid = nextRid({ ...shapes, [id]: s }, rid);
  if (!E.personRid) { E.personCid = null; toast(E.tool === 'role' ? '役の一覧の役をすべて配置しました。' : '役の一覧の役をすべて配置しました。次はメンバーを置きます。'); }
}
// 役の役者を替える（メンバー一覧を書き換えるので、すべての図に反映。図の「元に戻す」には入らない）
function setActor(role, cid) {
  const cast = castWithActor((S.d.work && S.d.work.cast) || [], role, cid);
  S.d.work = { ...S.d.work, cast };
  db.update(P.work(E.w), { cast, updatedAt: Date.now() });
  const c = cid && cast.find((x) => x.id === cid);
  toast(c ? `「${role.name || role.label}」の役者を「${c.name || '名前なし'}」にしました` : `「${role.name || role.label}」を役者未定にしました`);
  draw();
}

// 選んだ人の役を変える。同じ役の人がほかにいれば、その人と入れ替える
function setPersonRole(one, rid) {
  const base = E.shapes[one.id];
  if (!base) return;
  const ix = idx();
  if ((base.rid || '') === rid && !base.cid) return;
  const ch = { [one.id]: withRid(base, rid) };
  const other = rid && E.swap ? findPersonOfRole(E.shapes, ix, rid, one.id) : null;
  if (other) {
    ch[other.id] = base.rid && !base.cid ? withRid(other, base.rid) : withCid(other, (personCast(base, ix) || {}).id || '');
    toast('同じ役の人と入れ替えました', 'info', 4000);
  }
  commit(ch);
}
// 「役」の欄で役を選ぶ。オーディション役で役者が決まっていれば、その人（メンバー）で置く
function choosePersonRole(one, rid) {
  const ix = idx();
  const r = rid && ix.roleById[rid];
  const a = r && r.aud ? ix.byRid[rid] : null;
  if (a) setPersonNo(one, a.c.no);
  else setPersonRole(one, rid);
}
function findPersonOf(shapes, cid, ix, exceptId) {
  return Object.values(shapes).find((s) => s && s.t === 'person' && s.id !== exceptId && (personCast(s, ix) || {}).id === cid);
}

function placePerson(p) {
  const shapes = merged();
  const ix = idx();
  const cid = E.personCid != null ? E.personCid : nextCid(shapes);
  const x = Math.round(p[0]), y = Math.round(p[1]);
  if (E.tool === 'role') {
    const rid = E.personRid || nextRid(shapes);
    if (rid) placeRole(shapes, ix, rid, x, y);
    else toast(ix.roles.length ? '役をすべて配置しました。役を選ぶと、タップした場所へ動かせます' : '役の一覧が空です。メンバー一覧のページで役を入れてください', 'info', 5000);
    return;
  }
  if (E.personRid) { placeRole(shapes, ix, E.personRid, x, y); return; }
  if (cid) {
    const existing = E.swap ? findPersonOf(shapes, cid, ix) : null;
    if (existing) {
      commit({ [existing.id]: { ...existing, x, y } });
      toast(`${ix.byId[cid].no}（${ix.byId[cid].name}）を移動しました`);
      E.personCid = null;
      return;
    }
  }
  const id = newId(8);
  const s = withCid({ id, t: 'person', x, y, fill: E.personFill, r: 20, z: zFor('person'), ...(E.personRing ? { ring: true } : {}) }, cid);
  commit({ [id]: s });
  const after = { ...shapes, [id]: s };
  E.personCid = cid ? nextCid(after, cid) || '' : '';
  if (E.personCid === '' && cid) toast('メンバー全員を配置しました。次は番号なしの人になります。');
}

function lineUpRest() {
  const shapes = merged();
  const ix = idx();
  const placed = placedCids(shapes, ix);
  const rest = onStage(ix).filter((c) => !placed.has(c.id));
  if (!rest.length) { toast('未配置の人はいません'); return; }
  const changes = {};
  const perRow = 16;
  rest.forEach((c, i) => {
    const id = newId(8);
    changes[id] = { id, t: 'person', cid: c.id, fill: E.personFill, r: 20, z: zFor('person'), ...(E.personRing ? { ring: true } : {}), x: 130 + (i % perRow) * 49, y: 60 + Math.floor(i / perRow) * 50 };
  });
  commit(changes);
  E.sel = new Set(Object.keys(changes));
  E.tool = 'select';
  toast(`${rest.length}人を並べました。まとめてドラッグで動かせます。`);
}

// 番号を変える。ほかの人と番号がかぶったら、その人と入れ替える
// 番号か名前（あだ名）からメンバーを探す。「8 ハル」のような候補の形も読む。名前は一致→前方一致→部分一致（1人に決まるとき）
function whoOf(val, ix) {
  const v = String(val || '').trim();
  const lead = v.match(/^(\S+)\s/);
  if (ix.byNo[v]) return ix.byNo[v];
  if (lead && ix.byNo[lead[1]]) return ix.byNo[lead[1]];
  const n = (x) => String(x || '').replace(/\s/g, '').toLowerCase();
  const q = n(v);
  if (!q) return null;
  const list = onStage(ix);
  for (const test of [(c) => n(c.name) === q, (c) => n(c.name).startsWith(q), (c) => n(c.name).includes(q)]) {
    const hit = list.filter(test);
    if (hit.length === 1) return hit[0];
    if (hit.length > 1) return null;
  }
  return null;
}
function setPersonNo(one, raw) {
  const val = String(raw || '').trim();
  const ix = idx();
  const base = E.shapes[one.id];
  if (!base) return;
  const oldC = personCast(base, ix);
  if (val === '') { commit({ [one.id]: withCid(base, '') }); return; }
  const c = whoOf(val, ix);
  if (!c || !c.id) { toast(`「${val}」に当たるメンバーがいません（番号か名前で入れてください）`, 'error'); draw(); return; }
  if (oldC && oldC.id === c.id) return;
  const ch = { [one.id]: withCid(base, c.id) };
  const other = E.swap ? findPersonOf(E.shapes, c.id, ix, one.id) : null;
  if (other) {
    ch[other.id] = withCid(other, oldC ? oldC.id : '');
    toast(`このとき「${c.no} ${c.name}」と「${oldC ? oldC.no + ' ' + oldC.name : '番号なしの人'}」を入れ替えました。`, 'info', 5000);
  }
  commit(ch);
}

// 選んだ図形（囲み・線）を、まだ置いていない人で埋める
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function fillRegions(regions) {
  const shapes = merged();
  const ix = idx();
  const placed = placedCids(shapes, ix);
  const restAll = onStage(ix).filter((c) => !placed.has(c.id));
  if (!restAll.length) { toast('まだ置いていない人がいません'); return; }
  const prev = prevPositions(ix);
  const mode = E.fillMode || (prev ? 'stretch' : 'random');
  const want = Math.min(parseInt(E.fillCount, 10) || restAll.length, restAll.length);
  const r = 20;
  // 名前の表示はよけずに、人だけをよけて並べる（名前はあとから空いている所に表示される）
  const occ = Object.values(shapes).filter((s) => s.t === 'person').map((s) => [s.x, s.y]);
  const weights = regions.map((g) => fillWeight(g, r));
  const total = weights.reduce((x, y) => x + y, 0) || 1;
  const raw = weights.map((x) => (x / total) * want);
  const alloc = raw.map(Math.floor);
  let left = want - alloc.reduce((x, y) => x + y, 0);
  raw.map((v, i) => [v - Math.floor(v), i]).sort((x, y) => y[0] - x[0]).forEach(([, i]) => { if (left > 0) { alloc[i]++; left--; } });
  const pts = [];
  regions.forEach((g, i) => {
    for (const q of pointsFor(g, alloc[i], r, occ)) { pts.push(q); occ.push(q); }
  });
  if (!pts.length) { toast('人を入れられる図形がありませんでした', 'error'); return; }
  let who;
  if (mode === 'stretch' && prev) {
    // 前の図からの移動がいちばん少なくなるように、場所とメンバーを組み合わせる
    const cost = pts.map(([x, y]) => restAll.map((c) => (prev[c.id] ? Math.hypot(prev[c.id][0] - x, prev[c.id][1] - y) : FAR)));
    who = minCostAssign(cost).map((j) => (j >= 0 ? restAll[j] : null));
  } else {
    const sh = shuffle(restAll.slice());
    who = pts.map((_, i) => sh[i] || null);
  }
  const ch = {};
  let used = 0;
  pts.forEach(([x, y], i) => {
    const c = who[i];
    if (!c) return;
    const id = newId(8);
    ch[id] = { id, t: 'person', cid: c.id, x, y, fill: 'white', r, z: zFor('person') };
    used++;
  });
  commit(ch);
  const how = mode === 'stretch' && prev ? '前の図からの移動が少なくなるように' : 'ランダムに';
  toast(`${used}人を${how}入れました`, 'info', 4000);
}

// ---------- はける：選んだ人を、近いほうの袖（上手・下手）へ動かす ----------
// 袖は舞台の左右の枠（x 10〜90 と 910〜990）。重ならないよう、もとの上下の並び順のまま縦に並べる。
// 入りきらないときは2列の互い違いにし、それでも足りなければ間を詰める
const WINGS = { left: [10, 90], right: [910, 990] };
// 袖ははけている所なので、細かい位置は関係ない。袖の人は「はける」「袖を整列」を押したときだけ、番号順に上から詰めて並べる
// （人が袖に入った・出ただけでは並べ直さない。舞台の列から続けて袖に並べることもあるため）
// 舞台下の四角（ナレーションのマイク）は、人が入った・出たらいつも、その四角の人を並べ直す（js/pack.js）
const spotNum = () => { const ix = idx(); return (p) => { const n = parseInt(personNo(p, ix), 10); return Number.isFinite(n) ? n : 1e6; }; };
function packWings(changes) {
  const sides = new Set();
  const mic = (s) => { const k = spotOf(s); return k === 'micL' || k === 'micR' ? k : null; };
  for (const [id, nw] of Object.entries(changes)) {
    const old = E.shapes[id];
    if (nw && isPerson(nw) && (!old || old.x !== nw.x || old.y !== nw.y)) { if (mic(nw)) sides.add(mic(nw)); if (old && mic(old)) sides.add(mic(old)); }
    if (!nw && old && mic(old)) sides.add(mic(old));
  }
  if (!sides.size) return changes;
  return { ...changes, ...packSpots({ ...E.shapes, ...changes }, [...sides], spotNum()) };
}
// 袖を整列：左右の袖にいる人を、番号順に2人ずつ上から並べる
function alignWings(extra = {}) {
  const all = { ...merged(), ...extra };
  const ch = { ...extra, ...packSpots(all, ['left', 'right'], spotNum()) };
  if (!Object.keys(ch).length) { toast('袖の人はもう並んでいます', 'info', 3000); return; }
  commit(ch);
}

function exitPersons() {
  const ps = selectedShapes().filter(isPerson);
  if (!ps.length) return;
  const all = merged();
  const ch = {};
  for (const side of ['left', 'right']) {
    const [x0, x1] = WINGS[side];
    const mine = ps.filter((s) => (side === 'left' ? s.x < W / 2 : s.x >= W / 2)).sort((a, b) => a.y - b.y || a.x - b.x);
    if (!mine.length) continue;
    const sel = new Set(mine.map((s) => s.id));
    // すでに袖にいる（選んでいない）人の場所はあけておく
    const stay = Object.values(all).filter((s) => isPerson(s) && !sel.has(s.id) && !ps.includes(s) && s.x >= x0 && s.x <= x1);
    const r = Math.max(...mine.map((s) => s.r || 20));
    const top = 10 + r + 3, bottom = 460 - r - 3;
    const cx = (x0 + x1) / 2;
    const free = (n, step, cols) => {
      const slots = [];
      for (let i = 0; i < n; i++) {
        const y = top + i * step;
        const x = cols === 1 ? cx : cx + (i % 2 ? 1 : -1) * Math.min(16, (x1 - x0) / 2 - r);
        if (!stay.some((o) => Math.hypot(o.x - x, o.y - y) < r + (o.r || 20) - 2)) slots.push([x, y]);
      }
      return slots;
    };
    let slots = free(Math.floor((bottom - top) / (2 * r + 3)) + 1, 2 * r + 3, 1);
    if (slots.length < mine.length) slots = free(Math.floor((bottom - top) / (r + 2)) + 1, r + 2, 2);
    if (slots.length < mine.length) {
      const step = (bottom - top) / Math.max(1, mine.length - 1);
      slots = mine.map((_, i) => [cx + (i % 2 ? 1 : -1) * Math.min(16, (x1 - x0) / 2 - r), top + i * step]);
    }
    // 上下の順番を保ったまま、もとの高さに近い場所へ
    let k = 0;
    mine.forEach((s, i) => {
      const left = mine.length - i;
      let best = k;
      for (let j = k; j <= slots.length - left; j++) {
        if (Math.abs(slots[j][1] - s.y) < Math.abs(slots[best][1] - s.y)) best = j;
      }
      ch[s.id] = { ...cur(s.id), x: Math.round(slots[best][0]), y: Math.round(slots[best][1]) };
      k = best + 1;
    });
  }
  alignWings(ch); // はけた人を含めて、袖の人を番号順に並べる
}

// ---------- 選んだ人の自動入れ替え ----------
function selectedPersons(ix = idx()) {
  return selectedShapes().filter((s) => s.t === 'person' && !s.rid && personCast(s, ix) && !personCast(s, ix).tag); // 役で置いた人は、役で決まるので入れ替えない
}
function reassignStretch() {
  const ix = idx();
  const ps = selectedPersons(ix);
  const prev = prevPositions(ix);
  if (!prev) { toast('ひとつ前の図がないため、最小ストレッチは使えません', 'error'); return; }
  const members = ps.map((s) => personCast(s, ix));
  const cost = ps.map((s) => members.map((c) => (prev[c.id] ? Math.hypot(prev[c.id][0] - s.x, prev[c.id][1] - s.y) : FAR)));
  const res = minCostAssign(cost);
  const ch = {};
  let moved = 0;
  ps.forEach((s, i) => {
    const c = members[res[i]];
    if (c && c.id !== members[i].id) { ch[s.id] = withCid(E.shapes[s.id], c.id); moved++; }
  });
  if (!moved) { toast('すでに移動がいちばん少ない並びです'); return; }
  commit(ch);
  toast(`${moved}人の番号を入れ替えました（前の図からの移動が最も少ない並び）`, 'info', 5000);
}

// 身長順：矢印の向き（低い→高い）に沿って、番号の小さい人から順に並べる
function startHeight() {
  const ix = idx();
  const ps = selectedPersons(ix);
  if (ps.length < 2) return;
  const xs = ps.map((s) => s.x), ys = ps.map((s) => s.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const y0 = Math.max(...ys) + 40, y1 = Math.min(...ys) - 40;
  E.hmode = { ids: ps.map((s) => s.id), x1: cx, y1: Math.min(450, y0), x2: cx, y2: Math.max(20, y1) };
  heightPreview();
  draw();
}
function heightPreview() {
  const hm = E.hmode;
  const ix = idx();
  const ps = hm.ids.map((id) => E.shapes[id]).filter(Boolean);
  const dx = hm.x2 - hm.x1, dy = hm.y2 - hm.y1;
  const L = Math.hypot(dx, dy) || 1;
  const ux = dx / L, uy = dy / L;
  const order = ps.slice().sort((a, b) => {
    const ta = (a.x - hm.x1) * ux + (a.y - hm.y1) * uy, tb = (b.x - hm.x1) * ux + (b.y - hm.y1) * uy;
    if (Math.abs(ta - tb) > 6) return ta - tb;
    return ((a.x - hm.x1) * -uy + (a.y - hm.y1) * ux) - ((b.x - hm.x1) * -uy + (b.y - hm.y1) * ux);
  });
  const members = ps.map((s) => personCast(s, ix)).sort((a, b) => (parseInt(a.no, 10) || 0) - (parseInt(b.no, 10) || 0));
  E.temp = {};
  order.forEach((s, i) => { E.temp[s.id] = withCid(s, members[i].id); });
}
function applyHeight() {
  const ch = {};
  for (const id in E.temp) if (E.temp[id] && (E.temp[id].cid !== (E.shapes[id] || {}).cid)) ch[id] = E.temp[id];
  const n = Object.keys(ch).length;
  E.hmode = null;
  E.temp = {};
  if (n) { commit(ch); toast(`${n}人の番号を身長順に入れ替えました`); } else { toast('すでに身長順に並んでいます'); draw(); }
}
function cancelHeight() { E.hmode = null; E.temp = {}; draw(); }

const passes = (s) => !s || E.filter === 'all' || (E.filter === 'cast' ? s.t === 'person' : s.t !== 'person');

// ---------- 操作 ----------
function selectedShapes() { return [...E.sel].map((id) => cur(id)).filter(Boolean); }

function deleteSel() {
  if (!E.sel.size) return;
  const ch = {};
  for (const id of E.sel) ch[id] = null;
  E.sel = new Set();
  commit(ch);
}
function duplicateList(list, dx = 24, dy = 24) {
  const ch = {};
  const ids = [];
  for (const s of list) {
    const id = newId(8);
    ch[id] = { ...moveShape(clone(s), dx, dy), id, z: zFor(s.t) };
    ids.push(id);
  }
  commit(ch);
  E.sel = new Set(ids);
}
function setProps(patch, filter) {
  const ch = {};
  for (const s of selectedShapes()) {
    if (filter && !filter(s)) continue;
    ch[s.id] = { ...s, ...patch };
  }
  commit(ch);
}
function reorder(front) {
  const all = Object.values(E.shapes).map((s) => s.z || 0);
  const ext = front ? Math.max(0, ...all) : Math.min(0, ...all);
  const ch = {};
  let k = 1;
  for (const s of selectedShapes()) ch[s.id] = { ...s, z: front ? ext + k++ : ext - k++ };
  commit(ch);
}
function copySel() {
  clipboard = clone(selectedShapes());
  if (clipboard.length) {
    toast(`${clipboard.length}個をコピーしました（別の図にも貼り付けられます）`);
    // ほかのアプリからの貼り付けと区別するため、パソコンのクリップボードにも目印を入れておく
    try { navigator.clipboard.writeText(MARK).catch(() => {}); } catch (e) { /* noop */ }
  }
}
// ほかのアプリ（Googleドキュメント・スライドなど）からの貼り付け
async function pasteExternal(dt) {
  const at = [W / 2, H / 2];
  let busy = setTimeout(() => toast('貼り付けています…'), 400);
  let list;
  try {
    list = await shapesFromClipboard(dt, at, { cast: (S.d.work && S.d.work.cast) || [], roleList: roleListOf(S.d.work), onError: (e) => toast(e.message || String(e), 'error', 8000) });
  } finally { clearTimeout(busy); }
  if (list === 'internal' || (!list && clipboard.length)) { paste(); return; }
  if (!list || !list.length) { toast('貼り付けられるもの（図形・画像・文字）がありませんでした', 'error', 6000); return; }
  const ch = {};
  const ids = [];
  for (const sh of list) {
    const id = newId(8);
    ch[id] = { ...sh, id, z: zFor(sh.t) };
    ids.push(id);
  }
  commit(ch);
  E.sel = new Set(ids);
  draw();
  const imgs = list.filter((x) => x.t === 'image').length;
  toast(imgs === list.length ? `画像を${imgs}枚貼り付けました` : `${list.length}個を貼り付けました`);
}
document.addEventListener('paste', (e) => {
  if (!E || isDialogOpen() || E.inline) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  pasteExternal(e.clipboardData);
}, true);
function paste() { if (clipboard.length) duplicateList(clipboard, 20, 20); }
// ---------- Blender と同じ操作：G 移動・R 回転・S 拡大縮小（マウスで動かし、クリックか Enter で決定、Esc か右クリックで取り消し） ----------
const ROT_TYPES = new Set(['ellipse', 'rect', 'text', 'preset']);
function mapPoints(s, f) {
  const n = { ...s };
  if (s.t === 'arrow') { [n.x1, n.y1] = f(s.x1, s.y1); [n.x2, n.y2] = f(s.x2, s.y2); }
  else if (s.t === 'blob' || s.t === 'line') n.pts = s.pts.map((q) => f(q[0], q[1]));
  else [n.x, n.y] = f(s.x, s.y);
  return n;
}
const R2 = (v) => Math.round(v * 10) / 10;
function startXf(mode) {
  const list = selectedShapes();
  if (!list.length) return;
  if (E.poly) finishPoly();
  E.drag = null;
  E.tool = 'select';
  const orig = {};
  for (const x of list) orig[x.id] = clone(x);
  // まとまりの中心（回転・拡大縮小の中心）
  const cs = list.map(shapeCenter);
  const center = [cs.reduce((a, c) => a + c[0], 0) / cs.length, cs.reduce((a, c) => a + c[1], 0) / cs.length];
  const start = E.mouse ? E.mouse.slice() : center.slice();
  E.xf = { mode, orig, center, start, axis: null, cur: start.slice(), snap: false };
  applyXf();
}
function applyXf() {
  const x = E.xf;
  if (!x) return;
  const [cx, cy] = x.center;
  const [mx, my] = x.cur;
  const t = {};
  if (x.mode === 'g') {
    let dx = mx - x.start[0], dy = my - x.start[1];
    if (x.axis === 'x') dy = 0;
    if (x.axis === 'y') dx = 0;
    if (x.snap) { dx = Math.round(dx / 10) * 10; dy = Math.round(dy / 10) * 10; }
    for (const id in x.orig) t[id] = moveShape(x.orig[id], Math.round(dx), Math.round(dy));
    x.info = `移動 ${Math.round(dx)}, ${Math.round(dy)}`;
  } else if (x.mode === 'r') {
    let a = Math.atan2(my - cy, mx - cx) - Math.atan2(x.start[1] - cy, x.start[0] - cx);
    let deg = (a * 180) / Math.PI;
    if (x.snap) deg = Math.round(deg / 15) * 15;
    a = (deg * Math.PI) / 180;
    const c = Math.cos(a), sn = Math.sin(a);
    for (const id in x.orig) {
      const o = x.orig[id];
      const n = Object.keys(x.orig).length > 1 || !ROT_TYPES.has(o.t) ? mapPoints(o, (px, py) => [R2(cx + (px - cx) * c - (py - cy) * sn), R2(cy + (px - cx) * sn + (py - cy) * c)]) : { ...o };
      if (ROT_TYPES.has(o.t)) n.rot = Math.round((((o.rot || 0) + deg) % 360 + 360) % 360);
      t[id] = n;
    }
    x.info = `回転 ${Math.round(deg)}°`;
  } else {
    const d0 = Math.hypot(x.start[0] - cx, x.start[1] - cy) || 1;
    let k = Math.hypot(mx - cx, my - cy) / d0;
    if (x.snap) k = Math.round(k * 10) / 10;
    k = Math.max(0.05, k);
    const kx = x.axis === 'y' ? 1 : k, ky = x.axis === 'x' ? 1 : k;
    const km = Math.sqrt(kx * ky);
    for (const id in x.orig) {
      const o = x.orig[id];
      const n = mapPoints(o, (px, py) => [R2(cx + (px - cx) * kx), R2(cy + (py - cy) * ky)]);
      if (o.t === 'person') n.r = Math.round(Math.max(10, Math.min(48, (o.r || 20) * km)));
      if (o.t === 'ellipse') { n.rx = Math.max(8, Math.round(o.rx * kx)); n.ry = Math.max(8, Math.round(o.ry * ky)); }
      if (o.t === 'rect' || o.t === 'image' || o.t === 'preset') { n.w = Math.max(12, Math.round(o.w * kx)); n.h = Math.max(12, Math.round(o.h * ky)); }
      if (o.t === 'text') n.size = Math.max(8, Math.round((o.size || 24) * km));
      t[id] = n;
    }
    x.info = `拡大縮小 ${kx.toFixed(2)}${kx !== ky ? ' × ' + ky.toFixed(2) : ''}`;
  }
  E.temp = t;
  draw();
}
function endXf(ok) {
  const x = E && E.xf;
  if (!x) return;
  E.xf = null;
  const ch = ok ? { ...E.temp } : null;
  E.temp = {};
  if (ch && Object.keys(ch).length) commit(ch); else draw();
}
function XfHint() {
  const x = E.xf;
  const name = { g: '移動', r: '回転', s: '拡大縮小' }[x.mode];
  return h('div', { class: 'xf-hint', role: 'status' },
    h('b', null, x.info || name),
    x.axis ? h('span', { class: 'xf-axis' }, `${x.axis.toUpperCase()} 軸だけ`) : null,
    h('span', null, `マウスで動かす / クリックか Enter で決定 / Esc か右クリックで取り消し${x.mode !== 'r' ? ' / X・Y で軸を固定' : ''} / ${MOD.replace('+', '')} を押しながらで刻む`));
}

// Blender のショートカット（文字だけのキー。Ctrl などと一緒のときは使わない）
function blenderKey(e, mod) {
  if (mod || E.hmode || E.inline) return false;
  const k = e.key.toLowerCase();
  const has = E.sel.size > 0;
  if (!e.altKey && !e.shiftKey && (k === 'g' || k === 'r' || k === 's') && has) { e.preventDefault(); startXf(k); return true; }
  if (e.shiftKey && !e.altKey && k === 'd' && has) {
    // 複製して、そのまま動かす
    e.preventDefault();
    duplicateList(selectedShapes(), 0, 0);
    requestAnimationFrame(() => { if (E) startXf('g'); });
    return true;
  }
  if (!e.altKey && !e.shiftKey && k === 'x' && has) { e.preventDefault(); deleteSel(); return true; }
  if (!e.shiftKey && k === 'a' && !E.poly) {
    e.preventDefault();
    E.tool = 'select';
    E.sel = e.altKey ? new Set() : new Set(Object.values(E.shapes).filter(passes).map((x) => x.id));
    draw();
    return true;
  }
  if (e.shiftKey && !e.altKey && k === 'a') { e.preventDefault(); openMenu('editor', '挿入'); return true; }
  if (!e.altKey && !e.shiftKey && k === 'n') { e.preventDefault(); E.hidePanel = !E.hidePanel; draw(); return true; }
  if (e.key === 'F2' && E.sel.size === 1) {
    const one = E.shapes[[...E.sel][0]];
    if (one && (one.t === 'text' || one.t === 'person' || canName(one))) { e.preventDefault(); startInline(one); return true; }
  }
  if (e.key === 'Home' && !e.altKey) { e.preventDefault(); E.zoom = 1; draw(); return true; }
  return false;
}

function zoomStep(dir) {
  const z = dir > 0 ? ZOOMS.find((v) => v > E.zoom + 0.01) : [...ZOOMS].reverse().find((v) => v < E.zoom - 0.01);
  if (z) { E.zoom = z; draw(); }
}
function cutSel() { if (!E.sel.size) return; copySel(); deleteSel(); }
// メニューの「貼り付け」：ほかのアプリからのものも読めるときは読む（読めないブラウザでは、この画面でコピーしたものだけ）
async function pasteFromMenu() {
  if (clipboard.length) { paste(); return; }
  toast(`${MOD}V で貼り付けてください（ほかのアプリからの貼り付けは、キーボードでだけできます）`, 'info', 5000);
}
const SHORTCUTS = [
  ['元に戻す', 'Z'], ['やり直す', 'Y'], ['切り取り', 'X'], ['コピー', 'C'], ['貼り付け', 'V'], ['複製', 'D'], ['すべて選択', 'A'],
  ['前面へ移動', 'Shift+↑（または ' + MOD + '↑）'], ['背面へ移動', 'Shift+↓（または ' + MOD + '↓）'], ['拡大', 'Alt+＋'], ['縮小', 'Alt+−'], ['保存（自動で保存されます）', 'S'], ['ショートカットの一覧', '/'],
];
const BLENDER_KEYS = [
  ['移動（G）・回転（R）・拡大縮小（S）', 'G / R / S → マウスで動かしてクリックか Enter。Esc か右クリックで取り消し。途中で X・Y を押すとその向きだけ'],
  ['複製してそのまま動かす', 'Shift+D'], ['削除', 'X'], ['すべて選択・選択を解除', 'A / Alt+A'], ['追加のメニュー', 'Shift+A'],
  ['名前・文字を書く', 'F2'], ['右の欄を隠す・出す', 'N'], ['100% に戻す', 'Home'],
];
function showShortcuts() {
  ask({
    title: 'キーボード ショートカット', ok: '閉じる', cancel: false, fields: [],
    message: SHORTCUTS.map(([a, k]) => `${a}　${MOD}${k}`).join('\n')
      + '\n\nBlender と同じ操作\n' + BLENDER_KEYS.map(([a, k]) => `${a}　${k}`).join('\n')
      + '\n\n道具を切り替える　数字キー（' + BAR.map((t, i) => `${barKey(i)} ${typeof t === 'object' ? t.label : TOOL_LABEL[t]}`).join('・') + '）。線・矢印は数字キーでプルダウンが開き、続けて数字で選びます'
      + '\n\nそのほか\n削除　Delete / Backspace\n少し動かす　矢印キー（Shift で大きく）\n次・前の図形を選ぶ　Tab / Shift+Tab\n名前・文字を書く　Enter / ダブルクリック\n選ぶのをやめる　Esc\n前・次の図へ　PageUp / PageDown\n図の編集を終える　' + MOD + 'Enter\nメニューを開く　Alt+E（編集）・V（表示）・I（挿入）・O（配置）・H（ヘルプ）',
  });
}

// ---------- ダブルクリックで文字を入れる（パワーポイントの図形のように） ----------
const inlineField = (s) => (s.t === 'text' ? 'text' : s.t === 'person' ? 'label' : 'name');
function startInline(s) {
  if (!s || !(s.t === 'text' || s.t === 'person' || canName(s))) return;
  if (s.t === 'person' && s.rid && !s.cid) return; // 役で置いた人は書き添えなし（役名だけ）
  E.sel = new Set([s.id]);
  E.inline = { id: s.id, value: s[inlineField(s)] || '' };
  draw();
}
function endInline(save) {
  const il = E && E.inline;
  if (!il) return;
  E.inline = null;
  const s = E.shapes[il.id];
  if (save && s) {
    const f = inlineField(s);
    const v = f === 'text' ? il.value : il.value.trim();
    if (v !== (s[f] || '')) {
      const n = { ...s, [f]: v };
      if (f === 'name' && v) n.showName = true;
      commit({ [s.id]: n });
      return;
    }
  }
  draw();
}
function InlineBox() {
  const il = E.inline;
  const s = il && E.shapes[il.id];
  const svg = svgEl();
  if (!s || !svg) return null;
  let [x, y] = shapeCenter(s);
  if (s.t === 'person') x += (s.r || 20) + 40;
  const m = svg.getScreenCTM();
  const pt = svg.createSVGPoint(); pt.x = x; pt.y = y;
  const q = pt.matrixTransform(m);
  const multi = s.t === 'text';
  const ph = s.t === 'person' ? (personCast(s, idx()) || personRole(s, idx()) ? '書き添える文字' : '役名') : s.t === 'text' ? '文字' : '名前（例：森、台座）';
  const common = {
    key: 'inl-' + il.id, class: 'inline-in', value: il.value, placeholder: ph,
    ref: (el) => { if (el && !el._f) { el._f = 1; setTimeout(() => { el.focus(); el.select(); }, 0); } },
    oninput: (e) => { il.value = e.target.value; },
    onkeydown: (e) => {
      if (e.key === 'Escape') { e.preventDefault(); endInline(false); }
      else if (e.key === 'Enter' && !(multi && e.shiftKey) && !e.isComposing) { e.preventDefault(); endInline(true); }
    },
    onblur: () => endInline(true),
  };
  return h('div', { class: 'inline-box', style: { left: q.x + 'px', top: q.y + 'px' } },
    multi ? h('textarea', { ...common, rows: 2 }) : h('input', common),
    h('div', { class: 'inline-hint' }, multi ? 'Enterで決定（Shift+Enterで改行）' : 'Enterで決定 / Escでやめる'));
}

function onKey(e) {
  if (!E || isDialogOpen() || E.tracePick || E.traceChoose) return;
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const mod = e.ctrlKey || e.metaKey;
  // G・R・S の途中：X・Y で軸、Enter で決定、Esc で取り消し。ほかのキーは受け付けない
  if (E.xf) {
    const k = e.key.toLowerCase();
    if (k === 'x' || k === 'y') { e.preventDefault(); E.xf.axis = E.xf.mode === 'r' ? null : (E.xf.axis === k ? null : k); applyXf(); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); endXf(true); }
    else if (e.key === 'Escape') { e.preventDefault(); endXf(false); }
    else if (k === 'g' || k === 'r' || k === 's') { e.preventDefault(); const ids = Object.keys(E.xf.orig); endXf(false); E.sel = new Set(ids); startXf(k); }
    return;
  }
  if (!menuOpen() || E.groupMenu) { if (toolKey(e)) return; }
  if (blenderKey(e, mod)) return;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redoAll() : undoAll(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redoAll(); return; }
  if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateList(selectedShapes()); return; }
  if (mod && e.key.toLowerCase() === 'c') { copySel(); return; }
  if (mod && e.key.toLowerCase() === 'x') { e.preventDefault(); cutSel(); return; }
  if (mod && e.key === '/') { e.preventDefault(); showShortcuts(); return; }
  if (mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); reorder(e.key === 'ArrowUp'); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); toast('変更はすべて自動で保存されています'); return; }
  if (mod && e.key === 'Enter') { e.preventDefault(); closeEditor(); return; }
  if (mod && e.altKey && (e.key === '=' || e.key === '+' || e.key === '-')) { e.preventDefault(); zoomStep(e.key === '-' ? -1 : 1); return; }
  if (!mod && e.altKey && (e.key === '=' || e.key === '+' || e.key === '-' || e.code === 'Equal' || e.code === 'Minus' || e.code === 'NumpadAdd' || e.code === 'NumpadSubtract')) {
    e.preventDefault(); zoomStep(e.key === '-' || e.code === 'Minus' || e.code === 'NumpadSubtract' ? -1 : 1); return;
  }
  if (!mod && (e.key === 'PageDown' || e.key === 'PageUp')) {
    e.preventDefault();
    const seq = diagramSequence().filter((id) => (S.d.diagrams || []).some((g) => g.id === id));
    const i = seq.indexOf(E.id);
    const to = seq[i + (e.key === 'PageDown' ? 1 : -1)];
    if (to) switchDiagram(to);
    else if (i >= 0) {
      const edge = edgeDiagram(e.key === 'PageDown' ? 'next' : 'prev', S.route.params.d);
      if (edge && edge.diagram) openOther(edge.draft.id, edge.diagram.id);
    }
    return;
  }
  // ボタンや欄を選んでいるときの Tab・Enter は、そのボタンや欄に任せる
  const onCanvas = !(e.target && e.target.closest && e.target.closest('.ed-root')) || !!e.target.closest('.ed-canvas-wrap');
  if (e.key === 'Tab' && !mod && onCanvas && !E.poly && !E.hmode) {
    // 図形を順に選ぶ（スライドと同じ）
    e.preventDefault();
    const all = sortShapes(E.shapes).filter(passes);
    if (!all.length) return;
    const curI = E.sel.size === 1 ? all.findIndex((x) => x.id === [...E.sel][0]) : -1;
    const n = all.length;
    const nx = curI < 0 ? (e.shiftKey ? n - 1 : 0) : (curI + (e.shiftKey ? -1 : 1) + n) % n;
    E.tool = 'select';
    E.sel = new Set([all[nx].id]);
    draw();
    return;
  }
  if (e.key === 'Enter' && !mod && onCanvas && !E.poly && !E.hmode && E.sel.size === 1) {
    const one = E.shapes[[...E.sel][0]];
    if (one && (one.t === 'text' || one.t === 'person' || canName(one))) { e.preventDefault(); startInline(one); return; }
  }
  // Ctrl+V は「貼り付け」の操作（paste）で受け取る（ほかのアプリからの画像や図形も貼れるように）
  if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); E.sel = new Set(Object.values(E.shapes).filter(passes).map((x) => x.id)); draw(); return; }
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSel(); return; }
  if (E.hmode) { if (e.key === 'Escape') cancelHeight(); if (e.key === 'Enter') applyHeight(); return; }
  if (E.poly) {
    if (e.key === 'Enter') { e.preventDefault(); finishPoly(); }
    else if (e.key === 'Escape') cancelPoly();
    else if (e.key === 'Backspace' || e.key === 'Delete') { e.preventDefault(); undoPolyPoint(); }
    return;
  }
  if (e.key === 'Escape') { if (E.drag) { E.drag = null; E.temp = {}; } else E.sel = new Set(); draw(); return; }
  const nudge = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
  if (nudge && E.sel.size) {
    e.preventDefault();
    const k = e.shiftKey ? 10 : 2;
    const ch = {};
    for (const s of selectedShapes()) ch[s.id] = moveShape(s, nudge[0] * k, nudge[1] * k);
    commit(ch);
  }
}

// ---------- ポインタ ----------
function nearestPerson(p, range) {
  let best = null, bd = Infinity;
  for (const sh of Object.values(merged())) {
    if (!isPerson(sh) || !passes(sh)) continue;
    const d = Math.hypot(sh.x - p[0], sh.y - p[1]) - (sh.r || 20);
    if (d < range && d < bd) { bd = d; best = sh.id; }
  }
  return best;
}

// 2本指：つまんで拡大・縮小、動かしてスクロール（スマホ・タブレット）
const fingers = new Map();
function pinchStart() {
  const wrap = svgEl().parentElement;
  const [a, b] = [...fingers.values()];
  E.drag = null; E.temp = {};
  E.pinch = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: E.zoom, m0: [(a.x + b.x) / 2, (a.y + b.y) / 2], sl: wrap.scrollLeft, st: wrap.scrollTop };
  draw();
}
function pinchMove() {
  const svg = svgEl(), wrap = svg.parentElement, r = wrap.getBoundingClientRect();
  const [a, b] = [...fingers.values()];
  const P0 = E.pinch;
  const z = Math.min(ZOOMS[ZOOMS.length - 1], Math.max(1, P0.z0 * Math.hypot(a.x - b.x, a.y - b.y) / P0.d0));
  const m = [(a.x + b.x) / 2, (a.y + b.y) / 2];
  // つまんだ所が指の下に残るよう、拡大した分だけスクロールを合わせる
  const cx = (P0.sl + P0.m0[0] - r.left) / P0.z0, cy = (P0.st + P0.m0[1] - r.top) / P0.z0;
  E.zoom = Math.round(z * 100) / 100;
  svg.style.width = `${E.zoom * 100}%`;
  wrap.scrollLeft = cx * E.zoom - (m[0] - r.left);
  wrap.scrollTop = cy * E.zoom - (m[1] - r.top);
  draw();
}

function down(e) {
  if (!E || !E.loaded) return;
  if (E.xf) { e.preventDefault(); endXf(e.button !== 2); return; }
  if (e.pointerType === 'touch') {
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 1) E.selBefore = new Set(E.sel); // 2本目が来たら、1本目で変わった選択を戻す
    if (fingers.size === 2) { e.preventDefault(); if (E.selBefore) E.sel = E.selBefore; pinchStart(); return; }
    if (fingers.size > 2 || E.pinch) return;
  }
  if (E.tool === 'pan') return;
  if (e.button != null && e.button > 0) return;
  if (E.pick) { e.preventDefault(); pickAt(svgPt(e)); return; }
  if (E.inline) { e.preventDefault(); endInline(true); return; }
  e.preventDefault();
  const svg = svgEl();
  try { svg.setPointerCapture(e.pointerId); } catch (err) { /* noop */ }
  const p = svgPt(e);
  const hEl = e.target.closest('[data-h]');
  if (E.hmode) {
    if (hEl && hEl.getAttribute('data-h').startsWith('hp')) E.drag = { type: 'harrow', kind: hEl.getAttribute('data-h') };
    return;
  }
  if (hEl) {
    const [kind, id] = hEl.getAttribute('data-h').split(':');
    E.drag = { type: 'handle', kind, id, p0: p, orig: clone(cur(id)) };
    return;
  }
  // 説明書き（キャラ名・図形の名前）をつかんだ
  const lEl = E.tool === 'select' && e.target.closest('[data-label]');
  if (lEl) {
    const lid = lEl.getAttribute('data-label'), kind = lEl.getAttribute('data-lkind');
    const owner = cur(lid);
    if (owner) {
      const c0 = lEl.getAttribute('data-lc').split(',').map(Number);
      const anchor = kind === 'role' ? [owner.x, owner.y] : shapeCenter(owner);
      const bb = kind === 'role' ? null : shapeBBox(owner);
      // 動かせる範囲：人は丸のすぐ周り（半径＋約40）、図形は図形の外側約30まで
      const max = kind === 'role' ? (owner.r || 20) + 40 : Infinity;
      const box = bb ? [bb[0] - 30, bb[1] - 30, bb[2] + 30, bb[3] + 30] : null;
      E.sel = new Set([lid]);
      E.drag = { type: 'label', id: lid, kind, p0: p, c0, anchor, max, box, moved: false };
      draw();
      return;
    }
  }
  const sEl = e.target.closest('[data-id]');
  let id = sEl && sEl.getAttribute('data-id');
  if (id && E.tool === 'select' && !passes(cur(id))) id = null;
  // 指で押したとき：人は小さいので、指先の近く（画面で約22px）にいる人を優先してつかむ
  if (E.tool === 'select' && e.pointerType === 'touch' && !isPerson(cur(id))) {
    const near = nearestPerson(p, 22 * W / svg.getBoundingClientRect().width);
    if (near) id = near;
  }
  const additive = e.shiftKey || e.metaKey || e.ctrlKey || E.multi;
  const t = E.tool;
  if (t === 'select') {
    if (id) {
      if (additive && E.sel.has(id)) { E.sel.delete(id); draw(); return; }
      const wasOnly = E.sel.size > 1 && E.sel.has(id) && !additive;
      if (additive) E.sel.add(id);
      else if (!E.sel.has(id)) E.sel = new Set([id]);
      const ids = [...E.sel];
      // 図と人を連動：動かす図形の中（線なら近く）にいる人も一緒に動かす
      if (E.linkPeople) {
        const all = merged();
        for (const sh of ids.map((i) => all[i]).filter((x) => x && !isPerson(x))) {
          for (const pr of Object.values(all)) {
            if (!isPerson(pr) || ids.includes(pr.id)) continue;
            const inRegion = isRegion(sh) && insideShape(sh, pr.x, pr.y, 0);
            const nearLine = sh.t === 'line' && distToPoly(linePoints(sh), pr.x, pr.y) < (pr.r || 20) + 14;
            if (inRegion || nearLine) ids.push(pr.id);
          }
        }
      }
      E.drag = { type: 'move', p0: p, ids, orig: Object.fromEntries(ids.map((i) => [i, clone(cur(i))])), moved: false, tapId: id, wasOnly };
    } else {
      if (!additive) E.sel = new Set();
      E.drag = { type: 'marquee', p0: p, p1: p, base: new Set(E.sel) };
    }
  } else if (t === 'person' || t === 'role') {
    placePerson(p);
  } else if (t === 'ellipse' || t === 'rect' || t === 'preset') {
    const nid = newId(8);
    E.temp[nid] = t === 'ellipse'
      ? { id: nid, t, x: p[0], y: p[1], rx: 4, ry: 4, rot: 0, z: zFor(t) }
      : t === 'preset' ? { id: nid, t, preset: E.presetKind || 'curvedUpArrow', x: p[0], y: p[1], w: 8, h: 8, rot: 0, z: zFor(t) }
        : { id: nid, t, x: p[0], y: p[1], w: 8, h: 8, rot: 0, round: true, z: zFor(t) };
    E.drag = { type: 'create', id: nid, p0: p };
  } else if (t === 'arrow' || t === 'block') {
    const nid = newId(8);
    E.temp[nid] = { id: nid, t: 'arrow', style: t === 'block' ? 'block' : 'line', head: 'end', ...(t === 'block' ? { width: E.blockW || 46 } : {}), x1: p[0], y1: p[1], x2: p[0], y2: p[1], z: zFor('arrow') };
    E.drag = { type: 'create', id: nid, p0: p };
  } else if (['line', 'curve', 'carrow', 'cblock'].includes(t)) {
    polyClick(p);
  } else if (t === 'freeline') {
    const nid = newId(8);
    E.drag = { type: 'freeline', id: nid, pts: [p] };
    E.temp[nid] = { id: nid, t: 'line', mode: 'free', pts: [p, p], z: zFor('line') };
  } else if (t === 'blob') {
    const nid = newId(8);
    E.drag = { type: 'blob', id: nid, pts: [p] };
    E.temp[nid] = { id: nid, t: 'blob', pts: [p, p], z: zFor('blob') };
  } else if (t === 'text') {
    const nid = newId(8);
    commit({ [nid]: { id: nid, t: 'text', x: Math.round(p[0]), y: Math.round(p[1]), text: '文字', size: 24, z: zFor('text') } });
    E.sel = new Set([nid]);
    E.focusText = nid;
  }
  draw();
}

function move(e) {
  if (E && e.pointerType === 'touch' && fingers.has(e.pointerId)) {
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (E.pinch) { if (fingers.size >= 2) pinchMove(); return; }
  }
  if (E && E.xf) { E.xf.cur = svgPt(e); E.xf.snap = e.ctrlKey || e.metaKey; applyXf(); return; }
  if (E && E.poly && !E.drag) { polyHover(svgPt(e)); return; }
  if (!E || !E.drag) return;
  const p = svgPt(e);
  const d = E.drag;
  d.shift = e.shiftKey;
  if (d.type === 'harrow') {
    if (d.kind === 'hp1') { E.hmode.x1 = p[0]; E.hmode.y1 = p[1]; } else { E.hmode.x2 = p[0]; E.hmode.y2 = p[1]; }
    heightPreview();
  } else if (d.type === 'label') {
    const dx = p[0] - d.p0[0], dy = p[1] - d.p0[1];
    if (!d.moved && Math.hypot(dx, dy) * unitPx() < 3) return;
    d.moved = true;
    let ox = d.c0[0] + dx - d.anchor[0], oy = d.c0[1] + dy - d.anchor[1];
    const len = Math.hypot(ox, oy);
    if (len > d.max) { ox *= d.max / len; oy *= d.max / len; }
    if (d.box) {
      ox = Math.max(d.box[0], Math.min(d.box[2], d.anchor[0] + ox)) - d.anchor[0];
      oy = Math.max(d.box[1], Math.min(d.box[3], d.anchor[1] + oy)) - d.anchor[1];
    }
    E.temp[d.id] = { ...E.shapes[d.id], [d.kind === 'role' ? 'labelOff' : 'nameOff']: [Math.round(ox), Math.round(oy)] };
    draw();
    return;
  } else if (d.type === 'move') {
    const dx = p[0] - d.p0[0], dy = p[1] - d.p0[1];
    if (!d.moved && Math.hypot(dx, dy) * unitPx() < 4) return;
    d.moved = true;
    for (const id of d.ids) if (d.orig[id]) E.temp[id] = moveShape(d.orig[id], Math.round(dx), Math.round(dy));
  } else if (d.type === 'marquee') {
    d.p1 = p;
    const [x0, x1] = [Math.min(d.p0[0], p[0]), Math.max(d.p0[0], p[0])];
    const [y0, y1] = [Math.min(d.p0[1], p[1]), Math.max(d.p0[1], p[1])];
    const sel = new Set(d.base);
    for (const s of Object.values(E.shapes)) {
      if (!passes(s) || s.ink) continue; // 下絵から取り込んだ線は範囲選択に入れない
      const [cx, cy] = shapeCenter(s);
      if (cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1) sel.add(s.id);
    }
    E.sel = sel;
  } else if (d.type === 'create') {
    const s = E.temp[d.id];
    if (s.t === 'arrow') { s.x2 = p[0]; s.y2 = p[1]; }
    else {
      s.x = (d.p0[0] + p[0]) / 2; s.y = (d.p0[1] + p[1]) / 2;
      if (s.t === 'ellipse') { s.rx = Math.max(4, Math.abs(p[0] - d.p0[0]) / 2); s.ry = Math.max(4, Math.abs(p[1] - d.p0[1]) / 2); }
      else { s.w = Math.max(8, Math.abs(p[0] - d.p0[0])); s.h = Math.max(8, Math.abs(p[1] - d.p0[1])); }
    }
  } else if (d.type === 'blob' || d.type === 'freeline') {
    d.pts.push(p);
    E.temp[d.id] = { ...E.temp[d.id], pts: simplify(d.pts, 6) };
  } else if (d.type === 'handle') {
    const o = d.orig;
    const s = { ...o };
    if (d.kind.startsWith('pt')) {
      const i = +d.kind.slice(2);
      const P2 = [Math.round(p[0]), Math.round(p[1])];
      s.pts = o.pts.map((q) => q.slice());
      // 曲線の端を動かしたら、その側の調整点も一緒に動かす
      if (o.mode === 'curve' && (i === 0 || i === 3)) {
        const c = i === 0 ? 1 : 2;
        s.pts[c] = [o.pts[c][0] + P2[0] - o.pts[i][0], o.pts[c][1] + P2[1] - o.pts[i][1]];
      }
      s.pts[i] = P2;
    } else if (d.kind === 'p1') { s.x1 = Math.round(p[0]); s.y1 = Math.round(p[1]); }
    else if (d.kind === 'p2') { s.x2 = Math.round(p[0]); s.y2 = Math.round(p[1]); }
    else if (d.kind === 'rotate') {
      let a = (Math.atan2(p[1] - o.y, p[0] - o.x) * 180) / Math.PI + 90;
      a = ((a % 360) + 360) % 360;
      const snap = Math.round(a / 15) * 15;
      if (Math.abs(snap - a) < 5) a = snap;
      s.rot = Math.round(a % 360);
    } else if (d.kind === 'resize') {
      const [lx, ly] = rot(p[0] - o.x, p[1] - o.y, -(o.rot || 0));
      if (o.t === 'ellipse') { s.rx = Math.round(Math.max(8, Math.abs(lx))); s.ry = Math.round(Math.max(8, Math.abs(ly))); }
      else if (o.t === 'rect' || o.t === 'preset') { s.w = Math.round(Math.max(16, Math.abs(lx) * 2)); s.h = Math.round(Math.max(16, Math.abs(ly) * 2)); }
      else if (o.t === 'image') {
        // 画像は縦横の比を変えない（Shift を押すと自由に）
        if (d.shift) { s.w = Math.round(Math.max(12, Math.abs(lx) * 2)); s.h = Math.round(Math.max(12, Math.abs(ly) * 2)); }
        else { const k = Math.max(12 / Math.min(o.w, o.h), Math.max(Math.abs(lx) * 2 / o.w, Math.abs(ly) * 2 / o.h)); s.w = Math.round(o.w * k); s.h = Math.round(o.h * k); }
      }
      else if (o.t === 'person') { s.r = Math.round(Math.max(10, Math.min(48, Math.hypot(lx, ly) / Math.SQRT2))); }
      else if (o.t === 'blob' || o.t === 'line') {
        const [cx, cy] = shapeCenter(o);
        const d0 = Math.hypot(d.p0[0] - cx, d.p0[1] - cy) || 1;
        const k = Math.max(0.2, Math.hypot(p[0] - cx, p[1] - cy) / d0);
        s.pts = o.pts.map((q) => [Math.round(cx + (q[0] - cx) * k), Math.round(cy + (q[1] - cy) * k)]);
      }
    }
    E.temp[d.id] = s;
  }
  draw();
}

function up(e) {
  if (e && fingers.has(e.pointerId)) {
    fingers.delete(e.pointerId);
    if (E && E.pinch) { if (fingers.size === 0) { E.pinch = null; draw(); } return; }
  }
  if (!E || !E.drag) return;
  const d = E.drag;
  E.drag = null;
  if (d.type === 'harrow') { draw(); return; }
  if (d.type === 'label') {
    if (d.moved && E.temp[d.id]) commit({ [d.id]: E.temp[d.id] });
    else {
      // 説明書きをダブルクリックすると、自動の位置に戻す
      const now = Date.now();
      if (E.lastTap && E.lastTap.id === 'L' + d.id && now - E.lastTap.t < 450) { E.lastTap = null; resetLabelPos(d.id, d.kind); }
      else E.lastTap = { id: 'L' + d.id, t: now };
      E.temp = {};
    }
    draw();
    return;
  }
  if (d.type === 'move') {
    if (d.moved) {
      const ch = {};
      for (const id of d.ids) if (E.temp[id]) ch[id] = E.temp[id];
      commit(ch);
    } else {
      if (d.wasOnly) E.sel = new Set([d.tapId]);
      const now = Date.now();
      const s = cur(d.tapId);
      if (E.lastTap && E.lastTap.id === d.tapId && now - E.lastTap.t < 450 && s) { E.lastTap = null; startInline(s); }
      else E.lastTap = { id: d.tapId, t: now };
      E.temp = {};
    }
  } else if (d.type === 'create') {
    const s = { ...E.temp[d.id] };
    if (s.t === 'arrow') {
      if (Math.hypot(s.x2 - s.x1, s.y2 - s.y1) < 20) { s.x2 = s.x1 + 160; s.y2 = s.y1; }
      for (const k of ['x1', 'y1', 'x2', 'y2']) s[k] = Math.round(s[k]);
    } else if (s.t === 'ellipse') {
      if (s.rx < 14 && s.ry < 14) { s.rx = 110; s.ry = 60; }
      s.x = Math.round(s.x); s.y = Math.round(s.y); s.rx = Math.round(s.rx); s.ry = Math.round(s.ry);
    } else {
      if (s.w < 28 && s.h < 28) { s.w = s.t === 'preset' ? 120 : 180; s.h = s.t === 'preset' ? (s.preset === 'blockArc' ? 120 : 100) : 90; }
      s.x = Math.round(s.x); s.y = Math.round(s.y); s.w = Math.round(s.w); s.h = Math.round(s.h);
    }
    commit({ [d.id]: s });
    E.sel = new Set([d.id]);
  } else if (d.type === 'freeline') {
    const pts = simplify(d.pts, 14).map((q) => [Math.round(q[0]), Math.round(q[1])]);
    const last = d.pts[d.pts.length - 1];
    if (pts.length && Math.hypot(last[0] - pts[pts.length - 1][0], last[1] - pts[pts.length - 1][1]) > 4) pts.push([Math.round(last[0]), Math.round(last[1])]);
    if (pts.length < 2) { E.temp = {}; }
    else {
      commit({ [d.id]: { id: d.id, t: 'line', mode: 'free', pts, z: E.temp[d.id].z } });
      E.sel = new Set([d.id]);
    }
  } else if (d.type === 'blob') {
    const pts = simplify(d.pts, 16).map((q) => [Math.round(q[0]), Math.round(q[1])]);
    if (pts.length < 3) { E.temp = {}; }
    else {
      commit({ [d.id]: { id: d.id, t: 'blob', pts, z: E.temp[d.id].z } });
      E.sel = new Set([d.id]);
    }
  } else if (d.type === 'handle') {
    if (E.temp[d.id]) commit({ [d.id]: E.temp[d.id] });
  } else {
    E.temp = {};
  }
  draw();
}

// ---------- 直線・曲線：点を順に打って作る ----------
// 直線は点を順につなぐ（ギザギザも作れる）。曲線は点の間をなめらかにつなぐ
function polyClick(p) {
  const q = [Math.round(p[0]), Math.round(p[1])];
  const mode = E.tool === 'line' ? 'straight' : 'smooth';
  // 曲線矢印・太い曲線矢印は、矢印の先を付けた曲線
  const extra = E.tool === 'carrow' ? { head: 'end' } : E.tool === 'cblock' ? { head: 'end', style: 'block', width: E.blockW || 40 } : {};
  if (!E.poly) {
    const id = newId(8);
    E.poly = { id, mode, extra, pts: [q], z: zFor('line') };
  } else {
    const last = E.poly.pts[E.poly.pts.length - 1];
    // 最後の点をもう一度押したら（ダブルクリックを含む）確定
    if (Math.hypot(last[0] - q[0], last[1] - q[1]) * unitPx() < 12) { finishPoly(); return; }
    E.poly.pts.push(q);
  }
  polyHover(q);
}
function polyHover(p) {
  const pl = E.poly;
  E.temp = { [pl.id]: { id: pl.id, t: 'line', mode: pl.mode, ...(pl.extra || {}), pts: [...pl.pts, p], z: pl.z } };
  draw();
}
function finishPoly() {
  const pl = E.poly;
  if (!pl) return;
  E.poly = null;
  E.temp = {};
  if (pl.pts.length < 2) { draw(); return; }
  commit({ [pl.id]: { id: pl.id, t: 'line', mode: pl.mode, ...(pl.extra || {}), pts: pl.pts, z: pl.z } });
  E.sel = new Set([pl.id]);
  draw();
}
function cancelPoly() { E.poly = null; E.temp = {}; draw(); }
function undoPolyPoint() {
  if (!E.poly) return;
  E.poly.pts.pop();
  if (!E.poly.pts.length) { cancelPoly(); return; }
  polyHover(E.poly.pts[E.poly.pts.length - 1]);
}
function setLineMode(s, mode) {
  const pts = s.mode === 'curve' ? [s.pts[0], s.pts[s.pts.length - 1]] : s.pts;
  commit({ [s.id]: { ...s, mode, pts } });
}

// 太矢印の太さ（つまみで自由に＋よく使う太さのボタン）
function WidthControl(value, onLive, onSet) {
  return h('div', { class: 'prop width-ctl' }, PLabel('太さ'),
    h('input', {
      type: 'range', min: 12, max: 120, step: 2, value, class: 'grow',
      oninput: (e) => onLive(+e.target.value), onchange: (e) => onSet(+e.target.value),
    }),
    h('span', { class: 'small width-num' }, String(value)),
    Seg([[24, '細'], [40, '普通'], [64, '太'], [96, '特太']], value, onSet));
}
function setWidthLive(list, v) {
  for (const x of list) E.temp[x.id] = { ...E.shapes[x.id], width: v };
  draw();
}

// カーブ矢印など（スライドと同じ形の図形）の種類
const PRESET_KINDS = Object.entries(PRESET_NAMES);
function PresetToolPanel() {
  return h('div', null,
    h('div', { class: 'panel-title' }, 'カーブ矢印・アーチを置く'),
    h('p', { class: 'small' }, 'ドラッグした四角の大きさで置きます（クリックだけなら決まった大きさ）。形は Googleスライドの図形と同じです。'),
    h('div', { class: 'prop' }, PLabel('種類'), Seg(PRESET_KINDS, E.presetKind || 'curvedUpArrow', (v) => { E.presetKind = v; draw(); })));
}
function BlockToolPanel() {
  return h('div', null,
    h('div', { class: 'panel-title' }, '太矢印を引く'),
    h('p', { class: 'small' }, '始点から終点へドラッグします。太さは先に選んでおけます（引いたあとも、選んで変えられます）。'),
    WidthControl(E.blockW || 46, (v) => { E.blockW = v; draw(); }, (v) => { E.blockW = v; draw(); }));
}
function PolyPanel() {
  const n = E.poly ? E.poly.pts.length : 0;
  return h('div', null,
    h('div', { class: 'panel-title' }, { curve: '曲線を引く', carrow: '曲線矢印を引く', cblock: '太い曲線矢印を引く' }[E.tool] || '直線を引く'),
    h('p', { class: 'small' }, E.tool !== 'line'
      ? '曲げたい所を順に押していくと、点の間がなめらかにつながります。'
      : '角にしたい所を順に押していくと、点の間がまっすぐつながります（ギザギザも作れます）。'),
    h('p', { class: 'muted small tight' }, '最後の点をもう一度押すか Enter で完成、Esc でやめます。'),
    E.tool === 'cblock' ? WidthControl(E.blockW || 40, (v) => { E.blockW = v; if (E.poly) { E.poly.extra.width = v; polyHover(E.poly.pts[E.poly.pts.length - 1]); } else draw(); }, (v) => { E.blockW = v; if (E.poly) E.poly.extra.width = v; draw(); }) : null,
    n ? h('div', { class: 'panel-actions' },
      h('button', { class: 'btn small primary', disabled: n < 2, onclick: finishPoly }, `完成（${n}点）`),
      h('button', { class: 'btn small', onclick: undoPolyPoint }, '1点戻す'),
      h('button', { class: 'btn small', onclick: cancelPoly }, 'やめる')) : null);
}

// ---------- 描画 ----------
function handlesFor(s, upx) {
  const r = Math.max(7, Math.min(30, 9 / upx));
  const hs = [];
  const H1 = (kind, x, y, cls = '') => h('circle', { key: kind, 'data-h': `${kind}:${s.id}`, cx: x, cy: y, r, class: 'handle ' + cls, 'stroke-width': 2 / upx });
  const local = (x, y) => { const [a, b] = rot(x, y, s.rot || 0); return [s.x + a, s.y + b]; };
  if (s.t === 'ellipse' || s.t === 'rect' || s.t === 'image' || s.t === 'preset') {
    const hw = s.t === 'ellipse' ? s.rx : s.w / 2, hh = s.t === 'ellipse' ? s.ry : s.h / 2;
    const [rx, ry] = local(hw, hh);
    const [ox, oy] = local(0, -hh - 18 / upx - 10);
    const [tx, ty] = local(0, -hh);
    hs.push(h('line', { key: 'rl', x1: tx, y1: ty, x2: ox, y2: oy, class: 'handle-line', 'stroke-width': 1.5 / upx }));
    hs.push(H1('resize', rx, ry));
    hs.push(H1('rotate', ox, oy, 'rot'));
  } else if (s.t === 'text') {
    const lines = String(s.text || '').split('\n').length;
    const [ox, oy] = local(0, -(lines * (s.size || 24) * 0.65) - 18 / upx - 8);
    hs.push(H1('rotate', ox, oy, 'rot'));
  } else if (s.t === 'arrow') {
    hs.push(H1('p1', s.x1, s.y1));
    hs.push(H1('p2', s.x2, s.y2));
  } else if (s.t === 'person') {
    const rr = (s.r || 20) + 4;
    hs.push(H1('resize', s.x + rr * 0.72, s.y + rr * 0.72));
  } else if (s.t === 'line' && s.mode !== 'free' && s.mode !== 'curve') {
    s.pts.forEach((q, i) => hs.push(H1('pt' + i, q[0], q[1])));
  } else if (s.t === 'line' && s.mode === 'curve') {
    const p = s.pts;
    if (p.length === 4) {
      hs.push(h('line', { key: 'g1', x1: p[0][0], y1: p[0][1], x2: p[1][0], y2: p[1][1], class: 'handle-line', 'stroke-width': 1.5 / upx }));
      hs.push(h('line', { key: 'g2', x1: p[3][0], y1: p[3][1], x2: p[2][0], y2: p[2][1], class: 'handle-line', 'stroke-width': 1.5 / upx }));
      hs.push(H1('pt1', p[1][0], p[1][1], 'rot'));
      hs.push(H1('pt2', p[2][0], p[2][1], 'rot'));
    }
    hs.push(H1('pt0', p[0][0], p[0][1]));
    hs.push(H1('pt' + (p.length - 1), p[p.length - 1][0], p[p.length - 1][1]));
  } else if (s.t === 'blob' || s.t === 'line') {
    let mx = -Infinity, my = -Infinity;
    for (const q of s.pts) { if (q[0] + q[1] > mx + my) { mx = q[0]; my = q[1]; } }
    hs.push(H1('resize', mx, my));
  }
  return hs;
}

const ICONS = {
  select: () => h('path', { d: 'M6 3l0 16 4.2-4.1 2.9 6.3 2.4-1.1-2.9-6.2 5.9 0z', fill: 'currentColor' }),
  pan: () => h('path', { d: 'M12 2l3 3h-2v5h5V8l3 3-3 3v-2h-5v5h2l-3 3-3-3h2v-5H6v2l-3-3 3-3v2h5V5H9z', fill: 'currentColor' }),
  person: () => [h('circle', { cx: 12, cy: 12, r: 8, fill: 'none', stroke: '#e60012', 'stroke-width': 1.6 }), h('text', { x: 12, y: 16, 'text-anchor': 'middle', 'font-size': 11, 'font-weight': 700, fill: '#e60012' }, '1')],
  role: () => [h('circle', { cx: 12, cy: 12, r: 8.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 }), h('text', { x: 12, y: 16, 'text-anchor': 'middle', 'font-size': 10.5, 'font-weight': 700, fill: 'currentColor' }, '役')],
  ellipse: () => h('ellipse', { cx: 12, cy: 12, rx: 9.5, ry: 6, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
  rect: () => h('rect', { x: 3, y: 6, width: 18, height: 12, rx: 3, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
  blob: () => h('path', { d: 'M4 13c0-5 5-8 9-6s7 1 7 5-4 3-6 5-10 2-10-4z', fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
  arrow: () => [h('line', { x1: 3, y1: 17, x2: 18, y2: 7, stroke: 'currentColor', 'stroke-width': 2 }), h('path', { d: 'M21 5l-7.5 0.6 4.4 5.6z', fill: 'currentColor' })],
  block: () => h('path', { d: 'M2 9h11V5l8 7-8 7v-4H2z', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linejoin': 'round' }),
  line: () => h('line', { x1: 3, y1: 19, x2: 21, y2: 5, stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
  curve: () => [h('path', { d: 'M3 19C6 5 16 21 21 5', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round' })],
  carrow: () => [h('path', { d: 'M3 19C5 8 13 5 18 7', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round' }), h('path', { d: 'M21 8.5l-6.5 2.6 1.2-7z', fill: 'currentColor' })],
  preset: () => h('path', { d: 'M4 4c0 9 3 15 7 15s6-6 6.5-11H14l5-5 4.5 5h-3c-.5 7-4 13.5-9.5 13.5S4 13 4 4z', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linejoin': 'round', transform: 'translate(-1.5 0)' }),
  cblock: () => h('path', { d: 'M3 20C3 11 8 7 14 7V3.5l7 6-7 6V11c-4 0-7 3-7 9z', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.7, 'stroke-linejoin': 'round' }),
  freeline: () => h('path', { d: 'M3 15c3-6 5 4 8-2s4-6 6-2 3 3 4 0', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
  text: () => h('text', { x: 12, y: 17.5, 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 700, fill: 'currentColor' }, 'あ'),
};
const TOOLS = [
  ['select', '選択'], ['person', 'メンバーで置く'], ['role', 'キャラクターで置く'], ['ellipse', '楕円'], ['rect', '四角'], ['blob', '手書き囲み'],
  ['line', '直線'], ['curve', '曲線'], ['freeline', '手書き線'], ['arrow', '矢印'], ['carrow', '曲線矢印'], ['block', '太矢印'], ['cblock', '太い曲線矢印'], ['preset', 'カーブ矢印'], ['text', '文字'], ['pan', 'スクロール'],
];
const TOOL_LABEL = Object.fromEntries(TOOLS);
// 線・矢印は、それぞれ1つのボタンにまとめ、押すとプルダウンで選ぶ
const GROUPS = [
  { id: 'lines', label: '線', tools: ['line', 'curve', 'freeline'] },
  { id: 'arrows', label: '矢印', tools: ['arrow', 'carrow', 'block', 'cblock', 'preset'] },
];
const groupOf = (t) => GROUPS.find((g) => g.tools.includes(t)) || null;
// 道具バーの並び。数字キー（1〜9・0）で切り替える。まとめたボタンは、数字キーでプルダウンが開き、続けて数字で選ぶ
const BAR = ['select', 'person', 'role', 'ellipse', 'rect', 'blob', GROUPS[0], GROUPS[1], 'text', 'pan'];
const barKey = (i) => String((i + 1) % 10);
function useTool(t) {
  E.groupMenu = null;
  if (E.poly) finishPoly();
  E.tool = t;
  const g = groupOf(t);
  if (g) E.groupTool = { ...(E.groupTool || {}), [g.id]: t };
  if (t === 'person') E.personRid = null;
  if (t === 'role') { E.personCid = null; if (!E.personRid) E.personRid = nextRid(merged()); }
  if (t !== 'select') E.sel = new Set();
  draw();
}
function openGroupMenu(g, el) {
  const btn = el || document.querySelector(`.ed-tools .tool-group[data-group="${g.id}"]`);
  if (!btn) return;
  const r = btn.getBoundingClientRect();
  E.groupMenu = g.id;
  openContextMenu(r.left, r.bottom + 4, g.tools.map((t, i) => ({ label: TOOL_LABEL[t], kbd: String(i + 1), checked: E.tool === t, onclick: () => useTool(t) })), draw, { hi: TOOL_LABEL[E.tool] || null });
}
function toolKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey || !/^Digit[0-9]$|^Numpad[0-9]$/.test(e.code || '')) return false;
  const k = e.code.slice(-1);
  const g = E.groupMenu && menuOpen() ? GROUPS.find((x) => x.id === E.groupMenu) : null;
  if (g) {
    const t = g.tools[Number(k) - 1];
    if (t) { e.preventDefault(); closeMenus(); useTool(t); }
    return true;
  }
  const slot = BAR.find((x, i) => barKey(i) === k);
  if (!slot) return false;
  e.preventDefault();
  if (typeof slot === 'object') openGroupMenu(slot); else useTool(slot);
  return true;
}
const HINTS = {
  select: '図形をドラッグで移動。空いている所をドラッグすると範囲選択。図形や人をダブルクリック（ダブルタップ）すると名前や役名を書けます。',
  person: '舞台をタップすると、右の一覧で選んだ番号の人を置きます。続けてタップすると次の番号になります。',
  role: '舞台をタップすると、右の一覧で選んだ役（キャラクター）の人を置きます。役者が決まっていなくても置けます。',
  ellipse: 'ドラッグして楕円を描きます（タップだけなら標準の大きさ）。',
  rect: 'ドラッグして四角を描きます。あとで回転もできます。',
  blob: '指やマウスで囲みたい形をなぞってください。自動で閉じた線になります。',
  line: '点を順に押して直線（折れ線）を引きます。',
  curve: '点を順に押すと、間がなめらかにつながった曲線になります。',
  carrow: '点を順に押すと、なめらかな曲線の矢印になります。最後に押した点が矢印の先です。',
  cblock: '点を順に押すと、白抜きの太い曲線の矢印になります。最後に押した点が矢印の先です。',
  freeline: '指やマウスでなぞった形の線を引きます（閉じません）。',
  arrow: '始点から終点へドラッグします。',
  block: '始点から終点へドラッグすると白抜きの太い矢印になります。',
  text: '文字を置きたい場所をタップし、右の欄で文字を入力します。',
  pan: '拡大中に図を指で動かして見たい所へ移動できます。',
};

function Seg(options, value, onPick) {
  return h('div', { class: 'seg' }, options.map(([v, label]) => h('button', {
    key: String(v), class: 'seg-btn' + (value === v ? ' on' : ''), onclick: () => onPick(v),
  }, label)));
}

function RulesNote() {
  const rules = S.d.work && S.d.work.labelRules;
  if (!rules) return null;
  return h('details', { class: 'rules' }, h('summary', null, 'キャラクターの表記のルール'), h('div', { class: 'rules-body small' }, rules));
}

function PersonPanel(shapes) {
  const ix = idx();
  const placed = placedCids(shapes, ix);
  const nextUp = E.personCid != null ? E.personCid : nextCid(shapes);
  const nm = nextUp ? ix.byId[nextUp] : null;
  return h('div', null,
    h('div', { class: 'panel-title' }, '次に置く：', h('b', null, nm ? nm.no : '番号なし'), nm ? ` ${nm.name}` : ''),
    h('div', { class: 'prop' }, PLabel('塗り'), Seg([['white', '白'], ['gray', '灰'], ['black', '黒']], E.personFill, (v) => { E.personFill = v; draw(); })),
    h('div', { class: 'prop' }, PLabel('黒い円', '黒い円で囲むのは、役や人として扱うとき・一人ひとりとして見るときです。ふだんの立ち位置は赤の丸付き数字だけにします。'), Seg([[false, 'なし'], [true, 'あり']], E.personRing, (v) => { E.personRing = v; draw(); })),
    Sec(h('span', null, 'メンバー', Tip(E.swap ? '線を引いた名前は配置済みです。選んでタップすると、その人をタップした場所へ動かします。' : '線を引いた名前は配置済みです。選んでタップすると、同じ人をもう1人置きます（動かしたいときは「同じ人と入れ替える」をオンに）。'))),
    onStage(ix).length ? h('div', { class: 'chips' }, onStage(ix).map((m) => h('button', {
      key: 'c' + m.id, class: 'chip' + (placed.has(m.id) ? ' placed' : '') + (m.id === nextUp ? ' next' : ''),
      title: roleText(m) + (placed.has(m.id) ? (E.swap ? '（配置済み：タップした場所へ移動します）' : '（配置済み：もう1人置きます）') : ''), onclick: () => { E.personCid = m.id; E.personRid = null; draw(); },
    }, h('b', null, m.no), ' ', m.name, rolesOf(m).some((r) => r.label) ? h('small', null, ' ' + rolesOf(m).map((r) => r.label).filter(Boolean).join('・')) : null))) : h('p', { class: 'muted small' }, 'メンバー一覧が空です。ライブラリーページの「メンバー一覧」で入力すると番号を選べます。'),
    h('div', { class: 'panel-actions' },
      h('button', { class: 'btn tiny', onclick: () => { E.personCid = ''; E.personRid = null; draw(); } }, '番号なしの人'),
      h('button', { class: 'btn tiny', onclick: lineUpRest }, '未配置の全員を並べる')),
    RulesNote());
}

// キャラクター（役）で置く：役の一覧から選んで置く
function RolePanel(shapes) {
  const ix = idx();
  const nextRole = E.personRid ? ix.roleById[E.personRid] : null;
  const nextA = nextRole ? ix.byRid[nextRole.id] : null;
  return h('div', null,
    nextRole
      ? h('div', { class: 'panel-title' }, '次に置く：役 ', h('b', null, nextRole.name || nextRole.label), nextA ? `（${nextA.c.no} ${nextA.c.name}）` : '（役者未定）')
      : h('div', { class: 'panel-title' }, ix.roles.length ? '役をすべて配置しました' : '役の一覧が空です'),
    h('div', { class: 'prop' }, PLabel('塗り'), Seg([['white', '白'], ['gray', '灰'], ['black', '黒']], E.personFill, (v) => { E.personFill = v; draw(); })),
    ix.roles.length ? RoleChips(shapes, ix) : h('p', { class: 'muted small' }, 'メンバー一覧のページで役（キャラクター）を入れると、ここから置けます。'),
    RulesNote());
}

// 役の一覧から置く（役者が決まっていなくても置ける。役が決まると、その人の番号で表示される）
function RoleChips(shapes, ix) {
  if (!ix.roles.length) return h('div', { class: 'role-chips-empty' });
  return h('div', { class: 'role-chips' },
    Sec(h('span', null, '役（キャラクター）', Tip('役で置いた人は、いつも役名と黒い円が出ます。メンバー一覧でその役を付けると、自動でその人の番号になります。'))),
    h('div', { class: 'chips' }, ix.roles.map((r) => {
      const a = ix.byRid[r.id];
      const placed = !!findPersonOfRole(shapes, ix, r.id);
      return h('button', {
        key: 'r' + r.id, class: 'chip role-chip' + (placed ? ' placed' : '') + (E.personRid === r.id ? ' next' : ''),
        title: (a ? `${a.c.no} ${a.c.name}` : '役者未定') + (placed ? (E.swap ? '（配置済み：タップした場所へ移動します）' : '（配置済み：もう1人置きます）') : ''),
        onclick: () => { E.personRid = r.id; draw(); },
      }, r.name || r.label, h('small', null, a ? ' ' + a.c.no : ' 未定'));
    })));
}

function FilterBar() {
  return h('div', { class: 'prop filter-bar' }, PLabel('選べるもの'),
    Seg([['all', 'すべて'], ['shapes', '図形'], ['cast', 'メンバー']], E.filter, (v) => {
      E.filter = v;
      E.sel = new Set([...E.sel].filter((id) => passes(E.shapes[id])));
      draw();
    }));
}

function HeightArrow(upx) {
  const hm = E.hmode;
  const r = Math.max(9, Math.min(30, 12 / upx));
  const L = Math.hypot(hm.x2 - hm.x1, hm.y2 - hm.y1) || 1;
  const ux = (hm.x2 - hm.x1) / L, uy = (hm.y2 - hm.y1) / L;
  const hs = 34;
  const bx = hm.x2 - ux * hs, by = hm.y2 - uy * hs;
  const head = `${hm.x2},${hm.y2} ${bx - uy * 18},${by + ux * 18} ${bx + uy * 18},${by - ux * 18}`;
  return h('g', { class: 'harrow' },
    h('line', { x1: hm.x1, y1: hm.y1, x2: bx, y2: by, stroke: '#2563eb', 'stroke-width': 7, 'stroke-linecap': 'round', opacity: 0.85, 'pointer-events': 'none' }),
    h('polygon', { points: head, fill: '#2563eb', opacity: 0.85, 'pointer-events': 'none' }),
    h('circle', { 'data-h': 'hp1', cx: hm.x1, cy: hm.y1, r, class: 'handle', 'stroke-width': 2 / upx }),
    h('circle', { 'data-h': 'hp2', cx: hm.x2, cy: hm.y2, r, class: 'handle', 'stroke-width': 2 / upx }),
    h('text', { x: hm.x1 - ux * (r + 16), y: hm.y1 - uy * (r + 16), 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: '#2563eb', 'font-size': 22, 'font-weight': 700, 'pointer-events': 'none' }, '低'),
    h('text', { x: hm.x2 + ux * (r + 16), y: hm.y2 + uy * (r + 16), 'text-anchor': 'middle', 'dominant-baseline': 'central', fill: '#2563eb', 'font-size': 22, 'font-weight': 700, 'pointer-events': 'none' }, '高'));
}

function HeightPanel() {
  return h('div', null,
    h('div', { class: 'panel-title' }, '身長順に入れ替え'),
    h('p', { class: 'small' }, '青い矢印の両端（○）をドラッグして向きを決めてください。矢印の根元「低」から先「高」に向かって、番号の小さい人（身長の低い人）から順に並びます。'),
    h('p', { class: 'muted small' }, `対象：${E.hmode.ids.length}人。立ち位置は変わらず、番号だけが入れ替わります。`),
    h('div', { class: 'panel-actions' },
      h('button', { class: 'btn small primary', onclick: applyHeight }, 'この並びで決定'),
      h('button', { class: 'btn small', onclick: cancelHeight }, 'やめる')));
}

function setRoleVis(cid, i, v) {
  const key = roleKey(cid, i);
  const before = { [key]: E.roleVis[key] };
  E.roleVis = { ...E.roleVis, [key]: v };
  db.update(path(), { ['roleVis.' + key]: v });
  propRoleVis(before, { [key]: v });
  draw();
}
// キャラ名の表示も、あとの図に反映する（あとの図でも同じ設定のままなら）
function propRoleVis(before, after) {
  if (!E.propagate) return;
  const seq = diagramSequence();
  const i = seq.indexOf(E.id);
  if (i < 0) return;
  const keys = new Set(Object.keys(after));
  for (const gid of seq.slice(i + 1)) {
    const g = (S.d.diagrams || []).find((x) => x.id === gid);
    if (!g) continue;
    const rv = g.roleVis || {};
    const patch = {};
    for (const k of [...keys]) {
      const cur = rv[k] === undefined ? null : rv[k], was = before[k] === undefined ? null : before[k];
      if (cur !== was) { keys.delete(k); continue; }
      patch['roleVis.' + k] = after[k] == null ? DEL : after[k];
    }
    if (!Object.keys(patch).length) break;
    db.update(P.doc(E.w, 'diagrams', gid), patch);
  }
}

// 役ごとに、図へ役名（キャラクターの表記）を出すかどうか
// この図でのその人の役名の表示（黒い円の有無。役で置いた人は、その役を決めていなければ表示）
function visOf(cid, i, shape) {
  const ix = idx();
  // 選んでいる人があればその人で。なければ、その人の黒い円の人を先に見る（図に出ている名前と合わせる）
  const all = Object.values(merged()).filter((x) => isPerson(x) && (personCast(x, ix) || {}).id === cid);
  const sh = shape || all.find((x) => x.ring) || all[0];
  const pr = sh && personRole(sh, ix);
  return roleVisible(E.roleVis, cid, i, !!(sh && sh.ring), !!(pr && pr.i === i));
}
// 説明書きの位置を自動に戻す
function resetLabelPos(id, kind) {
  const sh = { ...E.shapes[id] };
  if (!sh) return;
  delete sh[kind === 'role' ? 'labelOff' : 'nameOff'];
  commit({ [id]: sh });
}
// 選んだ人たちの役名を、まとめて表示・非表示にする（auto：黒い円に合わせる）
function setRolesMany(members, v) {
  const patch = {};
  const before = {}, after = {};
  for (const m of members) rolesOf(m).forEach((r, i) => {
    if (!r.label) return;
    const key = roleKey(m.id, i);
    before[key] = E.roleVis[key]; after[key] = v === 'auto' ? null : v;
    patch['roleVis.' + key] = v === 'auto' ? DEL : v;
    if (v === 'auto') { const n = { ...E.roleVis }; delete n[key]; E.roleVis = n; } else E.roleVis = { ...E.roleVis, [key]: v };
  });
  if (Object.keys(patch).length) { db.update(path(), patch); propRoleVis(before, after); }
  draw();
}
function RoleToggles(members, title) {
  const rows = [];
  for (const m of members) {
    rolesOf(m).forEach((r, i) => {
      if (!r.label) return;
      const on = visOf(m.id, i);
      rows.push(h('div', { key: m.id + i, class: 'role-row' },
        h('span', { class: 'role-name' }, members.length > 1 ? h('b', null, m.no + ' ') : null, r.name || '（役名なし）', h('small', null, '　' + r.label)),
        Seg([[true, '表示'], [false, '隠す']], on, (v) => setRoleVis(m.id, i, v))));
    });
  }
  if (!rows.length) {
    return members.length === 1 ? h('p', { class: 'muted small' }, '役名を出すには、メンバー一覧で「キャラクターの表記」を入力してください。') : null;
  }
  return h('div', { class: 'role-box' }, h('div', { class: 'role-box-title' }, title || '役名の表示'), rows);
}

function AllRoles() {
  const ix = idx();
  const ids = placedCids(E.shapes, ix);
  // 黒い円の人だけ（黒い円のない人には役名を出さない）
  const ringed = new Set(Object.values(E.shapes).filter((s) => s && s.t === 'person' && s.ring && !personRole(s, ix)).map((s) => (personCast(s, ix) || {}).id));
  const members = onStage(ix).filter((c) => ids.has(c.id) && ringed.has(c.id) && rolesOf(c).some((r) => r.label));
  if (!members.length) return null;
  return h('details', { class: 'role-all' },
    h('summary', null, `役名の表示（${members.length}人）`),
    RoleToggles(members, ' '));
}

// 人 → 名前つきの円（楕円の図形）。名前は、書き添えの文字かキャラ名
function personsToShapes(persons) {
  const ix = idx();
  const ch = {};
  for (const p of persons) {
    const c = personCast(p, ix);
    const pr = personRole(p, ix);
    const name = (pr ? '' : (p.sceneRole || p.label || '').trim()) || (pr ? roleShort(pr.role, pr.c && pr.c.roles[pr.i]) : '') || (c ? (rolesOf(c)[0] && (rolesOf(c)[0].label || rolesOf(c)[0].name)) || c.name || '' : '') || '';
    const r = (p.r || 20) + 4;
    const n = { id: p.id, t: 'ellipse', x: p.x, y: p.y, rx: r, ry: r, rot: 0, z: zFor('ellipse') };
    if (name) { n.name = name; n.showName = true; }
    if (p.fill === 'gray') n.fill = 'gray';
    if (p.fill === 'black') n.fill = 'dark';
    ch[p.id] = n;
  }
  commit(ch);
  toast(persons.length > 1 ? `${persons.length}人を図形にしました` : '図形にしました');
}

function textsToNames(texts) {
  const ch = {};
  const all = Object.values(E.shapes);
  const groups = new Map();
  for (const t of texts) {
    const r = textInRegion(t, all);
    if (!r) continue;
    if (!groups.has(r.id)) groups.set(r.id, []);
    groups.get(r.id).push(t);
  }
  for (const [rid, ts] of groups) {
    ts.sort((a, b) => a.y - b.y || a.x - b.x);
    const r = E.shapes[rid];
    ch[rid] = { ...r, name: ts.map((t) => String(t.text).replace(/\n/g, '')).join(''), showName: true };
    for (const t of ts) ch[t.id] = null;
  }
  commit(ch);
  toast('図形の名前にしました');
}
// 右の欄の部品：まとまりの見出し、項目名（折り返さない）、説明の「？」（押すと開く。マウスを乗せても出る）
function Sec(title) { return h('div', { class: 'psec-title' }, title); }
function Tip(text) {
  if (!text) return null;
  return h('details', { class: 'ptip' }, h('summary', { title: text, 'aria-label': '説明' }, '?'), h('div', { class: 'ptip-body' }, text));
}
function PLabel(label, tip) { return h('span', { class: 'plabel' }, label, Tip(tip)); }

function SelPanel() {
  const list = selectedShapes();
  if (!list.length) {
    return h('div', null,
      E.tool === 'select' ? FilterBar() : null,
      h('p', { class: 'muted small' }, HINTS[E.tool]),
      h('ul', { class: 'tips small muted' },
        h('li', null, '複数を選ぶ：空いている所をドラッグ、または「複数選択」をオン'),
        h('li', null, 'パソコン：Ctrl+Z 元に戻す / Ctrl+D 複製 / Delete 削除 / 矢印キー 微調整')),
      AllRoles(),
      TraceSection(),
      h('div', { class: 'panel-actions' },
        Object.keys(E.shapes).length ? h('button', { class: 'btn tiny', onclick: () => { E.sel = new Set(Object.values(E.shapes).filter(passes).map((x) => x.id)); draw(); } }, E.filter === 'cast' ? 'メンバーをすべて選択' : E.filter === 'shapes' ? '図形をすべて選択' : 'すべて選択') : null,
        clipboard.length ? h('button', { class: 'btn tiny', onclick: paste }, `貼り付け（${clipboard.length}個）`) : null));
  }
  const one = list.length === 1 ? list[0] : null;
  const persons = list.filter((s) => s.t === 'person');
  const regions = list.filter(isRegion);
  const fillables = list.filter(isFillable);
  const parts = [];
  parts.push(FilterBar());
  parts.push(h('div', { class: 'panel-title' }, one ? ({ person: '人', ellipse: '楕円', rect: '四角', blob: '囲み', line: '線', arrow: '矢印', preset: PRESET_NAMES[one.preset] || '図形', text: '文字' })[one.t] : `${list.length}個を選択中`));
  if (one && one.t === 'person') {
    const ix = idx();
    const m = personCast(one, ix);
    const pr = personRole(one, ix);
    // オーディション役の人（メンバーで置いて、役はほぼ確定）：役は見せるだけ。この図の役・書き添えは出さない
    // オーディション役の人（メンバーで置いて、役はほぼ確定）：役で置いた人と同じ欄で、役者は見せるだけ
    // 黒い円のない人（メンバー・番号なし）は立ち位置だけなので、番号と名前だけ（役・役者の欄は出さない）
    const asRole = !!pr || !!one.ring;
    const audRole = pr ? (pr.role.aud ? pr.role : null) : m && asRole ? rolesOf(m).map((r) => roleLink(r, ix.allRoles)).find((r) => r && r.aud) : null;
    const audActor = audRole ? (pr ? pr.c : m) : null;
    // オーディション役の人の「役なし」＝この図ではその役名を出さない（キャラ名を隠すのと同じ）
    const audI = audRole && !pr ? rolesOf(m).findIndex((r) => (roleLink(r, ix.allRoles) || {}).id === audRole.id) : -1;
    const audOn = !!audRole && (!!pr || visOf(m.id, audI, one));
    const audPick = (v) => {
      if (v === audRole.id) { if (!pr && !audOn) setRoleVis(m.id, audI, true); return; }
      if (v === '') {
        if (!pr) { setRoleVis(m.id, audI, false); return; }
        if (pr.c) { const a = ix.byRid[audRole.id]; setPersonNo(one, pr.c.no); setRoleVis(pr.c.id, a ? a.i : 0, false); return; }
      }
      choosePersonRole(one, v);
    };
    // だれか：番号と名前・役を1行で
    parts.push(Sec('だれ'));
    if (!pr && !audOn) parts.push(h('div', { class: 'prop' }, PLabel('番号', '番号か名前（あだ名）で選べます。' + (E.swap ? 'ほかの人と同じ番号にすると、2人の番号を入れ替えます（上の「同じ人と入れ替える」がオン）。' : 'ほかの人と同じ番号にしても入れ替えません（同じ人が2人になります）。入れ替えたいときは、上の「同じ人と入れ替える」をオンに。')),
      h('input', {
        key: 'no-' + one.id + '-' + personNo(one, ix), value: personNo(one, ix), class: 'num-in', 'aria-label': '番号か名前', list: 'who-list', placeholder: '番号・名前',
        onfocus: (e) => e.target.select(),
        onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
        onchange: (e) => setPersonNo(one, e.target.value),
      }),
      h('datalist', { id: 'who-list' }, onStage(ix).map((c) => h('option', { key: c.id, value: `${c.no} ${c.name || ''}`.trim() }))),
      m ? h('span', { class: 'who-name' }, m.name || '名前なし') : h('span', { class: 'muted small' }, '番号なし')));
    if (audRole) {
      parts.push(h('div', { class: 'prop' }, PLabel('役', 'オーディションで決まった役です。「役なし」にすると、この図ではその役名を出しません（背景・別の場面の人など）。ほかの役を選ぶと、その役の人に変わります。'),
        Select({ redraw: draw, value: audOn ? audRole.id : '', onchange: (e) => audPick(e.target.value) },
          h('option', { value: '' }, '役なし'),
          ix.allRoles.map((r) => h('option', { key: r.id, value: r.id }, (r.name || r.label) + (ix.byRid[r.id] ? '' : '（未定）'))))));
      if (audOn) parts.push(h('div', { class: 'prop' }, PLabel('役者', 'オーディションで決まった役者です。ここでは替えられません（替えるときはメンバー一覧で）。'),
        h('span', { class: 'who-name' }, audActor ? `${audActor.no} ${audActor.name || '名前なし'}` : '未定')));
    } else if (asRole && (ix.allRoles.length || one.rid)) {
      parts.push(h('div', { class: 'prop' }, PLabel('役', '役の一覧の役で置くと、役名と黒い円がいつも出ます。役者が決まると、その人の番号になります。オーディション役を選ぶと、その役者で置きます。'),
        Select({ redraw: draw, value: one.rid && !one.cid ? one.rid : '', onchange: (e) => choosePersonRole(one, e.target.value) },
          h('option', { value: '' }, m && !pr ? '役なし・別の役' : '（役で置かない）'),
          ix.allRoles.map((r) => h('option', { key: r.id, value: r.id }, (r.name || r.label) + (ix.byRid[r.id] ? '' : '（未定）'))))));
      // 役者をここで替える（すべての図とメンバー一覧に反映）
      if (pr) {
        parts.push(h('div', { class: 'prop' }, PLabel('役者', '役者を替えると、この役で置いたすべての図の人とメンバー一覧が一緒に変わります（図の「元に戻す」では戻りません）。'),
          Select({ redraw: draw, value: pr.c ? pr.c.id : '', onchange: (e) => setActor(pr.role, e.target.value) },
            h('option', { value: '' }, '未定'),
            onStage(ix).map((c) => h('option', { key: c.id, value: c.id }, `${c.no} ${c.name || '名前なし'}`)))));
      }
    }
    // この図だけの役名（メンバーで置いた人。役の一覧・メンバー一覧には載らない）
    if (m && !pr && !audRole && one.ring) {
      parts.push(h('div', { class: 'prop' }, PLabel('この図の役', 'その場面にしか出ないモブなどに。入れると、メンバー一覧の役名の代わりにこの役名が出ます。役の一覧・メンバー一覧には載りません。'),
        h('input', {
          key: 'sr-' + one.id, value: one.sceneRole || '', placeholder: '例：村人（この図だけ）', class: 'grow', 'aria-label': 'この図の役',
          oninput: (e) => { E.temp[one.id] = { ...one, sceneRole: e.target.value }; draw(); },
          onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
          onchange: (e) => { const v = e.target.value.trim(); const n = { ...E.shapes[one.id] }; if (v) n.sceneRole = v; else delete n.sceneRole; commit({ [one.id]: n }); },
        })));
    }
    if (!pr && !audRole && (!m || one.ring)) parts.push(h('div', { class: 'prop' }, PLabel(m ? '書き添え' : '役名', m ? '役名の横に足す文字です。' : '番号なしの人の横に出す名前です。'),
      h('input', {
        key: 'lb-' + one.id, value: one.label || '', placeholder: m ? '役名の横に足す文字' : '例：村人、兵士', class: 'grow', 'aria-label': m ? '書き添え' : '役名',
        oninput: (e) => { E.temp[one.id] = { ...one, label: e.target.value }; draw(); },
        onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
        onchange: (e) => commit({ [one.id]: { ...E.shapes[one.id], label: e.target.value.trim() } }),
      })));
  }
  if (persons.length) {
    const ixp = idx();
    const allRole = persons.every((x) => personRole(x, ixp)); // 役で置いた人だけ（黒い円・キャラ名はいつも出る）
    parts.push(Sec(one ? '見た目' : `見た目（${persons.length}人）`));
    const f = persons.every((s) => s.fill === persons[0].fill) ? persons[0].fill : null;
    parts.push(h('div', { class: 'prop' }, PLabel('塗り'), Seg([['white', '白'], ['gray', '灰'], ['black', '黒']], f || 'white', (v) => setProps({ fill: v }, (s) => s.t === 'person'))));
    const r = persons.every((s) => (s.r || 20) === (persons[0].r || 20)) ? persons[0].r || 20 : null;
    parts.push(h('div', { class: 'prop' }, PLabel('大きさ'), Seg([[15, '小'], [20, '中'], [27, '大']], r, (v) => setProps({ r: v }, (s) => s.t === 'person'))));
    if (!allRole) {
      const ring = persons.every((s) => !!s.ring === !!persons[0].ring) ? !!persons[0].ring : null;
      parts.push(h('div', { class: 'prop' }, PLabel('黒い円', '黒い円で囲むのは、役や人として扱うとき・一人ひとりとして見るときです。ふだんの立ち位置は赤の丸付き数字だけにします。「あり」にすると、キャラ名・この図の役・書き添えを付けられます。役で置いた人は、いつも黒い円です。'), Seg([[false, 'なし'], [true, 'あり']], ring, (v) => setProps({ ring: v }, (s) => s.t === 'person'))));
    }
    const ol = persons.every((s) => (s.outline || 'circle') === (persons[0].outline || 'circle')) ? persons[0].outline || 'circle' : null;
    // 囲みの形は黒い円のある人だけ（役で置いた人はいつも黒い円）
    if (persons.some((s) => s.ring || personRole(s, ixp))) parts.push(h('div', { class: 'prop' }, PLabel('囲みの形'), Seg([['circle', '丸'], ['square', '四角'], ['tri', '三角']], ol, (v) => setProps(v === 'circle' ? { outline: 'circle' } : { outline: v, ring: true }, (s) => s.t === 'person'))));
    {
      const ms0 = persons.filter((x) => !personRole(x, ixp) && x.ring).map((x) => personCast(x, ixp)).filter((m) => m && rolesOf(m).some((r) => r.label));
      // オーディション役の人は「役」（役のまま／役なし）で切り替える。1人のときは上の「役」の欄で
      const isAud = (m) => rolesOf(m).some((r) => (roleLink(r, ixp.allRoles) || {}).aud);
      const msAud = ms0.filter(isAud);
      const ms = ms0.filter((m) => !isAud(m));
      if (msAud.length && !one) {
        const shOfA = (m) => persons.find((x) => x.ring && (personCast(x, ixp) || {}).id === m.id);
        const st = msAud.flatMap((m) => rolesOf(m).map((r, i) => (r.label ? visOf(m.id, i, shOfA(m)) : null)).filter((x) => x !== null));
        const curA = st.every((x) => x) ? true : st.every((x) => !x) ? false : null;
        parts.push(h('div', { class: 'prop' }, PLabel('役', `オーディション役の${msAud.length}人を、まとめて「役なし」（この図では役名を出さない）にできます。`),
          Seg([[true, '役のまま'], [false, '役なし']], curA, (v) => setRolesMany(msAud, v))));
      }
      if (ms.length) {
        const shOf = (m) => persons.find((x) => x.ring && (personCast(x, ixp) || {}).id === m.id);
        const states = ms.flatMap((m) => rolesOf(m).map((r, i) => (r.label ? visOf(m.id, i, shOf(m)) : null)).filter((x) => x !== null));
        const cur = states.every((x) => x) ? true : states.every((x) => !x) ? false : null;
        parts.push(h('div', { class: 'prop' }, PLabel('キャラ名', `黒い円の${ms.length > 1 ? ms.length + '人' : '人'}のキャラ名を切り替えます。黒い円のない人には出ません。役で置いた人は、いつも表示します。`),
          Seg([[true, '表示'], [false, '隠す']], cur, (v) => setRolesMany(ms, v))));
      }
    }
    parts.push(Sec('動かす'));
    parts.push(h('div', { class: 'panel-actions' },
      h('button', { class: 'btn small', title: '選んだ人を、近いほうの袖（上手・下手）へ動かします', onclick: exitPersons }, `はける（${persons.length}人）`),
      h('button', { class: 'btn small', title: '左右の袖にいる人を、番号順に2人ずつ上から並べます', onclick: () => alignWings() }, '袖を整列')));
    const movable = selectedPersons();
    if (movable.length >= 2) {
      const hasPrev = !!previousShapes(E.id);
      parts.push(h('div', { class: 'fill-box' },
        h('div', { class: 'role-box-title' }, `メンバーの自動入れ替え（${movable.length}人）`, Tip(hasPrev
          ? '立ち位置はそのままで番号を入れ替えます。最小ストレッチは、ひとつ前の図（トラックの最初の図なら、前のトラックの最後の図）からの移動がいちばん少なくなる並びにします。'
          : '立ち位置はそのままで番号を入れ替えます。最小ストレッチは、ひとつ前の図があるときに使えます。')),
        h('div', { class: 'panel-actions tight-top' },
          h('button', { class: 'btn small', onclick: startHeight }, '身長順'),
          h('button', { class: 'btn small', disabled: !hasPrev, onclick: reassignStretch }, '最小ストレッチ'))));
    }
  }
  if (list.some((x) => Array.isArray(x.labelOff) || Array.isArray(x.nameOff))) {
    parts.push(h('div', { class: 'panel-actions' }, h('button', {
      class: 'btn small', onclick: () => {
        const ch = {};
        for (const x of list) if (Array.isArray(x.labelOff) || Array.isArray(x.nameOff)) { const n = { ...E.shapes[x.id] }; delete n.labelOff; delete n.nameOff; ch[x.id] = n; }
        commit(ch);
      },
    }, '名前・キャラ名の位置を自動に戻す')));
  }
  if (one && canName(one)) {
    parts.push(Sec('名前'));
    parts.push(h('label', { class: 'prop' },
      h('input', {
        'aria-label': '名前',
        key: 'nm-' + one.id, value: one.name || '', placeholder: one.t === 'line' || one.t === 'arrow' ? '例：花道、行列' : '例：森、台座、太陽', class: 'grow',
        oninput: (e) => { E.temp[one.id] = { ...one, name: e.target.value }; draw(); },
        onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
        onchange: (e) => commit({ [one.id]: { ...E.shapes[one.id], name: e.target.value.trim() } }),
      })));
  }
  const named = list.filter(canName);
  if (named.some((x) => x.name)) {
    const shown = named.every((x) => x.showName !== false);
    parts.push(h('div', { class: 'prop' }, PLabel('表示'), Seg([[true, '表示'], [false, '隠す']], shown, (v) => setProps({ showName: v }, (x) => canName(x)))));
  }
  if (fillables.length) {
    const ix = idx();
    const restN = onStage(ix).filter((c) => !placedCids(merged(), ix).has(c.id)).length;
    const hasPrev = !!previousShapes(E.id);
    const fmode = E.fillMode || (hasPrev ? 'stretch' : 'random');
    const where = fillables.every((x) => x.t === 'line') ? '線に沿って' : '図形の中へ';
    parts.push(Sec('人を入れる'));
    parts.push(h('div', { class: 'fill-box' },
      h('div', { class: 'fill-row' },
        h('button', { class: 'btn small primary', disabled: !restN, onclick: () => fillRegions(fillables) }, '残りの人で埋める'),
        h('label', { class: 'fill-n' }, h('input', {
          value: E.fillCount, placeholder: String(restN), inputmode: 'numeric', 'aria-label': '入れる人数',
          oninput: (e) => { E.fillCount = e.target.value.replace(/[^0-9]/g, ''); },
        }), '人'),
        Tip(!restN ? 'メンバー全員がこの図に置かれています。'
          : fmode === 'stretch' ? `まだ置いていない${restN}人を、ひとつ前の図からの移動が少なくなるように${where}並べます（人数は空欄なら全員）。`
            : `まだ置いていない${restN}人から、${where}ほどよく散らして並べます（人数は空欄なら全員）。`)),
      hasPrev ? h('div', { class: 'prop' }, PLabel('並べ方'), Seg([['stretch', '最小ストレッチ'], ['random', 'ランダム']], fmode, (v) => { E.fillMode = v; draw(); })) : null));
  }
  const lines = list.filter((x) => x.t === 'line' && x.style !== 'block'); // 太い曲線矢印は線の太さを使わない
  const stroked = regions.concat(lines);
  if (one && one.t === 'line' && one.mode !== 'free') {
    const cur = one.mode === 'straight' || !one.mode ? 'straight' : 'smooth';
    parts.push(Sec('形'));
    parts.push(h('div', { class: 'prop' }, PLabel('種類', '丸い点をドラッグすると形を直せます。'), Seg([['straight', '直線'], ['smooth', '曲線']], cur, (v) => { if (v !== cur || one.mode === 'curve') setLineMode(one, v); })));
    parts.push(h('div', { class: 'prop' }, PLabel('矢印'), Seg([['none', 'なし'], ['end', '片側'], ['both', '両側']], one.head || 'none', (v) => setProps({ head: v }))));
    if (one.head && one.head !== 'none') {
      parts.push(h('div', { class: 'prop' }, PLabel('形'), Seg([['line', '線'], ['block', '太矢印']], one.style || 'line', (v) => setProps({ style: v, width: one.width || 40 }))));
      if (one.style === 'block') parts.push(WidthControl(one.width || 40, (v) => setWidthLive([one], v), (v) => { E.blockW = v; setProps({ width: v }); }));
    }
  }
  if (stroked.length || regions.length) parts.push(Sec(regions.length ? '線と塗り' : '線の見た目'));
  if (stroked.length) {
    const g = stroked[0];
    parts.push(h('div', { class: 'prop' }, PLabel('線'), Seg([[false, '実線'], [true, '点線']], !!g.dashed, (v) => setProps({ dashed: v }, (x) => stroked.includes(x)))));
    parts.push(h('div', { class: 'prop' }, PLabel('太さ'), Seg([[2, '細'], [3, '普通'], [5, '太']], g.sw || 3, (v) => setProps({ sw: v }, (x) => stroked.includes(x)))));
  }
  if (regions.length) {
    const g = regions[0];
    parts.push(h('div', { class: 'prop' }, PLabel('塗り'), Seg([['none', 'なし'], ['light', '薄い灰'], ['white', '白']], g.fill || 'none', (v) => setProps({ fill: v }, (x) => regions.includes(x)))));
    if (one && one.t === 'rect') parts.push(h('div', { class: 'prop' }, PLabel('角'), Seg([[true, '丸い'], [false, '四角']], !!one.round, (v) => setProps({ round: v }))));
  }
  if (one && one.t === 'preset') {
    parts.push(Sec('形'));
    parts.push(h('div', { class: 'prop' }, PLabel('種類'), Seg(PRESET_KINDS, one.preset, (v) => { E.presetKind = v; setProps({ preset: v, adj: null }); })));
    parts.push(h('div', { class: 'prop' }, PLabel('左右'), Seg([[false, 'そのまま'], [true, '反転']], !!one.fh, (v) => setProps({ fh: v }))));
    if (one.preset === 'blockArc') {
      const th = (one.adj && one.adj.adj3 != null) ? one.adj.adj3 : 25000;
      parts.push(h('div', { class: 'prop' }, PLabel('太さ'), Seg([[12000, '細い'], [25000, 'ふつう'], [38000, '太い']], [12000, 25000, 38000].reduce((a, b) => (Math.abs(b - th) < Math.abs(a - th) ? b : a)), (v) => setProps({ adj: { ...(one.adj || {}), adj3: v } }))));
    }
  }
  if (one && one.t === 'arrow') {
    parts.push(Sec('形'));
    parts.push(h('div', { class: 'prop' }, PLabel('種類'), Seg([['line', '線'], ['block', '太矢印']], one.style || 'line', (v) => setProps({ style: v }))));
    if ((one.style || 'line') === 'line') {
      parts.push(h('div', { class: 'prop' }, PLabel('先端'), Seg([['end', '片側'], ['both', '両側'], ['none', 'なし']], one.head || 'end', (v) => setProps({ head: v }))));
      parts.push(h('div', { class: 'prop' }, PLabel('線'), Seg([[false, '実線'], [true, '点線']], !!one.dashed, (v) => setProps({ dashed: v }))));
    } else {
      parts.push(WidthControl(one.width || 46, (v) => setWidthLive([one], v), (v) => { E.blockW = v; setProps({ width: v }); }));
    }
  }
  if (one && one.t === 'text') {
    parts.push(Sec('文字'));
    parts.push(h('label', { class: 'prop col' },
      h('textarea', {
        'aria-label': '文字',
        key: 'tx-' + one.id, rows: 2, value: one.text || '',
        ref: (el) => { if (E.focusText === one.id) { E.focusText = null; el.focus(); el.select(); } },
        oninput: (e) => { E.temp[one.id] = { ...one, text: e.target.value }; draw(); },
        onchange: (e) => commit({ [one.id]: { ...E.shapes[one.id], text: e.target.value } }),
      })));
    parts.push(h('div', { class: 'prop' }, PLabel('大きさ'), Seg([[18, '小'], [24, '中'], [34, '大'], [48, '特大']], one.size || 24, (v) => setProps({ size: v }))));
    parts.push(h('div', { class: 'prop' }, PLabel('色'), Seg([['black', '黒'], ['red', '赤']], one.color || 'black', (v) => setProps({ color: v }))));
    parts.push(h('div', { class: 'prop' }, PLabel('太字'), Seg([[false, 'なし'], [true, 'あり']], !!one.bold, (v) => setProps({ bold: v }))));
  }
  if (one && (one.t === 'ellipse' || one.t === 'rect' || one.t === 'text')) {
    if (one.t !== 'text') parts.push(Sec('向き'));
    parts.push(h('div', { class: 'prop' }, PLabel('回転'), Seg([[0, '0°'], [45, '45°'], [90, '90°'], [135, '135°']], one.rot || 0, (v) => setProps({ rot: v }))));
  }
  // 人として取り込まれたもの（石ころ・草など）を、名前つきの円の図形にする
  parts.push(Sec('操作'));
  const inTexts = list.filter((x) => x.t === 'text' && textInRegion(x, Object.values(E.shapes)));
  if (inTexts.length) {
    parts.push(h('div', { class: 'prop' },
      h('button', { class: 'btn', title: '図形の中に書いてある文字を、その図形の名前にします', onclick: () => textsToNames(inTexts) }, '囲んでいる図形の名前にする')));
  }
  const selPeople = list.filter((x) => x.t === 'person');
  if (selPeople.length) {
    parts.push(h('div', { class: 'prop' },
      h('button', { class: 'btn', title: '人ではないもの（石ころ・草など）を、名前つきの円の図形にします', onclick: () => personsToShapes(selPeople) }, selPeople.length > 1 ? `選んだ${selPeople.length}人を図形にする` : '図形にする')));
  }
  parts.push(h('div', { class: 'panel-actions' },
    h('button', { class: 'btn tiny', onclick: () => duplicateList(list) }, '複製'),
    h('button', { class: 'btn tiny', onclick: copySel }, 'コピー'),
    h('button', { class: 'btn tiny', onclick: () => reorder(true) }, '前面へ'),
    h('button', { class: 'btn tiny', onclick: () => reorder(false) }, '背面へ'),
    h('button', { class: 'btn tiny danger', onclick: deleteSel }, '削除')));
  return h('div', null, parts);
}

// 舞台にいる人がメンバーより多いときの、控えめなお知らせ（作業の邪魔はしない）
function CountChip(shapes, ix) {
  const members = onStage(ix).length;
  const persons = Object.values(shapes).filter((s) => s && s.t === 'person');
  if (!members || persons.length <= members) return null;
  const noNum = persons.filter((s) => !personCast(s, ix)).length;
  return h('span', {
    class: 'count-chip',
    title: `舞台の人：${persons.length}人（番号なし${noNum}人を含む）／メンバー：${members}人`,
  }, `人が${persons.length - members}人多い（${persons.length}／${members}）`);
}

// メンバーのうち、図にいない人のお知らせ（人が多いときと同じ控えめな形。図が空のときは出さない）
function MissChip(shapes, ix) {
  if (!Object.values(shapes).some((s) => s && s.t === 'person')) return null;
  const placed = placedCids(shapes, ix);
  const miss = onStage(ix).filter((c) => !placed.has(c.id));
  if (!miss.length) return null;
  const name = (c) => `${c.no} ${c.name || '名前なし'}`;
  const shown = miss.slice(0, 3).map(name).join('、') + (miss.length > 3 ? ` ほか${miss.length - 3}人` : '');
  return h('span', { class: 'count-chip miss-chip', title: `図にいないメンバー（${miss.length}人）：` + miss.map(name).join('、') }, `いない：${shown}`);
}

// 同じ人が図に2人以上いるときの警告（赤字）
function DupChip(shapes, ix) {
  const d = duplicatePersons(shapes, ix);
  if (!d.length) return null;
  return h('span', {
    class: 'count-chip dup-chip',
    title: '同じ人が2人以上います：' + d.map((x) => `${x.text}（${x.n}人）`).join('、'),
  }, `同じ人が2人：${d.map((x) => x.text + (x.n > 2 ? `（${x.n}人）` : '')).join('、')}`);
}

// ほかの人がこの図で選んでいる図形に、その人の色の枠と名前を出す
function presBox(s) {
  if (s.t === 'person') { const r = (s.r || 20) + 4; return [s.x - r, s.y - r, s.x + r, s.y + r]; }
  if (s.t === 'text') {
    const size = s.size || 24;
    const lines = String(s.text || '').split('\n');
    const w = Math.max(...lines.map((l) => [...l].reduce((a, ch) => a + (/[\x00-\xff]/.test(ch) ? size * 0.58 : size), 0)), size);
    return [s.x - w / 2 - 3, s.y - lines.length * size * 0.65, s.x + w / 2 + 3, s.y + lines.length * size * 0.65];
  }
  if (s.t === 'ellipse') {
    const t = ((s.rot || 0) * Math.PI) / 180, c = Math.cos(t), sn = Math.sin(t);
    const hw = Math.hypot(s.rx * c, s.ry * sn) + 8, hh = Math.hypot(s.rx * sn, s.ry * c) + 8;
    return [s.x - hw, s.y - hh, s.x + hw, s.y + hh];
  }
  const b = shapeBBox(s);
  return [b[0] - 8, b[1] - 8, b[2] + 8, b[3] + 8];
}
export function PresenceMarks(shapes, here, upx) {
  const out = [];
  for (const p of here) {
    const c = colorOf(p.email);
    let first = true;
    for (const id of p.sel || []) {
      const s = shapes[id];
      if (!s) continue;
      const [x1, y1, x2, y2] = presBox(s);
      // 自分が選んだときと同じ、形に沿った点線（色はその人の色）
      out.push(h('g', { key: p.pid + id, class: 'pres-sel', style: { '--sel': c } }, shapeNode(s, { selected: true, idx: idx() })));
      if (first) {
        const fs = 13 / upx;
        const tw = [...String(p.name)].length * fs * 0.95 + 8 / upx;
        out.push(h('g', { key: p.pid + id + 'n', 'pointer-events': 'none' },
          h('rect', { x: x1, y: y1 - fs - 6 / upx, width: tw, height: fs + 6 / upx, rx: 3 / upx, fill: c }),
          h('text', { x: x1 + 4 / upx, y: y1 - 4 / upx, 'font-size': fs, fill: '#fff', 'font-weight': 700 }, p.name)));
        first = false;
      }
    }
  }
  return out;
}

// ---------- 下絵（写真をなぞって描く） ----------
function loadTrace() {
  const id = E.trace && E.trace.img;
  if (!id) { E.traceSrc = null; E.traceFor = null; return; }
  if (E.traceFor === id) return;
  E.traceFor = id;
  E.traceSrc = null;
  const cur = E;
  db.get(P.doc(E.w, 'images', id)).then((im) => { if (E === cur && E.traceFor === id) { E.traceSrc = im ? im.data : null; draw(); } }).catch(() => {});
}

// この図があるページ（タイミング）の写真と、そのページの図に貼った画像
function pageImages() {
  const b = (S.d.blocks || []).find((x) => Object.values(x.items || {}).some((it) => it.kind === 'diagram' && it.refId === E.id));
  if (!b) return [];
  const items = Object.values(b.items || {}).sort((p, q) => (p.order || 0) - (q.order || 0));
  const out = [], seen = new Set();
  const add = (src, label) => { if (src && !seen.has(src)) { seen.add(src); out.push({ src, label }); } };
  let np = 0, ng = 0;
  for (const it of items) {
    if (it.kind === 'image') {
      np++;
      const im = (S.d.images || []).find((x) => x.id === it.refId);
      if (im) add(im.data, it.caption || `写真 ${np}`);
    } else if (it.kind === 'diagram') {
      ng++;
      const g = it.refId === E.id ? { shapes: E.shapes } : (S.d.diagrams || []).find((x) => x.id === it.refId);
      for (const s of Object.values((g && g.shapes) || {})) if (s && s.t === 'image') add(s.src, `${ng}枚目の図の画像`);
    }
  }
  return out;
}

// 下絵の写真を選ぶ：ページに写真・画像が1枚だけならそれを使い、2枚以上なら一覧から選ぶ（ないときはファイルから）
function pickTrace() {
  if (!E) return;
  const list = pageImages();
  if (!list.length) { pickTraceFile(); return; }
  if (list.length === 1) { pickTraceSrc(list[0].src); return; }
  E.traceChoose = list;
  draw();
}

async function pickTraceFile() {
  E.traceChoose = null;
  draw();
  const f = await pickFile('image/*');
  if (!f || !E) return;
  try { autoTrace(await loadPhoto(f)); } catch (e) { toast(e.message || String(e), 'error', 6000); }
}

async function pickTraceSrc(src) {
  E.traceChoose = null;
  draw();
  try {
    const photo = await loadPhotoSrc(src);
    if (E) autoTrace(photo);
  } catch (e) { toast(e.message || String(e), 'error', 6000); }
}

// 舞台の枠の四隅を自動で探して、確かめずにそのまま下絵にする。見つからないときだけ四隅を合わせる画面を出す
function autoTrace(photo) {
  const pts = detectCorners(photo);
  if (pts) { makeTrace(photo, pts, null, '下絵を敷きました（四隅は自動で合わせました。ずれていたら右の「四隅を合わせ直す」で直せます）'); return; }
  toast('舞台の枠を見つけられませんでした。四隅を合わせてください', 'info', 5000);
  E.tracePick = { photo, pts: initialCorners(photo), drag: null };
  draw();
}

// 四隅を合わせる画面で決めたとき（新しい写真、または合わせ直し）
function finishTrace(corners) {
  const st = E.tracePick;
  E.tracePick = null;
  draw();
  makeTrace(st.photo, corners, st.orig || null, st.orig ? '下絵の四隅を合わせ直しました' : '下絵を敷きました。上からなぞって図を作ってください');
}

// 下絵を作って保存する。元の写真（orig）と四隅（pts）も残して、あとで合わせ直せるようにする
// orig：合わせ直しのときの元の写真の id（写真はそのまま使う）
async function makeTrace(photo, corners, orig, msg) {
  toast('下絵を作っています…');
  try {
    const img = warpToStage(photo, corners);
    const old = E.trace || {};
    const iid = await createImage(E.w, E.draftId, img);
    let oid = orig, pts = corners;
    if (!oid) {
      const sv = photoForSave(photo);
      oid = await createImage(E.w, E.draftId, { data: sv.data, w: sv.w, h: sv.h });
      pts = corners.map(([x, y]) => [x * sv.k, y * sv.k]);
    }
    await db.update(path(), { trace: { img: iid, orig: oid, pts, op: old.op || 0.5 } });
    if (old.img) db.remove(P.doc(E.w, 'images', old.img));
    if (old.orig && old.orig !== oid) db.remove(P.doc(E.w, 'images', old.orig));
    E.traceHidden = false;
    toast(msg, 'info', 6000);
    // 取り込んだ線があれば、新しい下絵から作り直す
    if (inkIds().length) await redoInk(img.data);
  } catch (e) { toast('下絵を作れませんでした: ' + (e.message || e), 'error', 6000); }
}

// 保存してある元の写真と四隅で、四隅を合わせる画面を開く
async function adjustTrace() {
  const t = E && E.trace;
  if (!t || !t.orig) return;
  try {
    const im = await db.get(P.doc(E.w, 'images', t.orig));
    if (!im || !E) throw new Error('元の写真が見つかりません');
    const photo = await loadPhotoSrc(im.data);
    E.tracePick = { photo, pts: (t.pts || initialCorners(photo)).map((p) => p.slice()), drag: null, orig: t.orig };
    draw();
  } catch (e) { toast(e.message || String(e), 'error', 6000); }
}

async function removeTrace() {
  const old = E.trace || {};
  await db.update(path(), { trace: DEL });
  if (old.img) db.remove(P.doc(E.w, 'images', old.img));
  if (old.orig) db.remove(P.doc(E.w, 'images', old.orig));
}

// 下絵の黒い線だけを取り出して、図の中に画像として入れる（白い所は透明）。確かめずにすぐ入れ、線の量はあとから右の欄で変えられる
const INK_LEVEL = 20;
let inkCache = { src: null, ink: null };
async function inkFor(src) {
  if (inkCache.src !== src) inkCache = { src, ink: await prepareInk(src) };
  return inkCache.ink;
}

async function startInk() {
  if (!E || !E.traceSrc) return;
  try {
    const ink = await inkFor(E.traceSrc);
    if (!E) return;
    const id = newId(8);
    commit({ [id]: { t: 'image', ink: true, inkLevel: INK_LEVEL, src: inkDataUrl(ink, INK_LEVEL), x: W / 2, y: H / 2, w: W, h: H, rot: 0, id, z: zFor('image') } });
    toast('下絵の黒い線を図に取り込みました。線の量は右の「拾う線」で変えられます');
  } catch (e) { toast(e.message || String(e), 'error', 6000); }
}

const inkIds = () => Object.values(E.shapes).filter((x) => x && x.t === 'image' && x.ink).map((x) => x.id);
const inkLevelNow = () => { const id = inkIds()[0]; const l = id && E.shapes[id].inkLevel; return l == null ? INK_LEVEL : l; };

// 取り込んだ線を作り直す（線の量を変えたとき・下絵を合わせ直したとき）
async function redoInk(src, level) {
  if (!E || !src) return;
  try {
    const ink = await inkFor(src);
    if (!E) return;
    const ch = {};
    for (const id of inkIds()) {
      const s = E.shapes[id];
      const lv = level == null ? (s.inkLevel == null ? INK_LEVEL : s.inkLevel) : level;
      ch[id] = { ...s, inkLevel: lv, src: inkDataUrl(ink, lv) };
    }
    commit(ch);
  } catch (e) { toast(e.message || String(e), 'error', 6000); }
}

function TraceSection() {
  const t = E.trace;
  if (!t) {
    return h('div', { class: 'trace-sec' },
      h('div', { class: 'panel-title' }, '下絵'),
      h('p', { class: 'muted small tight' }, 'ホワイトボードなどに描いた図の写真を薄く敷いて、上からなぞって図を作れます。下絵は書き出し・閲覧モードには出ません。'),
      h('button', { class: 'btn small', onclick: pickTrace }, '写真を下絵にする'));
  }
  const op = t.op == null ? 0.5 : t.op;
  return h('div', { class: 'trace-sec' },
    h('div', { class: 'panel-title' }, '下絵'),
    h('label', { class: 'prop' }, h('span', null, '濃さ'),
      h('input', {
        type: 'range', min: 0.1, max: 0.9, step: 0.05, value: op, class: 'grow', 'aria-label': '下絵の濃さ',
        oninput: (e) => { E.trace = { ...E.trace, op: +e.target.value }; E.traceHidden = false; draw(); },
        onchange: (e) => db.update(path(), { 'trace.op': +e.target.value }),
      })),
    h('div', { class: 'panel-actions' },
      h('button', { class: 'btn tiny', onclick: () => { E.traceHidden = !E.traceHidden; draw(); } }, E.traceHidden ? '下絵を見せる' : '下絵を隠す'),
      h('button', { class: 'btn tiny', onclick: pickTrace }, '別の写真にする'),
      h('button', { class: 'btn tiny danger', onclick: removeTrace }, '下絵を外す')),
    t.orig ? h('div', { class: 'panel-actions' },
      h('button', { class: 'btn tiny', onclick: adjustTrace, title: '自動で合わせた四隅がずれていたら、丸を動かして直します' }, '四隅を合わせ直す')) : null,
    betaOn() ? h('div', { class: 'panel-actions' },
      h('button', { class: 'btn tiny', disabled: !E.traceSrc || !!E.pick, onclick: startPick, title: '練習の写真（舞台の床の四隅を合わせたもの）の上で、番号の順に一人ずつ足もとをタップして置きます' }, '写真から人を置く')) : null,
    inkIds().length ? h('label', { class: 'prop' }, h('span', null, '拾う線'),
      h('input', {
        type: 'range', min: 4, max: 70, step: 2, value: inkLevelNow(), class: 'grow', 'aria-label': '取り込んだ線の量（左ほど薄い線も拾う）', title: '左ほど薄い線も拾います',
        onchange: (e) => redoInk(E.traceSrc, +e.target.value),
      })) : null,
    h('div', { class: 'panel-actions' },
      inkIds().length ? null : h('button', { class: 'btn tiny', disabled: !E.traceSrc, onclick: startInk, title: '下絵の黒い線や文字だけを、図の中の画像として取り込みます（書き出しにも出ます）' }, '黒い線を図に取り込む'),
      inkIds().length ? h('button', { class: 'btn tiny danger', onclick: () => commit(Object.fromEntries(inkIds().map((id) => [id, null]))) }, '取り込んだ線を外す') : null),
    !E.traceSrc ? h('p', { class: 'muted small' }, '下絵を読み込んでいます…') : null);
}

// ---------- メニューバー・右クリック・左の図の一覧（Googleスライドと同じ並び） ----------
function editorMenus(setTool, zoomIn, zoomOut) {
  const has = E.sel.size > 0;
  const tool = (t, label) => ({ label, checked: E.tool === t, onclick: () => setTool(t) });
  return [
    { label: '編集', items: [
      { label: '元に戻す', kbd: MOD + 'Z', onclick: undoAll },
      { label: 'やり直す', kbd: MOD + 'Y', onclick: redoAll },
      '-',
      { label: '切り取り', kbd: MOD + 'X', disabled: !has, onclick: cutSel },
      { label: 'コピー', kbd: MOD + 'C', disabled: !has, onclick: copySel },
      { label: '貼り付け', kbd: MOD + 'V', onclick: pasteFromMenu },
      { label: '複製', kbd: MOD + 'D', disabled: !has, onclick: () => duplicateList(selectedShapes()) },
      { label: '削除', kbd: 'Delete', disabled: !has, onclick: deleteSel },
      '-',
      { label: 'すべて選択', kbd: MOD + 'A', onclick: () => { setTool('select'); E.sel = new Set(Object.values(E.shapes).filter(passes).map((x) => x.id)); draw(); } },
      { label: '選択を解除', kbd: 'Esc', disabled: !has, onclick: () => { E.sel = new Set(); draw(); } },
      { label: '複数選択（タップで1つずつ追加）', checked: E.multi, onclick: () => { E.multi = !E.multi; draw(); } },
    ] },
    { label: '表示', items: [
      { label: '拡大', disabled: !zoomIn, onclick: () => { E.zoom = zoomIn; draw(); } },
      { label: '縮小', disabled: !zoomOut, onclick: () => { E.zoom = zoomOut; draw(); } },
      { label: '100%', checked: Math.abs(E.zoom - 1) < 0.01, onclick: () => { E.zoom = 1; draw(); } },
      '-',
      { label: '下絵を表示', checked: !!(E.trace && !E.traceHidden), disabled: !E.trace, onclick: () => { E.traceHidden = !E.traceHidden; draw(); } },
      { label: '前の図を薄く重ねる（移動を点線で）', checked: E.ghost, onclick: () => setGhost(!E.ghost) },
      { label: 'スクロール（手のひら）', checked: E.tool === 'pan', onclick: () => setTool('pan') },
    ] },
    { label: '挿入', items: [
      tool('person', 'メンバーで置く'), tool('role', 'キャラクターで置く'), tool('text', '文字'),
      '-', tool('ellipse', '楕円'), tool('rect', '四角'), tool('blob', '手書き囲み'),
      '-', tool('line', '直線'), tool('curve', '曲線'), tool('freeline', '手書き線'),
      '-', tool('arrow', '矢印'), tool('carrow', '曲線矢印'), tool('block', '太矢印'), tool('cblock', '太い曲線矢印'), tool('preset', 'カーブ矢印'),
      '-', { label: E.trace ? '下絵の写真を変える' : '写真を下絵にする', onclick: pickTrace },
    ] },
    { label: '配置', items: [
      { label: '前面へ移動', kbd: MOD + 'Shift+↑', disabled: !has, onclick: () => reorder(true) },
      { label: '背面へ移動', kbd: MOD + 'Shift+↓', disabled: !has, onclick: () => reorder(false) },
      { label: '袖を整列', onclick: () => alignWings() },
      '-',
      { label: 'あとの図にも反映', checked: E.propagate, onclick: () => setPropPref(!E.propagate) },
      { label: '図と人を連動', checked: E.linkPeople, onclick: () => { E.linkPeople = !E.linkPeople; draw(); } },
      { label: '同じ人と入れ替える', checked: E.swap, onclick: () => setSwap(!E.swap) },
    ] },
    { label: 'ヘルプ', items: [
      { label: 'キーボード ショートカット', kbd: MOD + '/', onclick: showShortcuts },
    ] },
  ];
}

// 図の上で右クリック：押した図形を選んで、その図形への操作を出す
function onContext(e) {
  if (!E || !E.loaded) return;
  const el = e.target.closest && e.target.closest('[data-id]');
  const id = el && el.getAttribute('data-id');
  if (id && E.shapes[id] && !E.sel.has(id)) E.sel = new Set([id]);
  if (!id && !E.multi) E.sel = new Set();
  if (E.tool !== 'select') E.tool = 'select';
  const has = E.sel.size > 0;
  const one = E.sel.size === 1 ? E.shapes[[...E.sel][0]] : null;
  const items = has ? [
    { label: '切り取り', kbd: MOD + 'X', onclick: cutSel },
    { label: 'コピー', kbd: MOD + 'C', onclick: copySel },
    { label: '貼り付け', kbd: MOD + 'V', onclick: pasteFromMenu },
    { label: '複製', kbd: MOD + 'D', onclick: () => duplicateList(selectedShapes()) },
    { label: '削除', kbd: 'Delete', onclick: deleteSel },
    '-',
    one && (one.t === 'text' || (one.t === 'person' && !(one.rid && !one.cid)) || canName(one)) ? { label: one.t === 'person' ? '役名を書く' : one.t === 'text' ? '文字を直す' : '名前を書く', kbd: 'ダブルクリック', onclick: () => startInline(one) } : null,
    { label: '前面へ移動', kbd: MOD + 'Shift+↑', onclick: () => reorder(true) },
    { label: '背面へ移動', kbd: MOD + 'Shift+↓', onclick: () => reorder(false) },
  ] : [
    { label: '貼り付け', kbd: MOD + 'V', onclick: pasteFromMenu },
    { label: 'すべて選択', kbd: MOD + 'A', onclick: () => { E.sel = new Set(Object.values(E.shapes).filter(passes).map((x) => x.id)); draw(); } },
    '-',
    { label: E.trace ? '下絵の写真を変える' : '写真を下絵にする', onclick: pickTrace },
  ];
  E.groupMenu = null;
  openContextMenu(e.clientX, e.clientY, items, draw);
}

// 左の一覧：このトラックの図を順番に並べ、押すとその図に切り替える（スライドの一覧と同じ）
// いちばん上に前のトラックの最後の図、いちばん下に次のトラックの最初の図を薄く出し、押すとその図を開く
function Filmstrip(seq, ix) {
  const byId = {};
  for (const g of S.d.diagrams || []) byId[g.id] = g;
  const other = (side) => {
    const e = edgeDiagram(side, S.route.params.d);
    if (!e || !e.diagram) return h('span', { key: 'other-' + side, class: 'strip-empty' });
    const where = side === 'prev' ? '前' : '次';
    const label = `${where}のトラック（${e.track.title || ''}）の${side === 'prev' ? '最後' : '最初'}の図`;
    return h('button', {
      key: 'other-' + side, class: 'strip-item strip-other ' + side, title: `${label}を開く`, 'aria-label': `${label}を開く`,
      onclick: () => openOther(e.draft.id, e.diagram.id),
    },
      h('span', { class: 'strip-no' }, ''),
      h('span', { class: 'strip-other-box' },
        h('span', { class: 'strip-cap' }, `${where}：${e.track.title || 'トラック'}`),
        h('span', { class: 'strip-thumb' }, StageSVG(e.diagram.shapes || {}, { cls: 'stage', idx: ix, roleVis: e.diagram.roleVis || {} }))));
  };
  return h('nav', { class: 'ed-strip', 'aria-label': 'このトラックの図' },
    other('prev'),
    seq.map((id, i) => {
      const g = byId[id];
      const now = id === E.id;
      return h('button', {
        key: id, class: 'strip-item' + (now ? ' on' : ''), 'aria-current': now ? 'true' : null, title: `${i + 1}枚目の図`,
        onclick: () => { if (!now) switchDiagram(id); },
      },
        h('span', { class: 'strip-no' }, String(i + 1)),
        h('span', { class: 'strip-thumb' }, StageSVG(now ? merged() : (g.shapes || {}), { cls: 'stage', idx: ix, roleVis: (now ? E.roleVis : g.roleVis) || {} })));
    }),
    other('next'));
}

// 前の図を薄く重ね、同じ人の前の位置から今の位置までを点線で結ぶ
const personKey = (s, ix) => { const c = personCast(s, ix); return c && c.id ? 'c:' + c.id : s.rid ? 'r:' + s.rid : s.no != null && s.no !== '' ? 'n:' + s.no : null; };
function GhostLayer(shapes, ix, upx) {
  const prev = E.ghost ? previousShapes(E.id) : null;
  if (!prev) return h('g', { class: 'ghost-layer' });
  const before = {};
  for (const s of Object.values(prev)) if (s && s.t === 'person') { const k = personKey(s, ix); if (k && !before[k]) before[k] = [s.x, s.y]; }
  const lines = [];
  for (const s of Object.values(shapes)) {
    if (!s || s.t !== 'person') continue;
    const k = personKey(s, ix);
    const o = k && before[k];
    if (!o || Math.hypot(o[0] - s.x, o[1] - s.y) < 6) continue;
    lines.push(h('line', { key: s.id, x1: o[0], y1: o[1], x2: s.x, y2: s.y, class: 'ghost-move', 'stroke-width': 2 / upx, 'stroke-dasharray': `${7 / upx} ${5 / upx}` }));
    lines.push(h('circle', { key: s.id + '-o', cx: o[0], cy: o[1], r: 3.5 / upx, class: 'ghost-from' }));
  }
  const list = sortShapes(prev).filter((s) => !s.ink);
  return h('g', { class: 'ghost-layer', 'pointer-events': 'none' },
    h('g', { class: 'ghost-shapes', opacity: 0.22 }, list.map((s) => shapeNode({ ...s, id: 'ghost-' + s.id }, { idx: ix }))),
    h('g', null, lines));
}
// ---------- 写真から人を置く（ベータ版） ----------
// 下絵にした練習の写真（舞台の床の四隅を合わせたもの）の上で、番号の順に一人ずつ足もとをタップして置いていく。
// この図にいる人を番号順に。図にまだ人がいなければ、メンバー一覧の順に新しく置く。動いた人は「前の図」の点線で分かる
function startPick() {
  const ix = idx();
  const num = (s) => { const n = parseInt(personNo(s, ix), 10); return Number.isFinite(n) ? n : 9999; };
  const ps = Object.values(E.shapes).filter((s) => s && s.t === 'person').sort((a, b) => num(a) - num(b) || a.x - b.x);
  const queue = ps.length ? ps.map((s) => ({ sid: s.id })) : onStage(ix).map((c) => ({ cid: c.id }));
  if (!queue.length) { toast('置く人がいません。メンバー一覧にメンバーを入れてください', 'error'); return; }
  E.pick = { queue, i: 0 };
  E.tool = 'select';
  E.traceHidden = false;
  pickSel();
  draw();
}
function pickSel() {
  const q = E.pick && E.pick.queue[E.pick.i];
  E.sel = new Set(q && q.sid && E.shapes[q.sid] ? [q.sid] : []);
}
function pickStep(d) {
  E.pick.i = Math.max(0, E.pick.i + d);
  if (E.pick.i >= E.pick.queue.length) { E.pick = null; E.sel = new Set(); toast('全員を置きました'); } else pickSel();
  draw();
}
function endPick() { E.pick = null; E.sel = new Set(); draw(); }
function pickAt(p) {
  const q = E.pick.queue[E.pick.i];
  const x = Math.round(Math.max(0, Math.min(W, p[0]))), y = Math.round(Math.max(0, Math.min(H, p[1])));
  const s = q.sid && E.shapes[q.sid];
  if (s) commit({ [s.id]: { ...s, x, y } });
  else if (q.cid) {
    const ex = findPersonOf(E.shapes, q.cid, idx());
    if (ex) commit({ [ex.id]: { ...ex, x, y } });
    else { const id = newId(8); commit({ [id]: withCid({ id, t: 'person', x, y, fill: 'white', r: 20, z: zFor('person') }, q.cid) }); q.sid = id; }
  }
  pickStep(1);
}
function PickBar(ix) {
  const q = E.pick.queue[E.pick.i];
  const s = q.sid && E.shapes[q.sid];
  const c = s ? personCast(s, ix) : ix.byId[q.cid];
  const label = [s ? personNo(s, ix) : c && c.no, c && c.name].filter(Boolean).join(' ') || '番号なしの人';
  return h('div', { class: 'pick-bar', role: 'status' },
    h('span', { class: 'pick-count' }, `${E.pick.i + 1}／${E.pick.queue.length}`),
    h('strong', null, label), h('span', null, ' の足もとをタップ'),
    h('span', { class: 'grow' }),
    h('button', { class: 'btn tiny', disabled: E.pick.i === 0, onclick: () => pickStep(-1) }, '1人戻る'),
    h('button', { class: 'btn tiny', onclick: () => pickStep(1), title: 'この人は動かさずに次へ' }, '飛ばす'),
    h('button', { class: 'btn tiny primary', onclick: endPick }, '終わる'));
}

// 練習で送られてきた動きの変更を、この図に反映する（ふつうに動かしたのと同じく、元に戻せる。「あとの図にも反映」も効く）
function applyMoves(moves) {
  const ch = {};
  for (const [id, p] of Object.entries(moves || {})) {
    const s = E.shapes[id];
    if (s && s.t === 'person') ch[id] = { ...s, x: p.x, y: p.y };
  }
  if (!Object.keys(ch).length) { toast('動かす人が、この図にもういません', 'error'); return false; }
  commit(ch);
  return true;
}
function switchDiagram(id) {
  const w = E.w, zoom = E.zoom, tool = E.tool;
  closeEditor(true);
  openEditor(w, id);
  if (E) { E.zoom = zoom; E.tool = tool === 'pan' ? 'pan' : 'select'; }
  requestAnimationFrame(() => { const el = document.querySelector('.strip-item.on'); if (el) el.scrollIntoView({ block: 'nearest' }); });
}

export function EditorView() {
  if (!E) return null;
  const shapes = merged();
  setPresence(E.w, { g: E.id, sel: [...E.sel].sort() });
  const here = others().filter((p) => p.g === E.id);
  const upx = unitPx();
  const list = sortShapes(shapes);
  const ix = idx();
  const single = E.sel.size === 1 && E.tool === 'select' && !E.hmode ? shapes[[...E.sel][0]] : null;
  const d = E.drag;
  let marquee = null;
  if (d && d.type === 'marquee') {
    const x = Math.min(d.p0[0], d.p1[0]), y = Math.min(d.p0[1], d.p1[1]);
    marquee = h('rect', { x, y, width: Math.abs(d.p1[0] - d.p0[0]), height: Math.abs(d.p1[1] - d.p0[1]), class: 'marquee', 'stroke-width': 1.5 / upx });
  }
  const setTool = useTool;
  const zoomOut = [...ZOOMS].reverse().find((z) => z < E.zoom - 0.01);
  const zoomIn = ZOOMS.find((z) => z > E.zoom + 0.01);
  const seq = diagramSequence().filter((id) => (S.d.diagrams || []).some((g) => g.id === id));
  const nbs = neighborDrafts(S.route.params.d);
  const strip = seq.length > 1 || !!(nbs.prev || nbs.next);
  const clashes = betaOn() ? clashesOf(shapes, previousShapes(E.id), ix) : [];
  const prevNote = E.ghost && seq.indexOf(E.id) === 0 && edgeDiagram('prev', S.route.params.d) ? `前のトラック（${edgeDiagram('prev', S.route.params.d).track.title || ''}）の最後の図を薄く重ねています` : '';
  return h('div', { class: 'ed-root', role: 'dialog', 'aria-label': '図の編集' },
    // Googleスライドのように、上に名前とメニューバー（編集・表示・挿入・配置・ヘルプ）、その下に道具バー
    h('header', { class: 'ed-top' },
      h('button', { class: 'btn primary', onclick: () => closeEditor() }, '完了'),
      h('div', { class: 'ed-head' },
        h('div', { class: 'ed-title' }, '図の編集', seq.length > 1 && seq.indexOf(E.id) >= 0 ? h('span', { class: 'ed-pos muted' }, `${seq.indexOf(E.id) + 1}／${seq.length}枚目`) : null),
        MenuBar('editor', editorMenus(setTool, zoomIn, zoomOut), draw)),
      here.length ? h('div', { class: 'pres-tags in-editor', title: 'この図を開いている人' }, here.map((p) => h('span', { key: p.pid, class: 'pres-tag', style: { background: colorOf(p.email) } }, p.name))) : null,
      CountChip(shapes, ix),
      MissChip(shapes, ix),
      DupChip(shapes, ix),
      h('button', { class: 'btn ed-show', title: 'この図から閲覧モードで見る', 'aria-label': '閲覧モード', onclick: openShow },
        h('svg', { class: 'ico', viewBox: '0 0 24 24', width: 18, height: 18, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linejoin': 'round' },
          h('rect', { x: 3, y: 4, width: 18, height: 13, rx: 1.5 }), h('path', { d: 'M10 8.2v5.6l4.6-2.8z', fill: 'currentColor' }), h('path', { d: 'M8 21h8M12 17v4' })),
        h('span', null, '閲覧モード'))),
    h('div', { class: 'ed-bar' },
      h('div', { class: 'ed-top-btns' },
        UndoButtons('icon-btn'),
        h('span', { class: 'sep' }),
        h('button', { class: 'icon-btn', 'data-tip': '縮小', 'aria-label': '縮小', disabled: !zoomOut, onclick: () => { E.zoom = zoomOut; draw(); } }, icon('minus', 18)),
        h('span', { class: 'zoom-val' }, Math.round(E.zoom * 100) + '%'),
        h('button', { class: 'icon-btn', 'data-tip': '拡大', 'aria-label': '拡大', disabled: !zoomIn, onclick: () => { E.zoom = zoomIn; draw(); } }, icon('plus', 18)),
        h('span', { class: 'sep' })),
      h('nav', { class: 'ed-tools', 'aria-label': '道具' },
        BAR.map((t, i) => {
          const n = barKey(i);
          if (typeof t === 'object') {
            const g = t;
            const on = g.tools.includes(E.tool);
            const lt = on ? E.tool : ((E.groupTool || {})[g.id] || g.tools[0]);
            return h('button', {
              key: g.id, 'data-group': g.id, class: 'tool tool-group' + (on ? ' on' : ''), onclick: (e) => openGroupMenu(g, e.currentTarget), 'data-tip': `${g.label}（${n}）`, 'aria-label': g.label, 'aria-haspopup': 'menu', 'aria-pressed': on ? 'true' : 'false',
            }, h('svg', { viewBox: '0 0 24 24', width: 24, height: 24, 'aria-hidden': 'true' }, ICONS[lt]()),
            h('svg', { class: 'tool-caret', viewBox: '0 0 10 10', width: 8, height: 8, 'aria-hidden': 'true' }, h('path', { d: 'M1.5 3.5L5 7l3.5-3.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 })),
            h('span', null, g.label));
          }
          const label = TOOL_LABEL[t];
          return h('button', {
            key: t, class: 'tool' + (E.tool === t ? ' on' : ''), onclick: () => setTool(t), 'data-tip': `${label}（${n}）`, 'aria-label': label, 'aria-pressed': E.tool === t ? 'true' : 'false',
          }, h('svg', { viewBox: '0 0 24 24', width: 24, height: 24, 'aria-hidden': 'true' }, ICONS[t]()), h('span', null, label));
        }),
        h('button', { class: 'tool' + (E.multi ? ' on' : ''), onclick: () => { E.multi = !E.multi; draw(); }, 'data-tip': '複数選択（タップで1つずつ追加）', 'aria-label': '複数選択', 'aria-pressed': E.multi ? 'true' : 'false' },
          h('svg', { viewBox: '0 0 24 24', width: 24, height: 24, 'aria-hidden': 'true' },
            h('rect', { x: 3, y: 3, width: 9, height: 9, fill: 'none', stroke: 'currentColor', 'stroke-width': 2 }),
            h('rect', { x: 12, y: 12, width: 9, height: 9, fill: 'currentColor' })),
          h('span', null, '複数選択')),
        // 下絵：まだなければ写真を選ぶ。あれば表示・非表示を切り替える
        h('button', {
          class: 'tool' + (E.trace && !E.traceHidden ? ' on' : ''), 'data-tip': E.trace ? '下絵を見せる・隠す' : '下絵（写真をなぞって描く）', 'aria-label': '下絵',
          onclick: () => { if (!E.trace) pickTrace(); else { E.traceHidden = !E.traceHidden; draw(); } },
        },
          h('svg', { viewBox: '0 0 24 24', width: 24, height: 24, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linejoin': 'round' },
            h('rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 }),
            h('path', { d: 'M3 16l5-5 4 4 3-3 6 6' }),
            h('circle', { cx: 16, cy: 9, r: 1.6 })),
          h('span', null, '下絵')),
        // 前の図を薄く重ね、移動を点線で見せる
        h('button', {
          class: 'tool' + (E.ghost ? ' on' : ''), 'data-tip': '前の図を薄く重ねる（移動を点線で）', 'aria-label': '前の図を重ねる', 'aria-pressed': E.ghost ? 'true' : 'false',
          onclick: () => setGhost(!E.ghost),
        },
          h('svg', { viewBox: '0 0 24 24', width: 24, height: 24, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 },
            h('circle', { cx: 7, cy: 15, r: 3.5, opacity: 0.45 }),
            h('circle', { cx: 17, cy: 8, r: 3.5 }),
            h('path', { d: 'M9.8 13l4.4-3', 'stroke-dasharray': '2 2' })),
          h('span', null, '前の図'))),
      h('div', { class: 'ed-bar-end' },
        h('span', { class: 'sep' }),
        h('label', { class: 'prop-toggle', title: 'この図で直したこと（動かす・足す・消す・色・キャラ名の表示など）を、あとの図にも反映します。図を開くたびにオフに戻ります' },
          h('input', { type: 'checkbox', checked: E.propagate, onchange: (e) => setPropPref(e.target.checked) }),
          h('span', null, 'あとの図にも反映')),
        h('label', { class: 'prop-toggle', title: '楕円・四角・囲み・線を動かすと、その中（線ならそば）にいる人も一緒に動きます' },
          h('input', { type: 'checkbox', checked: E.linkPeople, onchange: (e) => { E.linkPeople = e.target.checked; draw(); } }),
          h('span', null, '図と人を連動')),
        h('label', { class: 'prop-toggle', title: 'オンにすると、番号や役を付け替えたとき・置いてある人を選んで置いたときに、前にいた同じ人と入れ替え（動かし）ます。オフなら同じ人を2人置けます（赤字で知らせます）' },
          h('input', { type: 'checkbox', checked: E.swap, onchange: (e) => setSwap(e.target.checked) }),
          h('span', null, '同じ人と入れ替える')))),
    h('div', { class: 'ed-body' + (strip ? ' has-strip' : '') + (E.hidePanel ? ' no-panel' : '') },
      strip ? Filmstrip(seq, ix) : null,
      h('div', { class: 'ed-canvas-wrap' + (E.tool === 'pan' ? ' panning' : '') },
        E.pick ? PickBar(ix) : null,
        !E.loaded ? h('div', { class: 'muted pad' }, '読み込み中…') : null,
        h('svg', {
          id: 'ed-svg', class: 'ed-svg tool-' + E.tool, viewBox: `0 0 ${W} ${H}`, xmlns: 'http://www.w3.org/2000/svg',
          style: { width: `${E.zoom * 100}%` },
          onpointerdown: down, onpointerup: up, onpointercancel: up,
          onpointermove: (e) => { const sp = svgPt(e); E.mouse = sp; sharePointer(E.id, sp); move(e); },
          onpointerleave: () => sharePointer(E.id, null),
          oncontextmenu: (e) => { e.preventDefault(); if (E.xf) return; onContext(e); },
        },
          stageFrame(),
          // 下絵（なぞるための写真。書き出しには出ない）
          h('g', { class: 'trace-layer', 'pointer-events': 'none' }, E.trace && E.traceSrc && !E.traceHidden
            ? h('image', { href: E.traceSrc, x: 0, y: 0, width: W, height: H, preserveAspectRatio: 'none', opacity: E.trace.op == null ? 0.5 : E.trace.op }) : null),
          GhostLayer(shapes, ix, upx),
          EditorMovesLayer(E.id, shapes, upx),
          h('g', null, list.map((s) => shapeNode(s, { selected: E.sel.has(s.id), interactive: true, idx: ix }))),
          h('g', null, layoutLabels(list, ix, E.roleVis, E.tool === 'select')),
          ClashLayer(clashes, upx),
          h('g', { class: 'pres-marks' }, PresenceMarks(shapes, here, upx)),
          single ? h('g', { class: 'handles' }, handlesFor(single, upx)) : null,
          marquee,
          E.hmode ? HeightArrow(upx) : null),
        E.inline ? InlineBox() : null,
        prevNote ? h('div', { class: 'ghost-note' }, prevNote) : null),
      h('aside', { class: 'ed-panel' + (E.hidePanel ? ' is-hidden' : '') },
        h('div', { class: 'rotate-hint' }, '2本指で広げると拡大、2本指で動かすとスクロールします。横向きにすると大きく編集できます。'),
        EditorMovesSection(E.w, E.id, shapes, ix, applyMoves),
        ClashSection(clashes, shapes, ix, (ids) => { E.tool = 'select'; E.sel = new Set(ids.filter((id) => E.shapes[id])); draw(); }),
        E.hmode ? HeightPanel() : E.tool === 'person' ? PersonPanel(shapes) : E.tool === 'role' ? RolePanel(shapes) : ['line', 'curve', 'carrow', 'cblock'].includes(E.tool) ? PolyPanel() : E.tool === 'block' ? BlockToolPanel() : E.tool === 'preset' ? PresetToolPanel() : SelPanel())),
    E.xf ? XfHint() : null,
    E.traceChoose ? TraceChooser(E.traceChoose, { onPick: pickTraceSrc, onFile: pickTraceFile, onCancel: () => { E.traceChoose = null; draw(); } }) : null,
    E.tracePick ? TracePicker(E.tracePick, { onDone: finishTrace, onCancel: () => { E.tracePick = null; draw(); }, redraw: draw }) : null);
}
