// データ保存の窓口。Firebase（共有）とデモ（このブラウザのみ）を切り替える。
import { firebaseConfig } from './firebase-config.js';

export const DEL = { __del: true };
let impl = null;
export let mode = 'local';

export async function initDB() {
  if (firebaseConfig && firebaseConfig.apiKey) {
    impl = await import('./db-firebase.js');
    mode = 'firebase';
  } else {
    impl = await import('./db-local.js');
    mode = 'local';
  }
  await impl.init(firebaseConfig, DEL);
}

// Firestore は undefined を保存できないので取り除く
function clean(v) {
  if (v === DEL) return v;
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k in v) if (v[k] !== undefined) o[k] = clean(v[k]);
    return o;
  }
  return v;
}

let errorHandler = (e) => console.error(e);
export function onDBError(fn) { errorHandler = fn; }
function guard(p) { return p.catch((e) => { errorHandler(e); throw e; }); }

// 保存はここを通る。提案モード（suggest.js）のあいだは、稿の中身をサーバーに書かず手元の下書き（OV）に書く
const raw = {
  set: (path, data) => (inOv(path) ? ovWrite([{ op: 'set', path, data: clean(data) }]) : guard(impl.set(path, clean(data)))),
  update: (path, patch) => (inOv(path) ? ovWrite([{ op: 'update', path, data: clean(patch) }]) : guard(impl.update(path, clean(patch)))),
  remove: (path) => (inOv(path) ? ovWrite([{ op: 'remove', path }]) : guard(impl.remove(path))),
  batch: (ops) => {
    const all = ops.map((o) => ({ ...o, data: o.data && clean(o.data) }));
    const mine = all.filter((o) => inOv(o.path)), rest = all.filter((o) => !inOv(o.path));
    return Promise.all([mine.length ? ovWrite(mine) : null, rest.length ? guard(impl.batch(rest)) : null]);
  },
};

