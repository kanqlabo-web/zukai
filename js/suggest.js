// 提案モード（Googleドキュメントの「提案」と同じ考え方）
// 提案モードのあいだは、稿の中身（テマ友・図解・図・写真）の書き換えをサーバーに書かず、手元の下書き（db.js の overlay）に貯める。
// 自分の画面は書き換えたとおりに見え、その差は「提案」として works/{w}/suggestions に自動で保存される。
// 編集できる人は、稿のページの「提案」の欄で、重ねて表示して確かめ、承認（反映）か却下を選ぶ。
//
// データ：works/{w}/suggestions/{id} = {
//   draftId, trackId, by: { name, email }, ts, updatedAt, note（一言）, state: 'open' | 'closed',
//   changes: [ { path, op: 'set', data, existed } | { path, op: 'remove' } | { path, op: 'update', fields: [ { k, v, b, del } ] } ],
//   done, skip（承認・却下した数）, handledBy, handledAt }
//   fields の k は 'items.abc.text' のような点区切りの項目、v は提案の値（del なら消す）、b は提案を始めたときの値（ほかの人の書き換えに気づくため）
// 1人・1つの稿につき、開いている提案は1つ。提案モードを続けると、その提案が書き換わっていく。
// 提案を出せるのは、編集できる人（オーナー・編集者。切り替えて使う）と、閲覧者（提案可）（2.81.0〜。いつも提案モード）。
// 閲覧者（提案可）は works の suggesters に入り、firestore.rules で自分の提案だけ書ける。承認・却下は編集できる人だけ。
// 提案モードでも、メンバー一覧・役の一覧・コメントなど稿の中身でないものは、そのまま保存される。
import { h } from './vdom.js';
import { db, overlay, getDeep, newId, DEL } from './db.js';
import { S, rerender, toast, fmtTime, flushAll } from './state.js';
import { P } from './model.js';
import { icon } from './icons.js';
import { confirmBox, ask } from './dialog.js';
import { StageSVG } from './stage.js';
import { workIndex } from './cast.js';
import { attrsOf, marksOf, runSpan, shiftMarks } from './richtext.js';
import { canEdit, onlySuggest } from './access.js';
import { Avatar, colorBy, myColor } from './people.js';

const KEY = 'zukai.suggest';
const META = ['updatedAt', 'updatedBy'];
const G = { mode: 'edit', w: null, mine: {}, notes: {}, ts: {}, saved: new Map(), paths: {}, timer: null, saving: null, off: null, tooBig: false, view: null, starting: false };
const me = () => ((S.user && S.user.email) || '').toLowerCase();
const meUser = () => ({ name: (S.user && S.user.name) || '', email: me() });
export const suggesting = () => G.mode === 'suggest';
export const viewingSuggestion = () => G.view;

const stable = (o) => (o == null ? 'null' : typeof o !== 'object' ? JSON.stringify(o) : Array.isArray(o) ? '[' + o.map(stable).join(',') + ']' : '{' + Object.keys(o).sort().map((k) => k + ':' + stable(o[k])).join(',') + '}');
const same = (a, b) => stable(a) === stable(b);
const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
const colName = (p) => p.split('/')[2];
const docId = (p) => p.split('/')[3];
function setKey(doc, k, v, del) {
  const parts = k.split('.');
  let o = doc;
  for (let i = 0; i < parts.length - 1; i++) { if (!o[parts[i]] || typeof o[parts[i]] !== 'object') o[parts[i]] = {}; o = o[parts[i]]; }
  if (del || v === undefined || v === null) delete o[parts[parts.length - 1]]; else o[parts[parts.length - 1]] = clone(v);
}
function withFields(doc, fields, which) {
  const out = clone(doc) || {};
  for (const f of fields) {
    if (which === 'b') setKey(out, f.k, f.b, f.b == null);
    else setKey(out, f.k, f.v, f.del);
  }
  return out;
}

// ---------- 始める・やめる ----------
// 書いている途中の欄から離れる（手元の文字を画面に残さないように）
function leaveField() { const a = document.activeElement; if (a && a.blur && a !== document.body) a.blur(); }
function remember(w) { try { if (w) localStorage.setItem(KEY, w); else localStorage.removeItem(KEY); } catch (e) { /* 覚えられない */ } }

export async function startSuggest(w) {
  if (G.mode === 'suggest' || G.starting) return;
  G.starting = true;
  try {
    stopView();
    leaveField();
    flushAll();
    await new Promise((r) => setTimeout(r, 50));
    // 自分がまだ開いている提案があれば、その続きから
    const mine = (await db.list(P.col(w, 'suggestions'), ['state', 'open']).catch(() => [])).filter((s) => s.by && s.by.email === me());
    const edits = [], base = [];
    Object.assign(G, { w, mine: {}, notes: {}, ts: {}, saved: new Map(), paths: {}, tooBig: false });
    for (const s of mine) {
      G.mine[s.draftId] = s.id; G.notes[s.draftId] = s.note || ''; G.ts[s.draftId] = s.ts || Date.now();
      G.paths[s.draftId] = [];
      for (const c of s.changes || []) {
        G.paths[s.draftId].push(c.path);
        if (c.op === 'remove') { edits.push([c.path, { del: true, set: null, patch: {} }]); base.push([c.path, await db.get(c.path).catch(() => null)]); }
        else if (c.op === 'set') { edits.push([c.path, { del: false, set: clone(c.data), patch: {} }]); base.push([c.path, null]); }
        else {
          const server = await db.get(c.path).catch(() => null);
          if (!server) continue;
          const patch = {};
          for (const f of c.fields || []) patch[f.k] = f.del ? DEL : clone(f.v);
          edits.push([c.path, { del: false, set: null, patch }]);
          base.push([c.path, withFields(server, c.fields || [], 'b')]);
        }
      }
    }
    PRE.clear();
    overlay.start(w, { edits, base });
    for (const [p] of edits) G.saved.set(p, overlay.rev(p));
    overlay.onChange(() => { clearTimeout(G.timer); G.timer = setTimeout(saveSoon, 1200); });
    G.off = db.watchList(P.col(w, 'suggestions'), ['state', 'open'], syncMine, () => {});
    G.mode = 'suggest';
    remember(w);
    toast('提案モードにしました。直しはすぐには反映されず、提案として残ります');
  } finally { G.starting = false; rerender(); }
}

