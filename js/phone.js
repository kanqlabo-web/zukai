// スマホ版の画面（device.js の PHONE のとき、app.js が pc.js の代わりに読む）
// できること：ライブラリーを選ぶ → トラックを選ぶ → 閲覧モード（コメントと写真メモは phone-show.js）。
// 編集・取り込み・書き出し・共有などのプログラムは読み込まない。
import { h } from './vdom.js';
import { S, go, fmtTime } from './state.js';
import { myRole, ROLE_LABEL } from './access.js';
import { icon } from './icons.js';
export { Select } from './select.js';
export { loadPrint } from './showdata.js';
export { ShowView, afterShow } from './show.js';

const noop = () => {};
const none = () => null;
// スマホ版では使わない（app.js が呼ぶので、何もしないものを渡す）
export const openPendingEditor = noop, isEditorOpen = () => false, closeEditor = noop, EditorView = () => [];
export const setPresence = noop, PresenceBar = none, paintCarets = noop, paintPointers = noop, paintCommentMarks = noop;
export const layoutPages = noop, clearPages = noop, autoExport = noop, PrintView = none;
export const SelectionBar = none, CommentsPanel = none, WorkCommentsPanel = none, CastView = none, ShareView = none, DraftView = none;

const byOrder = (a, b) => (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0);
const latestDraft = (drafts, tid) => drafts.filter((x) => x.trackId === tid).sort((a, b) => (b.no || 0) - (a.no || 0))[0] || null;

// ---------- ホーム：ライブラリーの一覧だけ ----------
export function HomeView() {
  const all = (S.d.works || []).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return h('main', { class: 'page ph-page' },
    h('h2', { class: 'ph-h' }, 'ライブラリー'),
    S.d.worksError ? h('div', { class: 'warn' }, 'ライブラリーの一覧を読み込めませんでした。通信状態を確かめて、ページを読み込み直してください。') : null,
    S.d.works == null ? h('p', { class: 'muted' }, '読み込み中…')
      : !all.length ? h('p', { class: 'muted' }, 'まだライブラリーがありません。共有されたライブラリーや、パソコンで作ったライブラリーがここに出ます。')
        : h('div', { class: 'ph-list' }, all.map((w) => h('a', { key: w.id, class: 'ph-row', href: `#/w/${w.id}` },
          h('div', { class: 'ph-row-main' },
            h('div', { class: 'ph-row-title' }, w.title || '無題のライブラリー'),
            h('div', { class: 'ph-row-sub' }, [ROLE_LABEL[myRole(w)] || '', w.updatedAt ? `更新 ${fmtTime(w.updatedAt)}` : ''].filter(Boolean).join('・'))),
          icon('chevron', 18)))));
}
export const createSampleWork = noop;

// ---------- ライブラリー：話とトラックの一覧だけ。押すと閲覧モード ----------
export function WorkView() {
  const w = S.route.params.w;
  const work = S.d.work;
  if (work === null) return h('main', { class: 'page ph-page' }, h('p', null, 'このライブラリーは見つからないか、開く権限がありません。'), h('a', { class: 'btn', href: '#/' }, 'ホームへ'));
  if (!work || !S.d.episodes || !S.d.tracks || !S.d.drafts) return h('main', { class: 'page ph-page' }, h('p', { class: 'muted' }, '読み込み中…'));
  const drafts = S.d.drafts;
  const open = {};
  for (const c of S.d.comments || []) if (!c.done) open[c.draftId] = (open[c.draftId] || 0) + 1;
  const eps = S.d.episodes.slice().sort(byOrder);
  return h('main', { class: 'page ph-page' },
    h('h2', { class: 'ph-h' }, work.title || '無題のライブラリー'),
    h('p', { class: 'muted small ph-lead' }, 'トラックを選ぶと閲覧モードで開きます。閲覧モードの下のボタンで、コメントと写真メモを残せます。'),
    !eps.length ? h('p', { class: 'muted' }, 'まだ話がありません。') : null,
    eps.map((e) => {
      const ts = S.d.tracks.filter((t) => t.episodeId === e.id).sort(byOrder).map((t) => ({ t, d: latestDraft(drafts, t.id) })).filter((x) => x.d);
      return h('section', { key: e.id, class: 'ph-ep' },
        h('h3', { class: 'ph-ep-h' }, e.title || '無題の話'),
        !ts.length ? h('p', { class: 'muted small' }, 'トラックがありません。') : h('div', { class: 'ph-list' }, ts.map(({ t, d }) => h('a', {
          key: t.id, class: 'ph-row', href: `#/w/${w}/show/d/${d.id}`,
        },
          h('div', { class: 'ph-row-main' },
            h('div', { class: 'ph-row-title' }, t.title || '無題のトラック'),
            h('div', { class: 'ph-row-sub' }, d.no ? `第${d.no}稿` : '')),
          open[d.id] ? h('span', { class: 'ph-count', title: '未解決のコメント' }, icon('comment', 14), String(open[d.id])) : null,
          icon('chevron', 18)))));
    }));
}
export { go };