// ---------- 提案モードの下書き（overlay） ----------
// 稿の中身（drafts・blocks・diagrams・images）への書き込みを、サーバーに送らず手元に貯める。
// 読むとき（get・list・watch）はサーバーの内容に重ねて返すので、画面は書き換えたとおりに見える。
// 1つの文書ごとに { del: 消した, set: 新しく作った（または丸ごと書き換えた）中身, patch: 書き換えた項目（'items.x.text' のような点区切り） } を持つ。
// base はその文書に初めて書いたときのサーバーの内容（提案の「前」の値に使う）。rev は書くたびに増える番号。
// ro（表示だけ）は、ほかの人の提案を重ねて見るとき。書き込みは断る。
const OV_COLS = ['drafts', 'blocks', 'diagrams', 'images'];
const OV = { gen: 0, on: false, ro: false, w: null, edits: new Map(), base: new Map(), rev: new Map(), watchers: new Set(), listener: null, n: 0 };
const cloneJ = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
const isDel = (v) => !!(v && v.__del);
const plainObj = (v) => v && typeof v === 'object' && !Array.isArray(v) && !isDel(v);
function inOv(path) {
  if (!OV.on || !OV.w) return false;
  const m = /^works\/([^/]+)\/([^/]+)\/[^/]+$/.exec(path);
  return !!m && m[1] === OV.w && OV_COLS.includes(m[2]);
}
const colOf = (path) => path.slice(0, path.lastIndexOf('/'));
function setDeep(o, parts, v) {
  for (let i = 0; i < parts.length - 1; i++) {
    if (!plainObj(o[parts[i]])) o[parts[i]] = {};
    o = o[parts[i]];
  }
  const last = parts[parts.length - 1];
  if (isDel(v)) delete o[last]; else o[last] = cloneJ(v);
}
export function getDeep(o, key) {
  for (const k of key.split('.')) { if (!plainObj(o)) return undefined; o = o[k]; }
  return o;
}
function applyPatchTo(doc, patch) { for (const [k, v] of Object.entries(patch)) setDeep(doc, k.split('.'), v); return doc; }
// 書き換えた項目を足す（親の項目がもうあればその中に、子の項目は上書きされるので消す）
function addPatch(P, k, v) {
  for (const q of Object.keys(P)) if (q.startsWith(k + '.')) delete P[q];
  const parts = k.split('.');
  for (let i = parts.length - 1; i > 0; i--) {
    const pre = parts.slice(0, i).join('.');
    if (!(pre in P)) continue;
    if (!plainObj(P[pre])) P[pre] = {};
    setDeep(P[pre], parts.slice(i), v);
    return;
  }
  P[k] = isDel(v) ? v : cloneJ(v);
}
function mergeDoc(path, server) {
  const e = OV.edits.get(path);
  if (!e) return server;
  if (e.del) return null;
  if (e.set) return cloneJ(e.set);
  if (server == null) return null;
  return applyPatchTo(cloneJ(server), e.patch);
}
function matchWhere(d, where) {
  if (!where) return true;
  if (where.length === 3 && where[1] === 'array-contains') return Array.isArray(d[where[0]]) && d[where[0]].includes(where[2]);
  return d[where[0]] === where[1];
}
function mergeList(col, where, list) {
  if (!OV.edits.size) return list;
  const out = [];
  const seen = new Set();
  for (const d of list) {
    const p = col + '/' + d.id;
    seen.add(p);
    if (!OV.edits.has(p)) { out.push(d); continue; }
    const { id, ...rest } = d;
    const m = mergeDoc(p, rest);
    if (m && matchWhere(m, where)) out.push({ id, ...m });
  }
  for (const [p, e] of OV.edits) {
    if (seen.has(p) || colOf(p) !== col || !e.set || e.del) continue;
    if (matchWhere(e.set, where)) out.push({ id: p.slice(col.length + 1), ...cloneJ(e.set) });
  }
  return out;
}
const serverNow = (path) => (impl.getCached ? impl.getCached(path) : impl.get(path)).catch(() => null);
async function ovWrite(ops) {
  if (OV.ro) throw new Error('提案を表示しているあいだは書き換えられません');
  const fresh = [...new Set(ops.map((o) => o.path))].filter((p) => !OV.base.has(p));
  const got = await Promise.all(fresh.map(serverNow));
  fresh.forEach((p, i) => { if (!OV.base.has(p)) OV.base.set(p, got[i] == null ? null : got[i]); });
  for (const o of ops) {
    const e = OV.edits.get(o.path) || { del: false, set: null, patch: {} };
    if (o.op === 'remove') { e.del = true; e.set = null; e.patch = {}; }
    else if (o.op === 'set') { e.del = false; e.set = cloneJ(o.data); e.patch = {}; }
    else {
      if (e.del) throw new Error('更新するデータが見つかりません: ' + o.path);
      if (e.set) applyPatchTo(e.set, o.data);
      else {
        if (OV.base.get(o.path) == null) throw new Error('更新するデータが見つかりません: ' + o.path);
        for (const [k, v] of Object.entries(o.data)) addPatch(e.patch, k, v);
      }
    }
    OV.edits.set(o.path, e);
    OV.rev.set(o.path, ++OV.n);
  }
  ovNotify();
}
let ovQueued = false;
function ovNotify() {
  if (ovQueued) return;
  ovQueued = true;
  queueMicrotask(() => {
    ovQueued = false;
    for (const w of [...OV.watchers]) w.emit();
    if (OV.listener) OV.listener();
  });
}
// suggest.js から使う
export const overlay = {
  // 始める（ro：表示だけ）。edits を渡すと、その内容から始める（保存してあった自分の提案・ほかの人の提案の表示）
  start(w, { ro = false, edits = null, base = null } = {}) {
    OV.on = true; OV.ro = ro; OV.w = w;
    OV.edits = new Map(edits || []); OV.base = new Map(base || []); OV.rev = new Map();
    for (const p of OV.edits.keys()) OV.rev.set(p, ++OV.n);
    OV.gen++;
    history.setScope(H.base === undefined ? null : H.base);
    ovNotify();
  },
  stop() {
    if (!OV.on) return;
    OV.on = false; OV.ro = false; OV.w = null;
    OV.edits = new Map(); OV.base = new Map(); OV.rev = new Map();
    OV.gen++;
    history.setScope(H.base === undefined ? null : H.base);
    ovNotify();
  },
  state: () => ({ on: OV.on, ro: OV.ro, w: OV.w }),
  edits: () => OV.edits,
  base: (p) => OV.base.get(p),
  rev: (p) => OV.rev.get(p) || 0,
  has: (p) => OV.edits.has(p),
  // サーバーのとおりに戻す（承認・却下された所）
  drop(paths) {
    let n = 0;
    for (const p of paths) if (OV.edits.delete(p)) { OV.base.delete(p); OV.rev.delete(p); n++; }
    if (n) ovNotify();
  },
  // 重ねる前のサーバーの内容
  server: (path) => serverNow(path),
  merged: (path, server) => mergeDoc(path, server),
  onChange: (fn) => { OV.listener = fn; },
};
// last：最後に届いたサーバーの内容。画面が受け取った中身をその場で書き換えることがある（入力中の文章など）ので、写しを持つ（提案モードを終えたとき、これを出し直す）
function wrapDoc(path, cb) {
  let last;
  const w = { emit: () => { if (last !== undefined && (OV.edits.has(path) || w.dirty)) { w.dirty = OV.edits.has(path); cb(mergeDoc(path, cloneJ(last))); } }, dirty: false };
  OV.watchers.add(w);
  return { w, cb: (v) => { last = cloneJ(v); w.dirty = OV.edits.has(path); cb(mergeDoc(path, v)); } };
}
function wrapList(col, where, cb) {
  let last;
  const touches = () => [...OV.edits.keys()].some((p) => colOf(p) === col);
  const w = { emit: () => { if (last !== undefined && (touches() || w.dirty)) { w.dirty = touches(); cb(mergeList(col, where, cloneJ(last))); } }, dirty: false };
  OV.watchers.add(w);
  return { w, cb: (v) => { last = cloneJ(v); w.dirty = touches(); cb(mergeList(col, where, v)); } };
}