export async function stopSuggest(quiet = false) {
  if (G.mode !== 'suggest') return;
  leaveField();
  flushAll();
  await new Promise((r) => setTimeout(r, 80));
  clearTimeout(G.timer);
  await save();
  const n = Object.keys(G.mine).length;
  if (G.off) { G.off(); G.off = null; }
  overlay.onChange(null);
  overlay.stop();
  PRE.clear();
  G.mode = 'edit';
  remember(null);
  if (!quiet) toast(n ? '編集モードに戻りました。提案は稿のページの「提案」に残っています' : '編集モードに戻りました');
  rerender();
}

// ページを移ったとき（app.js から）。別のライブラリーに移ったら提案モードを終える。再読み込みのあとは続きから
export function suggestRoute(r) {
  const w = r && r.params && r.params.w;
  if (G.view && !(r.name === 'draft' && r.params.d === G.view.draftId)) stopView();
  if (G.mode === 'suggest' && w !== G.w) { stopSuggest(true); return; }
  if (G.mode !== 'suggest' && w && r.name === 'draft') {
    let keep = '';
    try { keep = localStorage.getItem(KEY) || ''; } catch (e) { /* noop */ }
    if (keep === w) startSuggest(w);
  }
}

// ---------- 自分の提案を保存する ----------
async function saveSoon() { try { await save(); } catch (e) { toast('提案を保存できませんでした: ' + (e.message || e), 'error'); } }

function save() {
  const run = (G.saving || Promise.resolve()).then(saveNow);
  G.saving = run.catch(() => {});
  return run;
}

async function changesByDraft() {
  const out = {};
  for (const [p, e] of [...overlay.edits()]) {
    const server = await overlay.server(p);
    const base = overlay.base(p);
    const merged = overlay.merged(p, server);
    const did = colName(p) === 'drafts' ? docId(p) : ((merged || base || server || {}).draftId);
    if (!did) continue;
    const g = out[did] || (out[did] = { changes: [], paths: [] });
    g.paths.push(p);
    let ch = null;
    if (e.del) { if (server != null) ch = { path: p, op: 'remove' }; }
    else if (e.set) {
      const strip = (d) => { if (!d) return d; const o = { ...d }; for (const k of META) delete o[k]; return o; };
      if (!same(strip(server), strip(e.set))) ch = { path: p, op: 'set', data: clone(e.set), existed: server != null };
    } else {
      const fields = [];
      for (const [k, v] of Object.entries(e.patch)) {
        if (META.includes(k.split('.')[0])) continue;
        const cur = getDeep(server, k);
        const del = !!(v && v.__del);
        const empty = (x) => x == null || (Array.isArray(x) && !x.length) || (typeof x === 'object' && !Object.keys(x).length);
        if (del ? cur === undefined : same(cur, v) || (empty(cur) && empty(v))) continue;
        const b = getDeep(base, k);
        fields.push(del ? { k, del: true, b: b === undefined ? null : b } : { k, v, b: b === undefined ? null : b });
      }
      if (fields.length) ch = { path: p, op: 'update', fields };
    }
    if (ch) g.changes.push(ch);
  }
  return out;
}

async function saveNow() {
  if (G.mode !== 'suggest' || !G.w) return;
  const w = G.w;
  const revs = new Map([...overlay.edits().keys()].map((p) => [p, overlay.rev(p)]));
  const groups = await changesByDraft();
  for (const did of new Set([...Object.keys(groups), ...Object.keys(G.mine)])) {
    const g = groups[did];
    const sid = G.mine[did];
    if (!g || !g.changes.length) {
      if (sid) { await db.removeQuiet(P.doc(w, 'suggestions', sid)).catch(() => {}); delete G.mine[did]; }
      if (g) G.paths[did] = g.paths;
      if (g) for (const p of g.paths) G.saved.set(p, revs.get(p));
      continue;
    }
    const draft = (S.d.drafts || []).find((x) => x.id === did);
    const doc = { draftId: did, trackId: draft ? draft.trackId : '', by: meUser(), ts: G.ts[did] || Date.now(), updatedAt: Date.now(), note: G.notes[did] || '', state: 'open', changes: g.changes };
    if (JSON.stringify(doc).length > 900000) {
      if (!G.tooBig) toast('提案が大きすぎて保存できません（写真が多いときなど）。一部を編集モードで直すか、提案を分けてください', 'error', 6000);
      G.tooBig = true;
      continue;
    }
    G.tooBig = false;
    const id = sid || newId();
    G.mine[did] = id; G.ts[did] = doc.ts;
    await db.setQuiet(P.doc(w, 'suggestions', id), doc);
    G.paths[did] = g.paths;
    for (const p of g.paths) G.saved.set(p, revs.get(p));
  }
}

// ほかの人が承認・却下したら、その所はサーバーの内容に戻す（承認ならサーバーが提案のとおりになっている）
function syncMine(list) {
  if (G.mode !== 'suggest') return;
  const byId = new Map(list.map((s) => [s.id, s]));
  const drop = [];
  for (const [did, sid] of Object.entries(G.mine)) {
    const s = byId.get(sid);
    const remote = new Set(s ? (s.changes || []).map((c) => c.path) : []);
    for (const p of G.paths[did] || []) if (!remote.has(p) && overlay.has(p) && overlay.rev(p) === G.saved.get(p)) drop.push(p);
    if (!s) delete G.mine[did];
  }
  if (drop.length) overlay.drop(drop);
}

// 提案に一言を添える
export async function editNote(did) {
  const r = await ask({ title: '提案に一言を添える', fields: [{ key: 'note', label: '一言', type: 'textarea', value: G.notes[did] || '', placeholder: '例：3場の立ち位置を、前の場面に合わせました' }], ok: '保存' });
  if (!r) return;
  G.notes[did] = r.note;
  const sid = G.mine[did];
  if (sid) await db.updateQuiet(P.doc(G.w, 'suggestions', sid), { note: r.note }).catch(() => {});
  else toast('まだ直しがないので、直すと一緒に保存されます');
  rerender();
}

