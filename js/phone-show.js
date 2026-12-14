// スマホ版の閲覧モードに足すもの：いま見ているタイミングの図解への「コメント」と「写真メモ」
// コメントは comments.js と同じ形（works/{w}/comments、at.k = 'block'）で保存するので、パソコンの稿のページにもそのまま出る。
// 写真メモは、そのタイミングの図解の最後に、ふつうの写真として足す（パソコンで下絵や「図解にする」に使える）。
import { h } from './vdom.js';
import { db, newId } from './db.js';
import { S, rerender, toast, fmtTime, compressImage, pickFile } from './state.js';
import { P, createImage } from './model.js';
import { canEdit } from './access.js';
import { icon } from './icons.js';
import { PHONE } from './device.js';
import { ShowMeSelect } from './moves.js';

const U = { open: false, key: null, text: '', reply: {}, busy: false };
const me = () => ({ name: (S.user && S.user.name) || '', email: (S.user && S.user.email) || '' });
const fail = () => toast('保存できませんでした。通信を確かめてください', 'error', 6000);
const preview = (t, n = 40) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

// このタイミング（図解 b と、テマ友の off〜nextOff）に付いている、未解決のコメント
function commentsAt(t, s, nextOff) {
  const did = t.draft.id, bid = s.b && s.b.id;
  return (S.d.comments || []).filter((c) => {
    if (c.draftId !== did || c.done) return false;
    const at = c.at || {};
    if (at.k === 'script') return at.s >= s.off && at.s < nextOff;
    return at.b === bid;
  }).sort((a, b) => (a.ts || 0) - (b.ts || 0));
}

// 図の下の帯：コメント（数）と写真メモ
export function PhoneShowBar(data, t, s, nextOff) {
  if (!PHONE || !s.b) return null;
  const key = t.draft.id + ':' + s.b.id;
  if (U.key !== key) Object.assign(U, { key, open: false, text: '', reply: {} });
  const n = commentsAt(t, s, nextOff).length;
  const edit = canEdit(data.work);
  return h('div', { class: 'ph-bar' },
    ShowMeSelect(data, true),
    h('button', { class: 'ph-act', type: 'button', onclick: () => { U.open = true; rerender(); } },
      icon('comment', 20), h('span', null, 'コメント'), n ? h('span', { class: 'ph-badge' }, String(n)) : null),
    edit ? h('button', { class: 'ph-act', type: 'button', disabled: U.busy, onclick: () => addPhoto(data, t, s) },
      icon('camera', 20), h('span', null, U.busy ? '保存しています…' : '写真メモ')) : null);
}

