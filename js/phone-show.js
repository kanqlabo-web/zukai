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

const U = { open: false, key: null, text: '', reply: {}, busy: false, at: null };
// いま表示しているもの（文字を選んだときに、どの図解・どの文章かを知るため）
const CUR = { data: null, t: null, s: null };

// ---------- 文字を選んでコメント ----------
// 解説の文章・テマ友の文字を長押しで選ぶと、「コメント」がその語句へのコメントになる。
// ボタンを押した瞬間に選択が消える端末があるので、消えてから少しのあいだは直前の選択を使う。
const SEL = { cur: null, on: false, lost: 0 };
function nearest(text, q, approx) {
  let best = -1;
  for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + 1)) if (best < 0 || Math.abs(i - approx) < Math.abs(best - approx)) best = i;
  return best;
}
function readSelection() {
  const sel = window.getSelection && window.getSelection();
  if (!sel || !sel.rangeCount || sel.isCollapsed || !CUR.s || !CUR.s.b) return null;
  const range = sel.getRangeAt(0);
  const node = range.startContainer;
  const el = node.nodeType === 1 ? node : node.parentElement;
  if (!el || !el.closest) return null;
  let q = sel.toString().replace(/\s+$/, '').replace(/^\s+/, '');
  if (!q) return null;
  const p = el.closest('.show-notes .p-text[data-it]');
  if (p) {
    const it = (CUR.s.texts || []).find((x) => x.id === p.dataset.it);
    if (!it) return null;
    const text = it.text || '';
    const r = document.createRange(); r.setStart(p, 0); r.setEnd(range.startContainer, range.startOffset);
    let i = nearest(text, q, r.toString().length);
    if (i < 0) { q = q.split('\n')[0].trim(); i = q ? nearest(text, q, r.toString().length) : -1; }
    return i < 0 ? null : { k: 'note', b: CUR.s.b.id, it: it.id, s: i, e: i + q.length, q };
  }
  const span = el.closest('.show-script span[data-s]');
  if (span && !span.dataset.blank) {
    const text = CUR.t.draft.script || '';
    const approx = +span.dataset.s + (node.nodeType === 3 ? range.startOffset : 0);
    let i = nearest(text, q, approx);
    if (i < 0) { q = q.split('\n')[0].trim(); i = q ? nearest(text, q, approx) : -1; }
    return i < 0 ? null : { k: 'script', s: i, e: i + q.length, q };
  }
  return null;
}
document.addEventListener('selectionchange', () => {
  if (!PHONE || S.route.name !== 'show') return;
  const at = readSelection();
  if (at) SEL.cur = at; else if (SEL.on) SEL.lost = Date.now();
  if (!!at !== SEL.on) { SEL.on = !!at; rerender(); }
});
const pickedAt = () => (SEL.on || (SEL.cur && Date.now() - SEL.lost < 1500) ? SEL.cur : null);
function openComments() {
  U.at = pickedAt();
  SEL.cur = null;
  U.open = true;
  rerender();
  if (U.at) requestAnimationFrame(() => { const ta = document.querySelector('.ph-compose textarea'); if (ta) ta.focus(); });
}