// ---------- ほかの人の提案を重ねて表示する ----------
function editsOf(s, docs) {
  const edits = [];
  for (const c of s.changes || []) {
    if (c.op === 'remove') edits.push([c.path, { del: true, set: null, patch: {} }]);
    else if (c.op === 'set') edits.push([c.path, { del: false, set: clone(c.data), patch: {} }]);
    else {
      const patch = {};
      for (const f of c.fields || []) patch[f.k] = f.del ? DEL : clone(f.v);
      if (docs && docs[c.path] == null) continue;
      edits.push([c.path, { del: false, set: null, patch }]);
    }
  }
  return edits;
}
export async function viewSuggestion(w, s) {
  if (G.mode === 'suggest') { toast('編集モードに戻ってから表示してください'); return; }
  leaveField();
  flushAll();
  const docs = {};
  for (const c of s.changes || []) if (c.op === 'update') docs[c.path] = await overlay.server(c.path);
  overlay.start(w, { ro: true, edits: editsOf(s, docs) });
  G.view = { id: s.id, draftId: s.draftId, w };
  rerender();
}
export function stopView() {
  if (!G.view) return;
  G.view = null;
  overlay.stop();
  rerender();
}

// ---------- 承認・却下 ----------
// まとまり：図解（blocks）の変更と、その中で新しく作った図・写真は一緒に扱う（図解だけ承認して図がない、とならないように）
export function unitsOf(s) {
  const ch = s.changes || [];
  const refIds = new Set(ch.filter((c) => ['diagrams', 'images'].includes(colName(c.path))).map((c) => docId(c.path)));
  const used = new Set();
  const units = [];
  const refsIn = (v, out) => { if (typeof v === 'string') { if (refIds.has(v)) out.add(v); } else if (v && typeof v === 'object') for (const k in v) refsIn(v[k], out); return out; };
  for (const c of ch.filter((x) => colName(x.path) === 'drafts')) { units.push({ key: c.path, main: c, extra: [] }); used.add(c.path); }
  for (const c of ch.filter((x) => colName(x.path) === 'blocks')) {
    const refs = refsIn(c.op === 'set' ? c.data : (c.fields || []).map((f) => f.v), new Set());
    const extra = ch.filter((x) => !used.has(x.path) && x !== c && refs.has(docId(x.path)) && x.op === 'set');
    for (const x of extra) used.add(x.path);
    used.add(c.path);
    units.push({ key: c.path, main: c, extra });
  }
  for (const c of ch) if (!used.has(c.path)) units.push({ key: c.path, main: c, extra: [] });
  return units;
}

export async function approve(w, s, units) {
  if (G.mode === 'suggest') { toast('編集モードに戻ってから承認してください'); return; }
  if (G.view) stopView();
  const list = units.flatMap((u) => [u.main, ...u.extra]);
  const ops = [], clash = [], gone = [];
  for (const c of list) {
    const cur = await db.get(c.path).catch(() => null);
    if (c.op === 'remove') { if (cur) ops.push({ op: 'remove', path: c.path }); continue; }
    if (c.op === 'set') {
      if (cur && !c.existed) clash.push(c);
      ops.push({ op: 'set', path: c.path, data: c.data });
      continue;
    }
    if (!cur) { gone.push(c); continue; }
    const patch = {}, merged = {};
    // 図解の文章は、提案のあとに書き直されていても、その書き直しを残して提案の直しだけを足し引きする
    for (const f of c.fields || []) {
      const m = colName(c.path) === 'blocks' && /^(items\.[^.]+)\.text$/.exec(f.k);
      const now = m && getDeep(cur, f.k);
      if (!m || f.del || typeof now !== 'string' || typeof f.b !== 'string' || typeof f.v !== 'string' || now === f.b || now === f.v) continue;
      const mk = (c.fields || []).find((x) => x.k === m[1] + '.marks');
      const curMarks = getDeep(cur, m[1] + '.marks') || [];
      const r = mergeNote(f.b, f.v, mk ? mk.v || [] : shiftMarks(now, f.v, curMarks), now, curMarks);
      merged[f.k] = r.text; merged[m[1] + '.marks'] = r.marks;
    }
    for (const f of c.fields || []) {
      if (f.k in merged) continue;
      const now = getDeep(cur, f.k);
      const want = f.del ? undefined : f.v;
      if (!same(now === undefined ? null : now, f.b) && !same(now, want)) clash.push(c);
      patch[f.k] = f.del ? DEL : f.v;
    }
    Object.assign(patch, merged);
    if (colName(c.path) === 'drafts') Object.assign(patch, { updatedAt: Date.now(), updatedBy: (S.user && S.user.name) || '' });
    ops.push({ op: 'update', path: c.path, data: patch });
  }
  if (clash.length || gone.length) {
    const msg = [clash.length ? '提案のあとに、ほかの人が同じところを書き換えています。承認すると、その書き換えは提案の内容で上書きされます。' : '',
      gone.length ? `提案した所のうち ${gone.length} か所は、もう消されているので反映できません。` : ''].filter(Boolean).join('\n');
    if (!(await confirmBox(msg, { title: '承認の確認', ok: '承認する' }))) return;
  }
  try {
    if (ops.length) await db.batch(ops);
  } catch (e) { toast('反映できませんでした: ' + (e.message || e), 'error'); return; }
  await handled(w, s, list, 'done');
  toast('提案を反映しました（元に戻すで取り消せます）');
}

export async function reject(w, s, units, ok = false) {
  if (!ok && !(await confirmBox('この提案を却下します。提案の内容は反映されず、消えます。', { title: '却下の確認', ok: '却下する', danger: true }))) return;
  if (G.view) stopView();
  await handled(w, s, units.flatMap((u) => [u.main, ...u.extra]), 'skip');
}

async function handled(w, s, list, how) {
  const paths = new Set(list.map((c) => c.path));
  const rest = (s.changes || []).filter((c) => !paths.has(c.path));
  const patch = { changes: rest, handledBy: meUser(), handledAt: Date.now() };
  patch[how] = (s[how] || 0) + list.length;
  if (!rest.length) patch.state = 'closed';
  try { await db.updateQuiet(P.doc(w, 'suggestions', s.id), patch); } catch (e) { toast('提案の記録を書き換えられませんでした: ' + (e.message || e), 'error'); }
}