// コメントの欄（下から出る）
export function PhoneSheets(data, t, s, nextOff) {
  if (!PHONE || !U.open || !s.b) return null;
  const list = commentsAt(t, s, nextOff);
  const edit = canEdit(data.work);
  const close = () => { U.open = false; rerender(); };
  return h('div', { class: 'ph-sheet-back', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('div', { class: 'ph-sheet', role: 'dialog', 'aria-label': 'コメント' },
      h('div', { class: 'ph-sheet-head' },
        h('div', { class: 'ph-sheet-title' }, s.b.cue ? `《${preview(s.b.cue, 24)}》のコメント` : 'このタイミングのコメント'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': '閉じる', onclick: close }, icon('close', 20))),
      h('div', { class: 'ph-sheet-body' },
        !list.length ? h('p', { class: 'muted small' }, 'まだコメントはありません。') : null,
        list.map((c) => Card(c, edit))),
      edit ? h('form', { class: 'ph-compose', onsubmit: (e) => { e.preventDefault(); post(data, t, s); } },
        h('textarea', { rows: 2, value: U.text, placeholder: 'この図解にコメント', 'aria-label': 'コメント', oninput: (e) => { U.text = e.target.value; } }),
        h('button', { class: 'btn primary', type: 'submit', 'aria-label': '送る' }, icon('send', 18))) : h('p', { class: 'muted small ph-compose-note' }, '閲覧者はコメントを付けられません。')));
}

function Card(c, edit) {
  const at = c.at || {};
  const replies = Object.entries(c.replies || {}).map(([id, r]) => ({ id, ...r })).sort((a, b) => (a.ts || 0) - (b.ts || 0));
  const who = (by, ts) => h('div', { class: 'ph-who' }, h('b', null, (by && by.name) || '（名前なし）'), h('span', { class: 'muted small' }, fmtTime(ts)));
  return h('div', { key: c.id, class: 'ph-cmt' },
    who(c.by, c.ts),
    at.q && (at.k === 'script' || at.k === 'note') ? h('div', { class: 'ph-quote' }, preview(at.q, 60)) : null,
    h('div', { class: 'ph-text' }, c.text),
    replies.map((r) => h('div', { key: r.id, class: 'ph-reply' }, who(r.by, r.ts), h('div', { class: 'ph-text' }, r.text))),
    edit ? h('form', { class: 'ph-reply-box', onsubmit: (e) => { e.preventDefault(); reply(c); } },
      h('input', { value: U.reply[c.id] || '', placeholder: '返信', 'aria-label': '返信', oninput: (e) => { U.reply[c.id] = e.target.value; } }),
      h('button', { class: 'btn', type: 'submit' }, '返信')) : null);
}

async function post(data, t, s) {
  const text = U.text.trim();
  if (!text) return;
  U.text = '';
  rerender();
  try {
    await db.setQuiet(P.doc(data.w, 'comments', newId()), { draftId: t.draft.id, at: { k: 'block', b: s.b.id }, text, by: me(), ts: Date.now(), replies: {}, done: false });
  } catch (e) { U.text = text; fail(); rerender(); }
}
async function reply(c) {
  const text = (U.reply[c.id] || '').trim();
  if (!text) return;
  U.reply[c.id] = '';
  rerender();
  try { await db.updateQuiet(P.doc(S.d.print.w, 'comments', c.id), { [`replies.${newId(10)}`]: { text, by: me(), ts: Date.now() } }); } catch (e) { U.reply[c.id] = text; fail(); rerender(); }
}

// 写真を撮る（選ぶ）→ そのタイミングの図解の最後に写真として足す
async function addPhoto(data, t, s) {
  const file = await pickFile('image/*');
  if (!file) return;
  U.busy = true;
  rerender();
  try {
    const img = await compressImage(file);
    const refId = await createImage(data.w, t.draft.id, img);
    const items = s.b.items || {};
    const order = Math.max(0, ...Object.values(items).map((it) => it.order || 0)) + 1;
    const iid = newId(8);
    const item = { kind: 'image', refId, caption: '', w: 68, order };
    await db.update(P.doc(data.w, 'blocks', s.b.id), { [`items.${iid}`]: item });
    db.updateQuiet(P.doc(data.w, 'drafts', t.draft.id), { updatedAt: Date.now(), updatedBy: (S.user && S.user.name) || '' }).catch(() => {});
    // 閲覧モードは開いたときに読んだ中身を使っているので、手元にも足す
    s.b.items = { ...items, [iid]: item };
    t.images[refId] = { id: refId, draftId: t.draft.id, ...img };
    data.rev = (data.rev || 0) + 1;
    toast('写真メモを入れました（パソコンでは、このタイミングの図解の最後に出ます）');
    // 入れた写真が見えるよう、説明の欄をいちばん下まで送る
    requestAnimationFrame(() => { const n = document.querySelector('.show-notes'); if (n) n.scrollTo({ top: n.scrollHeight, behavior: 'smooth' }); });
  } catch (e) {
    toast(e && e.message && /画像/.test(e.message) ? e.message : '写真を保存できませんでした。通信を確かめてください', 'error', 6000);
  }
  U.busy = false;
  rerender();
}