const mget = (path, v) => (OV.edits.has(path) ? mergeDoc(path, v) : v);
export const db = {
  get: (path) => guard(impl.get(path)).then((v) => mget(path, v)),
  getQuiet: (path) => impl.get(path).then((v) => mget(path, v)).catch(() => null),
  setQuiet: (path, data) => impl.set(path, clean(data)),
  updateQuiet: (path, patch) => impl.update(path, clean(patch)),
  removeQuiet: (path) => impl.remove(path),
  // 同時に開いている人の表示用（Realtime Database。使えないときは available() が false）
  room: {
    available: () => !!(impl.hasRoom && impl.hasRoom()),
    set: (path, data) => impl.roomSet(path, clean(data)),
    patch: (path, data) => impl.roomPatch(path, clean(data)),
    remove: (path) => impl.roomRemove(path),
    watch: (path, cb, onErr) => impl.roomWatch(path, cb, onErr || (() => {})),
  },
  joinWork: (w, key, email) => impl.joinWork(w, key, email),
  joinInvite: (w, key, email) => impl.joinInvite(w, key, email),
  set: (path, data) => track([path], () => raw.set(path, data)),
  update: (path, patch) => track([path], () => raw.update(path, patch)),
  remove: (path) => track([path], () => raw.remove(path)),
  list: (col, where) => guard(impl.list(col, where)).then((v) => mergeList(col, where, v)),
  // 控え（端末のオフラインキャッシュ）にあればそれを、なければサーバーから読む。hit(true/false) で控えから読めたかを知らせる
  getFast: async (path, hit) => {
    if (impl.getFromCache) { const v = await impl.getFromCache(path); if (v !== undefined && v !== null) { if (hit) hit(true); return mget(path, v); } }
    if (hit) hit(false);
    return mget(path, await guard(impl.get(path)));
  },
  listFast: async (col, where, hit) => {
    if (impl.listFromCache) { const v = await impl.listFromCache(col, where); if (v.length) { if (hit) hit(true); return mergeList(col, where, v); } }
    if (hit) hit(false);
    return mergeList(col, where, await guard(impl.list(col, where)));
  },
  // 読めなくてもエラーを出さない（ホームのカードの絵など、なくても困らないもの）
  listQuiet: (col, where) => impl.list(col, where).then((v) => mergeList(col, where, v)),
  watchDoc: (path, cb, onErr) => {
    const x = wrapDoc(path, cb);
    const off = impl.watchDoc(path, x.cb, onErr || errorHandler);
    return () => { OV.watchers.delete(x.w); off(); };
  },
  watchList: (col, where, cb, onErr) => {
    const x = wrapList(col, where, cb);
    const off = impl.watchList(col, where, x.cb, onErr || errorHandler);
    return () => { OV.watchers.delete(x.w); off(); };
  },
  batch: (ops) => track(ops.map((o) => o.path), () => raw.batch(ops)),
  // 数が多くても、元に戻すの履歴に必ず残す（稿の置き換えなど、消すものがあるとき）
  batchUndoable: (ops) => track(ops.map((o) => o.path), () => raw.batch(ops), true),
  // 元に戻すの履歴に残さない（サンプル作成など、大量の新しいデータを一度に書くとき）
  batchUntracked: (ops) => raw.batch(ops),
};