// 自分の提案を取り下げる
export async function withdraw(w, s) {
  if (!(await confirmBox('この提案を取り下げます。提案の内容は消えます。', { title: '取り下げの確認', ok: '取り下げる', danger: true }))) return;
  if (G.mode === 'suggest' && G.mine[s.draftId] === s.id) {
    const paths = G.paths[s.draftId] || [];
    delete G.mine[s.draftId];
    overlay.drop(paths);
  }
  await db.removeQuiet(P.doc(w, 'suggestions', s.id)).catch((e) => toast('取り下げられませんでした: ' + (e.message || e), 'error'));
}

// ---------- 画面 ----------
// 稿のページの右上：編集 / 提案 の切り替え（Googleドキュメントの「編集中・提案中」と同じ場所の考え方）
export function ModeSwitch(w) {
  const on = G.mode === 'suggest';
  if (S.d.work && onlySuggest(S.d.work)) return h('span', { class: 'btn mode-switch is-suggest is-fixed', title: '閲覧者（提案可）なので、直しは提案として出します。反映は編集できる人が承認したときです' }, icon('comment', 16), '提案中');
  return h('button', {
    class: 'btn mode-switch' + (on ? ' is-suggest' : ''),
    title: on ? '提案モード：直しは提案として残り、承認されると反映されます。押すと編集モードに戻ります' : '編集モード：直しはすぐに反映されます。押すと提案モードにします',
    disabled: G.starting,
    onclick: () => (on ? stopSuggest() : startSuggest(w)),
  }, icon(on ? 'comment' : 'pencil', 16), on ? '提案中' : '編集中');
}

// どのページでも上に出す帯（提案モード・提案を重ねて表示しているとき）
export function SuggestBanner() {
  if (G.view) {
    const s = (S.d.suggestions || []).find((x) => x.id === G.view.id);
    const who = s && s.by ? s.by.name || s.by.email : '';
    return h('div', { class: 'sg-banner is-view' },
      h('span', null, h('strong', null, `${who}さんの提案`), 'を重ねて表示しています（緑の枠が提案のある所。このあいだは書き換えられません）'),
      s && S.d.work && canEdit(S.d.work) ? h('button', { class: 'btn small primary', onclick: () => approve(G.view.w, s, unitsOf(s)) }, 'すべて承認') : null,
      s && S.d.work && canEdit(S.d.work) ? h('button', { class: 'btn small', onclick: () => reject(G.view.w, s, unitsOf(s)) }, 'すべて却下') : null,
      h('button', { class: 'btn small', onclick: stopView }, '表示をやめる'));
  }
  if (G.mode !== 'suggest') return null;
  const did = S.route && S.route.name === 'draft' ? S.route.params.d : null;
  return h('div', { class: 'sg-banner' },
    h('span', null, h('strong', null, '提案モード'), h('span', { class: 'sg-long' }, '：直しはすぐには反映されず、提案として残ります。承認されると反映されます')),
    did ? h('button', { class: 'btn small sg-long', onclick: () => editNote(did) }, G.notes[did] ? '一言を直す' : '一言を添える') : null,
    S.d.work && onlySuggest(S.d.work)
      ? (did ? h('a', { class: 'btn small', href: `#/w/${G.w}/print/d/${did}` }, '閲覧用の表示') : null)
      : h('button', { class: 'btn small', onclick: () => stopSuggest() }, '編集モードに戻る'));
}

// 提案のある所に印を付けるか（稿のページの図解のカード）
// 提案のある文書（自分の提案モードの下書き、または開いている提案）
function touchedPaths() {
  const st = overlay.state();
  if (st.on && !st.ro) {
    // 最終更新の記録（updatedAt など）だけの書き換えは、提案に数えない
    const real = (e) => e.del || e.set || Object.keys(e.patch).some((k) => !META.includes(k.split('.')[0]));
    return new Map([...overlay.edits()].filter(([, e]) => real(e)).map(([p]) => [p, myColor()]));
  }
  const d = S.route && S.route.params && S.route.params.d;
  const out = new Map(); // 文書 → 提案した人の色（何人もいるときは先の人）
  for (const s of openHere(d)) for (const c of s.changes || []) if (!out.has(c.path)) out.set(c.path, colorBy(s.by));
  return out;
}
const openHere = (d) => (S.d.suggestions || []).filter((s) => s.draftId === d && s.state === 'open' && (s.changes || []).length && (!G.view || G.view.id === s.id));
// 印を付けるなら、提案した人の色を返す
export function markedBlock(w, b) {
  const t = touchedPaths();
  const own = t.get(P.doc(w, 'blocks', b.id));
  if (own) return own;
  for (const it of Object.values(b.items || {})) {
    const c = it && it.refId && (t.get(P.doc(w, 'diagrams', it.refId)) || t.get(P.doc(w, 'images', it.refId)));
    if (c) return c;
  }
  return '';
}
export function markedScript(w, d) { return touchedPaths().get(P.doc(w, 'drafts', d)) || ''; }

