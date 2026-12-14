// 書き出し・閲覧モードで使う、話や稿の中身をまとめて読む（print.js から分けた。書き出しのプログラムを読み込まずに使える）
import { db } from './db.js';
import { rerender } from './state.js';
import { P, draftTitle, draftName, shortTrack } from './model.js';

const byOrder = (a, b) => (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0);

// 1つのトラック（稿）の図解と図を読む。写真は閲覧モードでは使うときに1枚ずつ（needImage）
// rd：読み方（ふつうはサーバーから。閲覧モードを開くときは端末の控えから先に読む。reader を見る）
const SERVER = { get: (p) => db.get(p), list: (c, w) => db.list(c, w) };
function reader(useCache) {
  if (!useCache) return SERVER;
  const rd = { hit: false };
  const mark = (h) => { if (h) rd.hit = true; };
  rd.get = (p) => db.getFast(p, mark);
  rd.list = (c, w) => db.listFast(c, w, mark);
  return rd;
}
async function loadTarget(w, t, rd = SERVER) {
  const [blocks, diagrams] = await Promise.all([
    rd.list(P.col(w, 'blocks'), ['draftId', t.draft.id]),
    rd.list(P.col(w, 'diagrams'), ['draftId', t.draft.id]),
  ]);
  t.blocks = blocks;
  t.diagrams = Object.fromEntries(diagrams.map((g) => [g.id, g]));
  t.images = t.images || {};
}
const latestOf = (drafts, tid) => drafts.filter((y) => y.trackId === tid).sort((a, b) => (b.no || 0) - (a.no || 0))[0];

// 閲覧モードで写真を出すときに、その1枚だけを読む（届いたら描き直す）
export function needImage(data, t, refId) {
  const asked = t.asked || (t.asked = new Set());
  if (!refId || t.images[refId] || asked.has(refId)) return;
  asked.add(refId);
  db.getFast(P.doc(data.w, 'images', refId)).catch(() => null).then((im) => {
    if (!im) return;
    t.images[refId] = { id: refId, ...im };
    rerender();
  });
}

// wide：閲覧モード用。稿（kind 'd'）でも同じ話のトラックをすべて並べ（ほかのトラックは最新の稿）、トラックをまたいで見られるようにする
// 閲覧モードの稿は、まず開いた稿だけを読んで先に出し（data.partial）、同じ話のほかのトラックはあとから足す（data.rev が上がる）
// opts.cache：端末の控えから先に読む（data.cached が true なら、控えから読んだ所がある）。opts.full：ほかのトラックも読み終えてから返す
export async function loadPrint({ w, kind, id }, wide = false, opts = {}) {
  if (wide && kind === 'd') return loadShowDraft(w, id, opts);
  const [work, episodes, tracks, drafts] = await Promise.all([
    db.get(P.work(w)), db.list(P.col(w, 'episodes')), db.list(P.col(w, 'tracks')), db.list(P.col(w, 'drafts')),
  ]);
  if (!work) throw new Error('ライブラリーが見つかりません');
  let targets = [];
  let fileName = '';
  if (kind === 'd') {
    const d = drafts.find((x) => x.id === id);
    if (!d) throw new Error('稿が見つかりません');
    const t = tracks.find((x) => x.id === d.trackId);
    const e = t && episodes.find((x) => x.id === t.episodeId);
    targets = [{ draft: d, track: t, ep: e }];
    fileName = draftTitle(work, e, t, d);
  } else {
    const e = episodes.find((x) => x.id === id);
    if (!e) throw new Error('話が見つかりません');
    const ts = tracks.filter((t) => t.episodeId === e.id).sort(byOrder);
    for (const t of ts) {
      const d = latestOf(drafts, t.id);
      if (d) targets.push({ draft: d, track: t, ep: e });
    }
    const nos = [...new Set(targets.map((x) => draftName(x.draft)))];
    const tnum = (t) => shortTrack(t.title).replace(/^トラ/, '');
    const range = ts.length ? `${shortTrack(ts[0].title)}${ts.length > 1 ? '-' + tnum(ts[ts.length - 1]) : ''}` : '';
    fileName = `${e.title}${range}図解結合版${nos.length === 1 ? `_${nos[0]}` : ''}`;
  }
  // トラックごとの中身は、全部のトラックを同時に読む
  await Promise.all(targets.map((t) => loadTarget(w, t)));
  const data = { work, targets, fileName, w, kind, id, focus: kind === 'd' ? id : null };
  // 書き出しは写真も全部そろえてから。閲覧モード（話）は写真を使うときに1枚ずつ読む
  if (!wide) {
    await Promise.all(targets.map(async (t) => {
      const images = await db.list(P.col(w, 'images'), ['draftId', t.draft.id]);
      t.images = Object.fromEntries(images.map((im) => [im.id, im]));
    }));
  }
  return data;
}

// 閲覧モードで稿を開く：ライブラリー・その稿・話とトラックの一覧（小さい）と、その稿の図解と図だけを読んで先に出す。
// 稿の一覧（全部の稿のテマ友が入っていて重い）とほかのトラックは、そのあとで読んで足す。
async function loadShowDraft(w, id, opts = {}) {
  const rd = reader(opts.cache);
  const [work, d, episodes, tracks] = await Promise.all([
    rd.get(P.work(w)), rd.get(P.doc(w, 'drafts', id)), rd.list(P.col(w, 'episodes')), rd.list(P.col(w, 'tracks')),
  ]);
  if (!work) throw new Error('ライブラリーが見つかりません');
  if (!d) throw new Error('稿が見つかりません');
  const draft = { id, ...d };
  const t = tracks.find((x) => x.id === draft.trackId);
  const e = t && episodes.find((x) => x.id === t.episodeId);
  const me = { draft, track: t, ep: e };
  await loadTarget(w, me, rd);
  const data = { work, targets: [me], fileName: draftTitle(work, e, t, draft), w, kind: 'd', id, focus: id, partial: !!(t && e) };
  if (data.partial) { const p = addOthers(w, data, me, tracks, e, rd); if (opts.full) await p; }
  data.cached = !!rd.hit;
  return data;
}
async function addOthers(w, data, me, tracks, e, rd = SERVER) {
  try {
    const ts = tracks.filter((x) => x.episodeId === e.id).sort(byOrder);
    if (ts.length <= 1) { data.partial = false; return; }
    const drafts = await rd.list(P.col(w, 'drafts'));
    const targets = ts.map((x) => {
      if (x.id === me.track.id) return me;
      const dd = latestOf(drafts, x.id);
      return dd ? { draft: dd, track: x, ep: e } : null;
    }).filter(Boolean);
    await Promise.all(targets.filter((x) => x !== me).map((x) => loadTarget(w, x, rd)));
    if (rd.hit) data.cached = true;
    data.targets = targets;
  } catch (err) { /* 読めなければ開いたトラックだけのまま */ }
  data.partial = false;
  data.rev = (data.rev || 0) + 1;
  rerender();
}