// ---------- 全体の「元に戻す・やり直す」 ----------
// 保存のたびに、書き換える前と後の内容を控えておき、元に戻すときは前の内容に書き戻す。
// 続けて行われた保存（0.6秒以内）は、ひとまとまりとして戻す。ライブラリーを移ったら履歴は消す。
const GROUP_MS = 600;
const MAX = 100;
const H = { undo: [], redo: [], cur: null, timer: null, paused: 0, scope: null, busy: false, listener: null };
let queue = Promise.resolve();
const readNow = (path) => (impl.getCached ? impl.getCached(path) : impl.get(path)).then((v) => mget(path, v)).catch(() => undefined);
const workOf = (path) => { const m = /^works\/([^/]+)/.exec(path); return m ? m[1] : null; };
const notify = () => { if (H.listener) H.listener(); };

function closeGroup() {
  clearTimeout(H.timer); H.timer = null;
  const g = H.cur; H.cur = null;
  if (!g) return;
  // 何も変わっていない保存は履歴に残さない
  const docs = [...g.docs.entries()].filter(([, d]) => d.before !== undefined && d.after !== undefined && !same(d.before, d.after));
  if (!docs.length) return;
  H.undo.push({ w: g.w, docs });
  if (H.undo.length > MAX) H.undo.shift();
  H.redo = [];
  notify();
}

function track(paths, write, force = false) {
  // 一度にたくさん書くとき（取り込み・サンプル作成など）は、控えを取ると時間がかかるので履歴に残さない（force なら残す）
  if (H.paused || (!force && paths.length > 40)) return write();
  const w = paths.map(workOf).find(Boolean) || null;
  const run = queue.then(async () => {
    if (H.cur && H.cur.w !== w) closeGroup();
    if (!H.cur) H.cur = { w, docs: new Map() };
    const g = H.cur;
    const fresh = [...new Set(paths)].filter((p) => !g.docs.has(p));
    const befores = await Promise.all(fresh.map(readNow));
    fresh.forEach((p, i) => g.docs.set(p, { before: befores[i] }));
    try { await write(); } finally {
      const uniq = [...new Set(paths)];
      const afters = await Promise.all(uniq.map(readNow));
      uniq.forEach((p, i) => { g.docs.get(p).after = afters[i]; });
      clearTimeout(H.timer);
      H.timer = setTimeout(closeGroup, GROUP_MS);
    }
  });
  queue = run.catch(() => {});
  return run;
}