// ---------- 本文の中に出す（Googleドキュメントと同じく、消す所は取り消し線、足す所は緑の文字） ----------
// 図解の文章（items の text）の、提案の前と後。なければ null
export function noteDiff(w, b, itId) {
  const path = P.doc(w, 'blocks', b.id);
  const textOf = (doc) => { const it = doc && doc.items && doc.items[itId]; return it ? it.text || '' : ''; };
  const st = overlay.state();
  if (st.on && !st.ro) {
    const base = overlay.has(path) ? overlay.base(path) : PRE.get(path);
    if (base === undefined) return null;
    const from = textOf(base), to = textOf(b);
    return from !== to ? { from, to, plan: planOf(to, from, to, true), color: myColor() } : null;
  }
  for (const s of openHere(S.route.params.d)) {
    for (const c of s.changes || []) {
      if (c.path !== path) continue;
      let from, to;
      if (c.op === 'update') { from = textOf(withFields(b, c.fields, 'b')); to = textOf(withFields(b, c.fields, 'v')); }
      else if (c.op === 'set') { from = c.existed ? textOf(b) : ''; to = textOf(c.data); }
      else { from = textOf(b); to = ''; }
      // 編集モードで直しているときは、今の文字（ほかの人が書き直したあと）に提案を重ねる
      if (from !== to) return { from, to, plan: st.on ? null : planOf(from, to, textOf(b)), color: colorBy(s.by) };
    }
  }
  return null;
}
// 提案モードで書いている欄の中身：今の文字（飾り付き）に、足した文字を緑、消した文字を取り消し線で差し込む
// 消した文字は data-ghost（richtext.js が中身に数えない・カーソルが入らない）
// insFirst：同じところで消して足すとき、足すほうを先に並べる
function charOps(a, b, insFirst = false) {
  // 前後の同じところは比べない（長い文章でも、打つたびに重くならないように）
  const [pre, del, ins, post] = charDiff(a, b);
  const eq = (t) => new Array(t.length).fill('e');
  const n = del.length, m = ins.length;
  if (n * m > 4000000) return [...eq(pre), ...(insFirst ? [...new Array(m).fill('i'), ...new Array(n).fill('d')] : [...new Array(n).fill('d'), ...new Array(m).fill('i')]), ...eq(post)];
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = del[i] === ins[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && del[i] === ins[j]) { ops.push('e'); i++; j++; }
    // 消す文字を先に（取り消し線の文字のあとに、足した緑の文字が続く。Googleドキュメントと同じ）
    else if (i < n && (j >= m || (insFirst ? L[i + 1][j] > L[i][j + 1] : L[i + 1][j] >= L[i][j + 1]))) { ops.push('d'); i++; }
    else { ops.push('i'); j++; }
  }
  return [...eq(pre), ...ops, ...eq(post)];
}
// base → to の直しを、今の文字 cur（base をさらに書き直したもの）に重ねる
// gone[j]：cur の j 文字目を消す / add：Map(cur での位置 → 足す文字の、to での番号の並び) / src[j]：cur の j 文字目にあたる to の番号（なければ -1）
function planOf(base, to, cur, insFirst) {
  const n = base.length;
  const at = new Array(n), kept = new Array(n).fill(false);
  let i = 0, j = 0;
  for (const op of charOps(base, cur)) {
    if (op === 'i') { j++; continue; }
    at[i] = j;
    if (op === 'e') { kept[i] = true; j++; }
    i++;
  }
  const gone = new Array(cur.length).fill(false), src = new Array(cur.length).fill(-1), add = new Map();
  i = 0; let k = 0;
  for (const op of charOps(base, to, insFirst)) {
    if (op === 'i') {
      const p = i ? at[i - 1] + (kept[i - 1] ? 1 : 0) : 0;
      if (!add.has(p)) add.set(p, []);
      add.get(p).push(k++);
    } else {
      if (kept[i]) { if (op === 'd') gone[at[i]] = true; else src[at[i]] = k; }
      if (op === 'e') k++;
      i++;
    }
  }
  return { gone, src, add };
}
// 承認するとき：提案のあとに書き直された文章に、提案の直しだけを足し引きする（文字の飾りも）
function mergeNote(base, to, toMarks, cur, curMarks) {
  const pl = planOf(base, to, cur), T = attrsOf(to, toMarks), U = attrsOf(cur, curMarks);
  let text = '';
  const c = [], bg = [], b = [];
  const push = (ch, A, x) => { text += ch; c.push(A.c[x] || null); bg.push(A.bg[x] || null); b.push(A.b[x] || null); };
  for (let j = 0; j <= cur.length; j++) {
    for (const x of pl.add.get(j) || []) push(to[x], T, x);
    if (j < cur.length && !pl.gone[j]) { if (pl.src[j] >= 0) push(cur[j], T, pl.src[j]); else push(cur[j], U, j); }
  }
  return { text, marks: marksOf(c, bg, b) };
}
// 提案のある文章の欄の中身。own：自分の提案モード（欄の文字＝提案のあと）。そうでなければ編集モード（欄の文字＝今の文字）
// 欄の文字でないもの（own なら消した文字、編集モードなら足す文字）は data-ghost で差し込む（richtext.js が中身に数えない）
export function liveLines(text, marks, df, own, lineCls) {
  const pl = df.plan, other = own ? df.from : df.to;
  // own のときの plan は「提案のあと → 前」なので、gone＝足した文字、add＝消した文字
  const at = attrsOf(text, marks);
  const ghost = (p, kids) => {
    const g = pl.add.get(p);
    if (!g) return;
    const t = g.map((x) => other[x]).join('');
    kids.push(h(own ? 'del' : 'ins', { class: own ? 'sg-ghost' : 'sg-ghost-ins', 'data-ghost': '1', contenteditable: 'false' }, t));
    // 消した文字のすぐあとで打てるように、カーソルの置き場（幅のない文字）を足す
    if (own) kids.push(h('span', { class: 'sg-ins-run', 'data-anchor': '1' }, '\u200b'));
  };
  const mark = own ? 'sg-ins-run' : 'sg-del-run';
  let pos = 0;
  return text.split('\n').map((ln, li) => {
    const st = pos, en = st + ln.length;
    pos = en + 1;
    const kids = [];
    let k = st;
    while (k < en) {
      ghost(k, kids);
      let e = k + 1;
      while (e < en && !pl.add.has(e) && at.c[e] === at.c[k] && at.bg[e] === at.bg[k] && at.b[e] === at.b[k] && pl.gone[e] === pl.gone[k]) e++;
      kids.push(runSpan(text, { s: k, e, c: at.c[k], bg: at.bg[k], b: at.b[k] }, pl.gone[k] ? { class: mark } : {}));
      k = e;
    }
    ghost(en, kids);
    if (en === st) kids.push(h('br'));
    return h('div', { class: 'rl' + (lineCls ? lineCls(li) : ''), style: { '--sg': df.color } }, kids);
  });
}
// 打ち始めてから下書き（overlay）に入るまで（保存は少し待ってから）のあいだも、前の文字と比べられるように控える
const PRE = new Map();
export function rememberBase(w, b) {
  if (G.mode !== 'suggest') return;
  const path = P.doc(w, 'blocks', b.id);
  if (!overlay.has(path) && !PRE.has(path)) PRE.set(path, clone(b));
}
export function InlineDiff(from, to) {
  const out = [];
  for (const x of lineDiff(from, to)) {
    if (out.length) out.push('\n');
    if (x.t === 'eq') { out.push(x.a); continue; }
    const [pre, del, ins, post] = charDiff(x.a, x.b);
    out.push(pre, del ? h('del', { class: 'sg-del' }, del) : null, ins ? h('ins', { class: 'sg-ins' }, ins) : null, post);
  }
  return out;
}
// ---------- 右のカード（コメントと同じ列に、付けた所の高さで並べる。comments.js から使う） ----------
const fineP = () => !!(window.matchMedia && window.matchMedia('(any-pointer: fine)').matches);
export const sideWide = () => window.innerWidth > (fineP() ? 700 : 1100);
function scriptAt(c) {
  const f = (c.fields || []).find((x) => x.k === 'script');
  if (!f) return null;
  const cur = curDoc(c.path) || {};
  const before = String(withFields(cur, c.fields, 'b').script || ''), after = String(withFields(cur, c.fields, 'v').script || '');
  const [pre] = charDiff(before, after);
  const shown = String(cur.script || '');
  let p = Math.min(pre.length, shown.length);
  let s = shown.lastIndexOf('\n', p - 1) + 1;
  let e = shown.indexOf('\n', p); if (e < 0) e = shown.length;
  while (s >= e && e < shown.length) { s = e + 1; e = shown.indexOf('\n', s); if (e < 0) e = shown.length; }
  return s < e ? { k: 'script', s, e, q: shown.slice(s, e) } : null;
}
function unitAt(s, u) {
  const c = u.main, col = colName(c.path), id = docId(c.path);
  if (col === 'blocks') return { k: 'block', b: id };
  if (col === 'drafts') return scriptAt(c);
  const b = blockOfRef(id);
  if (!b) return null;
  const it = Object.entries(b.items || {}).find(([, x]) => x && x.refId === id);
  return it ? { k: 'fig', b: b.id, it: it[0] } : { k: 'block', b: b.id };
}
function Who(by, ts) {
  const n = (by && (by.name || by.email)) || '名前なし';
  return h('div', { class: 'cmt-who' }, Avatar(by),
    h('div', { class: 'cmt-who-text' }, h('span', { class: 'cmt-name' }, n), h('span', { class: 'cmt-time' }, fmtTime(ts))));
}
// 自分の提案のうち、このまとまりだけ取り消す
async function withdrawUnit(w, s, u) {
  const paths = new Set([u.main, ...u.extra].map((c) => c.path));
  if (G.mode === 'suggest' && G.mine[s.draftId] === s.id) { overlay.drop([...paths]); return; }
  const rest = (s.changes || []).filter((c) => !paths.has(c.path));
  try {
    if (rest.length) await db.updateQuiet(P.doc(w, 'suggestions', s.id), { changes: rest, updatedAt: Date.now() });
    else await db.removeQuiet(P.doc(w, 'suggestions', s.id));
  } catch (e) { toast('取り消せませんでした: ' + (e.message || e), 'error'); }
}
const CHECK = () => h('svg', { class: 'ico', viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, h('path', { d: 'M5 12.5l4.5 4.5L19 7.5' }));
export function sideCards() {
  // 変換中の文字（::highlight）は、ページ全体の変数から自分の色をもらう
  document.documentElement.style.setProperty('--sg-me', myColor());
  if (!S.route || S.route.name !== 'draft' || !S.d.work) return [];
  const w = S.route.params.w, d = S.route.params.d;
  const judge = canEdit(S.d.work) && G.mode !== 'suggest';
  const out = [];
  for (const s of openHere(d)) {
    const mine = s.by && s.by.email === me();
    for (const u of unitsOf(s)) {
      const id = `sg:${s.id}:${u.key}`;
      const rows = [u.main, ...u.extra].flatMap((c) => describe(c, true));
      const node = h('div', { key: id, 'data-cid': id, class: 'cmt-card sg-card', style: { '--sg': colorBy(s.by) } },
        h('span', { class: 'cmt-bubble', 'aria-hidden': 'true' }, Avatar(s.by), h('span', { class: 'cmt-n' }, icon('pencil', 9))),
        h('div', { class: 'cmt-msg-head' }, Who(s.by, s.updatedAt || s.ts),
          judge ? h('button', { class: 'icon-btn sg-ok', title: '提案を承認', 'aria-label': '提案を承認', onclick: (e) => { e.stopPropagation(); approve(w, s, [u]); } }, CHECK()) : null,
          judge || mine ? h('button', { class: 'icon-btn sg-ng', title: mine && !judge ? '提案を取り消す' : '提案を却下', 'aria-label': mine && !judge ? '提案を取り消す' : '提案を却下', onclick: (e) => { e.stopPropagation(); if (mine && !judge) withdrawUnit(w, s, u); else reject(w, s, [u], true); } }, icon('close', 18)) : null),
        rows.map((r, k) => h('div', { key: k, class: 'sg-row' }, r.sum || h('div', { class: 'sg-title' }, r.title), r.body || null)),
        s.note ? h('div', { class: 'mv-quote small' }, s.note) : null);
      out.push({ id, at: unitAt(s, u), node });
    }
  }
  return out;
}
export const sideCount = () => (S.route && S.route.name === 'draft' ? openHere(S.route.params.d).length : 0);

// 文章の違い（行ごとに比べ、変わった行の中は前後の同じところを除いて色を付ける）
function lineDiff(a, b) {
  const A = String(a || '').split('\n'), B = String(b || '').split('\n');
  if (A.length * B.length > 400000) return [{ t: 'chg', a: String(a || ''), b: String(b || '') }];
  const n = A.length, m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { out.push({ t: 'eq', a: A[i] }); i++; j++; }
    else {
      const del = [], ins = [];
      while (i < n && (j >= m || L[i + 1][j] >= L[i][j + 1]) && !(j < m && A[i] === B[j])) del.push(A[i++]);
      while (j < m && (i >= n || L[i][j + 1] > L[i + 1][j]) && !(i < n && A[i] === B[j])) ins.push(B[j++]);
      if (!del.length && !ins.length) { if (i < n) del.push(A[i++]); else ins.push(B[j++]); }
      out.push({ t: 'chg', a: del.join('\n'), b: ins.join('\n') });
    }
  }
  return out;
}
function charDiff(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  return [a.slice(0, p), a.slice(p, a.length - q), b.slice(p, b.length - q), a.slice(a.length - q)];
}
export function TextDiff(a, b) { return TextDiffFull(a, b); }
function TextDiffFull(a, b) {
  const parts = lineDiff(a, b);
  const rows = [];
  parts.forEach((x, k) => {
    if (x.t === 'eq') {
      const near = (parts[k - 1] && parts[k - 1].t === 'chg') || (parts[k + 1] && parts[k + 1].t === 'chg');
      if (near) rows.push(h('div', { class: 'sg-ctx' }, x.a || ' '));
      else if (rows.length && rows[rows.length - 1] !== '…') rows.push('…');
      return;
    }
    const [pre, del, ins, post] = charDiff(x.a, x.b);
    rows.push(h('div', { class: 'sg-line' }, pre, del ? h('del', { class: 'sg-del' }, del) : null, ins ? h('ins', { class: 'sg-ins' }, ins) : null, post));
  });
  while (rows[0] === '…') rows.shift();
  while (rows[rows.length - 1] === '…') rows.pop();
  return h('div', { class: 'sg-diff' }, rows.map((r) => (r === '…' ? h('div', { class: 'sg-gap muted' }, '…') : r)));
}

