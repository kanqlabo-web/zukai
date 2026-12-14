// 書き出し・閲覧モードで使う、話や稿の中身をまとめて読む（print.js から分けた。書き出しのプログラムを読み込まずに使える）
import { db } from './db.js';
import { rerender } from './state.js';
import { P, draftTitle, draftName, shortTrack } from './model.js';

const byOrder = (a, b) => (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0);

// wide：閲覧モード用。稿（kind 'd'）でも同じ話のトラックをすべて並べ（ほかのトラックは最新の稿）、トラックをまたいで見られるようにする
export async function loadPrint({ w, kind, id }, wide = false) {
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
    if (wide && t && e) {
      targets = tracks.filter((x) => x.episodeId === e.id).sort(byOrder).map((x) => {
        if (x.id === t.id) return { draft: d, track: x, ep: e };
        const dd = drafts.filter((y) => y.trackId === x.id).sort((a, b) => (b.no || 0) - (a.no || 0))[0];
        return dd ? { draft: dd, track: x, ep: e } : null;
      }).filter(Boolean);
    }
  } else {
    const e = episodes.find((x) => x.id === id);
    if (!e) throw new Error('話が見つかりません');
    const ts = tracks.filter((t) => t.episodeId === e.id).sort(byOrder);
    for (const t of ts) {
      const d = drafts.filter((x) => x.trackId === t.id).sort((a, b) => (b.no || 0) - (a.no || 0))[0];
      if (d) targets.push({ draft: d, track: t, ep: e });
    }
    const nos = [...new Set(targets.map((x) => draftName(x.draft)))];
    const tnum = (t) => shortTrack(t.title).replace(/^トラ/, '');
    const range = ts.length ? `${shortTrack(ts[0].title)}${ts.length > 1 ? '-' + tnum(ts[ts.length - 1]) : ''}` : '';
    fileName = `${e.title}${range}図解結合版${nos.length === 1 ? `_${nos[0]}` : ''}`;
  }
  // トラックごとの中身は、全部のトラックを同時に読む（前は1つずつ順番に読んでいて、トラックが多い話ほど待たされた）
  await Promise.all(targets.map(async (t) => {
    const [blocks, diagrams] = await Promise.all([
      db.list(P.col(w, 'blocks'), ['draftId', t.draft.id]),
      db.list(P.col(w, 'diagrams'), ['draftId', t.draft.id]),
    ]);
    t.blocks = blocks;
    t.diagrams = Object.fromEntries(diagrams.map((g) => [g.id, g]));
    t.images = {};
  }));
  // 写真（1枚数百KB）は重いので、閲覧モード（wide）では待たずに先に開き、届いたら写真を出す。書き出しは全部そろうまで待つ
  const loadImages = () => Promise.all(targets.map(async (t) => {
    const images = await db.list(P.col(w, 'images'), ['draftId', t.draft.id]);
    Object.assign(t.images, Object.fromEntries(images.map((im) => [im.id, im])));
  }));
  const data = { work, targets, fileName, w, kind, id, focus: kind === 'd' ? id : null };
  if (!wide) { await loadImages(); return data; }
  loadImages().then(() => { data.rev = (data.rev || 0) + 1; rerender(); }).catch(() => {});
  return data;
}