// 比べるときは、最終更新の記録と、同時編集の表示の合言葉（履歴に残さず書く）は見ない
const strip = (d) => { if (!d) return d; const o = { ...d }; delete o.updatedAt; delete o.updatedBy; delete o.presenceKey; return o; };
const stable = (o) => (o == null ? 'null' : typeof o !== 'object' ? JSON.stringify(o) : Array.isArray(o) ? '[' + o.map(stable).join(',') + ']' : '{' + Object.keys(o).sort().map((k) => k + ':' + stable(o[k])).join(',') + '}');
function same(a, b) { return stable(strip(a)) === stable(strip(b)); }

async function writeBack(path, target, current) {
  if (target == null) { if (current != null) await raw.remove(path); return; }
  if (current == null) { await raw.set(path, target); return; }
  const patch = {};
  for (const k of new Set([...Object.keys(target), ...Object.keys(current)])) {
    if (k === 'presenceKey') continue;
    if (stable(target[k]) !== stable(current[k])) patch[k] = k in target ? target[k] : DEL;
  }
  if (Object.keys(patch).length) await raw.update(path, patch);
}

// 続けて押されたときは、前の「元に戻す」が書き終わってから次を始める
// （同時に進めると、前の戻しが書き終わる前の内容と比べてしまい、ほかの人が書き換えたと誤って確かめていた）
let stepping = Promise.resolve();
function step(...a) {
  const run = stepping.then(() => stepNow(...a));
  stepping = run.catch(() => {});
  return run;
}
async function stepNow(from, to, field, other, ask) {
  closeGroup();
  await queue;
  closeGroup();
  const e = from.pop();
  if (!e) return false;
  H.busy = true; notify();
  try {
    const cur = await Promise.all(e.docs.map(([p]) => readNow(p)));
    const changed = e.docs.some(([, d], i) => cur[i] !== undefined && !same(cur[i], d[other]));
    if (changed && ask && !(await ask())) { from.push(e); return false; }
    H.paused++;
    try { for (let i = 0; i < e.docs.length; i++) await writeBack(e.docs[i][0], e.docs[i][1][field], cur[i]); } finally { H.paused--; }
    to.push(e);
    return true;
  } finally { H.busy = false; notify(); }
}

export const history = {
  canUndo: () => !H.busy && (H.undo.length > 0 || !!H.cur),
  canRedo: () => !H.busy && H.redo.length > 0,
  // ask：ほかの人がその後に変更していたときに確かめる（true で続ける）
  undo: (ask) => step(H.undo, H.redo, 'before', 'after', ask),
  redo: (ask) => step(H.redo, H.undo, 'after', 'before', ask),
  // 提案モードを始めた・やめたときも履歴は分ける（提案の書き換えを、ふつうの保存として戻さないように）
  setScope: (w) => {
    H.base = w;
    const key = OV.on ? `ov${OV.gen}:${w}` : w;
    if (H.scope !== key) { H.scope = key; H.undo = []; H.redo = []; H.cur = null; clearTimeout(H.timer); notify(); }
  },
  onChange: (fn) => { H.listener = fn; },
};

export const auth = {
  onChange: (cb) => impl.onAuth(cb),
  signIn: () => impl.signIn(),
  signOut: () => impl.signOut(),
  driveToken: (all) => (impl.driveToken ? impl.driveToken(all) : Promise.reject(new Error('デモモードでは使えません'))),
};

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function newId(n = 16) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  let s = '';
  for (const x of a) s += ABC[x % ABC.length];
  return s;
}