const ITEM = { text: '文章', diagram: '図', image: '写真' };
const cueOf = (b) => (b && (b.cue || (b.anchor && b.anchor.text))) || '';
function blockOfRef(id) { return (S.d.blocks || []).find((b) => Object.values(b.items || {}).some((it) => it && it.refId === id)); }
const curDoc = (path) => {
  const c = colName(path), id = docId(path);
  if (c === 'drafts') return (S.d.drafts || []).find((x) => x.id === id) || null;
  const x = (S.d[c] || []).find((y) => y.id === id);
  if (!x) return null;
  const { id: _i, ...rest } = x;
  return rest;
};
function thumbs(beforeShapes, afterShapes) {
  const ix = workIndex(S.d.work);
  return h('div', { class: 'sg-thumbs' },
    beforeShapes ? h('figure', null, StageSVG(beforeShapes, { cls: 'stage sg-stage', idx: ix }), h('figcaption', { class: 'muted small' }, '今')) : null,
    afterShapes ? h('figure', null, StageSVG(afterShapes, { cls: 'stage sg-stage', idx: ix }), h('figcaption', { class: 'muted small' }, '提案')) : null);
}
function itemList(items) { return Object.entries(items || {}).map(([id, it]) => ({ id, ...it })).sort((a, b) => (a.order || 0) - (b.order || 0)); }