// ---------- はじめての案内 ----------
let hintSeen = false;
try { hintSeen = localStorage.getItem('zukai.phoneHint') === '1'; } catch (e) { /* noop */ }
function closeHint() { hintSeen = true; try { localStorage.setItem('zukai.phoneHint', '1'); } catch (e) { /* noop */ } rerender(); }
function Hint() {
  if (hintSeen) return null;
  return h('div', { class: 'ph-sheet-back', onclick: (e) => { if (e.target === e.currentTarget) closeHint(); } },
    h('div', { class: 'ph-sheet ph-hint', role: 'dialog', 'aria-label': '閲覧モードの使い方' },
      h('div', { class: 'ph-sheet-head' }, h('div', { class: 'ph-sheet-title' }, '閲覧モードの使い方')),
      h('div', { class: 'ph-sheet-body' },
        h('ul', { class: 'ph-hint-list' },
          h('li', null, h('b', null, '左右にスワイプ'), 'すると、前後のページに送れます（画面のどこでも）。'),
          h('li', null, '図や解説の', h('b', null, '右側をタップで次'), '、', h('b', null, '左側をタップで前'), 'に送れます。'),
          h('li', null, '文字を', h('b', null, '長押しで選んで'), 'から下の「コメント」を押すと、その語句にコメントを付けられます。'),
          h('li', null, '下の左のボタンで', h('b', null, '自分'), 'を選ぶと、自分の位置を目立たせます。'))),
      h('div', { class: 'ph-hint-foot' }, h('button', { class: 'btn primary', type: 'button', onclick: closeHint }, 'わかった'))));
}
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
  if (U.key !== key) Object.assign(U, { key, open: false, text: '', reply: {}, at: null });
  Object.assign(CUR, { data, t, s });
  const n = commentsAt(t, s, nextOff).length;
  const edit = canEdit(data.work);
  return h('div', { class: 'ph-bar' },
    ShowMeSelect(data, true),
    h('button', { class: 'ph-act' + (SEL.on && edit ? ' on' : ''), type: 'button', onclick: openComments },
      // 件数はアイコンの右上に通知のように出す（文字の横に並べると「コメント」が2行に折り返していた）
      h('span', { class: 'ph-ico' }, icon('comment', 20), n && !(SEL.on && edit) ? h('span', { class: 'ph-badge', 'aria-label': `${n}件` }, n > 99 ? '99+' : String(n)) : null),
      h('span', { class: 'ph-lbl' }, SEL.on && edit ? '選んだ所に' : 'コメント')),
    edit ? h('button', { class: 'ph-act', type: 'button', disabled: U.busy, onclick: () => addPhoto(data, t, s) },
      icon('camera', 20), h('span', null, U.busy ? '保存しています…' : '写真メモ')) : null);
}

// コメントの欄（下から出る）
export function PhoneSheets(data, t, s, nextOff) {
  if (!PHONE) return null;
  if (!hintSeen) return Hint();
  if (!U.open || !s.b) return null;
  const list = commentsAt(t, s, nextOff);
  const edit = canEdit(data.work);
  const close = () => { U.open = false; U.at = null; rerender(); };
  return h('div', { class: 'ph-sheet-back', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('div', { class: 'ph-sheet', role: 'dialog', 'aria-label': 'コメント' },
      h('div', { class: 'ph-sheet-head' },
        h('div', { class: 'ph-sheet-title' }, s.b.cue ? `《${preview(s.b.cue, 24)}》のコメント` : 'このタイミングのコメント'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': '閉じる', onclick: close }, icon('close', 20))),
      h('div', { class: 'ph-sheet-body' },
        !list.length ? h('p', { class: 'muted small' }, 'まだコメントはありません。') : null,
        list.map((c) => Card(c, edit))),
      edit && U.at ? h('div', { class: 'ph-compose-at' },
        h('span', { class: 'ph-quote' }, preview(U.at.q, 40)), h('span', null, 'にコメント'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': '語句を外して図解全体にコメント', title: '語句を外す', onclick: () => { U.at = null; rerender(); } }, icon('close', 16))) : null,
      edit ? h('form', { class: 'ph-compose', onsubmit: (e) => { e.preventDefault(); post(data, t, s); } },
        h('textarea', { rows: 2, value: U.text, placeholder: U.at ? '選んだ語句にコメント' : 'この図解にコメント', 'aria-label': 'コメント', oninput: (e) => { U.text = e.target.value; } }),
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
    const at = U.at || { k: 'block', b: s.b.id };
    U.at = null;
    await db.setQuiet(P.doc(data.w, 'comments', newId()), { draftId: t.draft.id, at, text, by: me(), ts: Date.now(), replies: {}, done: false });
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