// 1つの変更の説明（見出しと中身）
// 「置換: 「A」を「B」に」のような一行（Googleドキュメントの提案のカードと同じ）
function Summary(head, a, b) {
  const lim = (t) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > 40 ? t.slice(0, 40) + '…' : t; };
  const parts = lineDiff(a, b).filter((x) => x.t === 'chg').slice(0, 3).map((x) => {
    const [, del, ins] = charDiff(x.a, x.b);
    if (del && ins) return h('div', { class: 'sg-sum' }, h('b', null, '置換: '), h('i', null, `「${lim(del)}」を「${lim(ins)}」に`));
    if (ins) return h('div', { class: 'sg-sum' }, h('b', null, '追加: '), h('i', null, `「${lim(ins)}」`));
    return h('div', { class: 'sg-sum' }, h('b', null, '削除: '), h('i', null, `「${lim(del)}」`));
  });
  return h('div', null, head ? h('div', { class: 'sg-title muted small' }, head) : null, parts);
}
function describe(c, compact = false) {
  const TextDiff = compact ? (a, b) => Summary('', a, b) : TextDiffFull;
  const col = colName(c.path), id = docId(c.path);
  const cur = curDoc(c.path);
  const before = c.op === 'update' ? withFields(cur, c.fields, 'b') : c.op === 'set' ? (c.existed ? cur : null) : cur;
  const after = c.op === 'update' ? withFields(cur, c.fields, 'v') : c.op === 'set' ? c.data : null;
  if (col === 'drafts') {
    const out = [];
    const keys = new Set((c.fields || []).map((f) => f.k.split('.')[0]));
    if (c.op !== 'update') return [{ title: '稿の中身' }];
    if (keys.has('script')) out.push({ title: 'テマ友', body: TextDiff(before.script, after.script) });
    if (keys.has('scriptMarks') && !keys.has('script')) out.push({ title: 'テマ友の文字の色・太字' });
    if (keys.has('zukaikko')) out.push({ title: '図解っ子', body: TextDiff(before.zukaikko, after.zukaikko) });
    if (keys.has('theme')) out.push({ title: '表現したいこと', body: TextDiff(before.theme, after.theme) });
    if (keys.has('label') || keys.has('no')) out.push({ title: '稿の名前' });
    const rest = [...keys].filter((k) => !['script', 'scriptMarks', 'zukaikko', 'theme', 'label', 'no'].includes(k));
    if (rest.length) out.push({ title: '稿のそのほかの設定' });
    return out;
  }
  if (col === 'blocks') {
    const cue = cueOf(after) || cueOf(before);
    const head = cue ? `《${cue}》の図解` : '図解';
    if (c.op === 'remove') return [{ title: head + 'を消す' }];
    if (!before) return [{ title: head + 'を足す', body: h('div', { class: 'sg-diff' }, itemList(after.items).map((it) => h('div', { class: 'sg-line' }, h('ins', { class: 'sg-ins' }, it.kind === 'text' ? it.text || '（空の文章）' : `［${ITEM[it.kind] || it.kind}］`)))) }];
    const out = [];
    if (cueOf(before) !== cueOf(after) || !same(before.anchor && before.anchor.text, after.anchor && after.anchor.text)) out.push({ title: `${head}：タイミング`, body: TextDiff(cueOf(before), cueOf(after)) });
    const bi = before.items || {}, ai = after.items || {};
    let order = false;
    for (const k of new Set([...Object.keys(bi), ...Object.keys(ai)])) {
      const x = bi[k], y = ai[k];
      if (same(x, y)) continue;
      const kind = ITEM[(y || x || {}).kind] || '項目';
      if (!x) out.push({ title: `${head}：${kind}を足す`, body: y.kind === 'text' ? TextDiff('', y.text) : null });
      else if (!y) out.push({ title: `${head}：${kind}を消す`, body: x.kind === 'text' ? TextDiff(x.text, '') : null });
      else {
        if ((x.text || '') !== (y.text || '')) out.push({ title: `${head}：${kind}`, body: TextDiff(x.text, y.text) });
        else if (!same(x.marks, y.marks)) out.push({ title: `${head}：${kind}の文字の色・太字` });
        const { order: o1, text: t1, marks: m1, ...r1 } = x, { order: o2, text: t2, marks: m2, ...r2 } = y;
        if (o1 !== o2) order = true;
        if (!same(r1, r2)) out.push({ title: `${head}：${kind}の大きさ・並べ方` });
      }
    }
    if (order) out.push({ title: `${head}：並べ替え` });
    const { items: _a, anchor: _b, cue: _c, anchorEnd: _d, ...rb } = before, { items: _e, anchor: _f, cue: _g, anchorEnd: _h, ...ra } = after;
    for (const k of META) { delete rb[k]; delete ra[k]; }
    if (!same(rb, ra) || !same(before.anchorEnd, after.anchorEnd)) out.push({ title: `${head}：そのほか` });
    return out.length ? out : [{ title: head }];
  }
  if (col === 'diagrams') {
    const b = blockOfRef(id);
    const head = b ? `《${cueOf(b)}》の図` : '図';
    if (c.op === 'remove') return [{ title: head + 'を消す', body: before ? thumbs(before.shapes || {}, null) : null }];
    if (!before) return [{ title: head + 'を足す', body: thumbs(null, after.shapes || {}) }];
    const n = new Set([...Object.keys(before.shapes || {}), ...Object.keys(after.shapes || {})].filter((k) => !same((before.shapes || {})[k], (after.shapes || {})[k]))).size;
    return [{ title: `${head}${n ? `（${n}個の図形）` : ''}`, body: thumbs(before.shapes || {}, after.shapes || {}) }];
  }
  if (col === 'images') {
    const b = blockOfRef(id);
    const head = b ? `《${cueOf(b)}》の写真` : '写真';
    if (c.op === 'remove') return [{ title: head + 'を消す' }];
    const img = after && after.data ? h('img', { class: 'sg-img', src: after.data, alt: '' }) : null;
    return [{ title: before ? head + 'を変える' : head + 'を足す', body: img }];
  }
  return [{ title: '稿の中身' }];
}

// 稿のページの「提案」の欄
export function SuggestBar(w, d) {
  if (sideWide()) return null; // 広い画面では、右のカード（コメントと同じ列）に出す
  const list = (S.d.suggestions || []).filter((s) => s.draftId === d && s.state === 'open' && (s.changes || []).length).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!list.length) return null;
  const busy = G.mode === 'suggest';
  const judge = !!(S.d.work && canEdit(S.d.work)); // 承認・却下は編集できる人だけ
  const lock = busy ? { disabled: true, title: judge ? '編集モードに戻ると、承認・却下・表示ができます' : '提案モードのあいだは、ほかの提案を重ねて表示できません' } : {};
  return h('details', { class: 'sg-bar', open: true },
    h('summary', null, h('strong', null, `提案 ${list.length}件`),
      h('span', { class: 'muted small' }, '　「重ねて表示」で稿のページに重ねて確かめ、承認すると反映されます')),
    h('ul', { class: 'sg-items' }, list.map((s) => {
      const mine = s.by && s.by.email === me();
      const viewing = G.view && G.view.id === s.id;
      const units = unitsOf(s);
      return h('li', { key: s.id, class: viewing ? 'is-viewing' : '' },
        h('div', { class: 'sg-head' },
          h('div', { class: 'grow' },
            h('div', { class: 'small muted' }, `${fmtTime(s.updatedAt || s.ts)}　${(s.by && (s.by.name || s.by.email)) || '（名前なし）'}${mine ? '（自分）' : ''}`),
            s.note ? h('div', { class: 'mv-quote' }, s.note) : null),
          h('div', { class: 'mv-item-btns' },
            viewing ? h('button', { class: 'btn small', onclick: stopView }, '表示をやめる')
              : h('button', { class: 'btn small', ...lock, onclick: () => viewSuggestion(w, s) }, '重ねて表示'),
            judge ? h('button', { class: 'btn small primary', ...lock, onclick: () => approve(w, s, units) }, 'すべて承認') : null,
            judge ? h('button', { class: 'btn small', ...lock, onclick: () => reject(w, s, units) }, 'すべて却下') : null,
            mine ? h('button', { class: 'btn small', onclick: () => withdraw(w, s) }, '取り下げる') : null)),
        h('ul', { class: 'sg-units' }, units.map((u) => {
          const rows = [u.main, ...u.extra].flatMap(describe);
          return h('li', { key: u.key },
            h('div', { class: 'grow' }, rows.map((r, k) => h('div', { key: k, class: 'sg-row' }, h('div', { class: 'sg-title' }, r.title), r.body || null))),
            judge && units.length > 1 ? h('div', { class: 'sg-unit-btns' },
              h('button', { class: 'icon-btn', ...lock, title: busy ? lock.title : 'ここだけ承認', 'aria-label': 'ここだけ承認', onclick: () => approve(w, s, [u]) }, icon('check', 16)),
              h('button', { class: 'icon-btn', ...lock, title: busy ? lock.title : 'ここだけ却下', 'aria-label': 'ここだけ却下', onclick: () => reject(w, s, [u], true) }, icon('close', 16))) : null);
        })));
    })));
}
