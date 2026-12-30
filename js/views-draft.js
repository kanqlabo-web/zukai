// 稿の編集画面：テーマ活動の友＋《タイミング》＋動き・図・写真
import { h } from './vdom.js';
import { Select } from './select.js';
import { icon } from './icons.js';
import { db, DEL, newId } from './db.js';
import { S, rerender, toast, fmtTime, saveLater, takePending, flushAll, compressImage, pickFile, go } from './state.js';
import { P, draftTitle, draftName, normalizeDraftName, saveScript, createBlock, createDiagram, createImage, photoWidth, copyDraft, deleteDraft, deleteTrack, carryComments } from './model.js';
import { buildRows, highlightRanges, parseLines } from './script.js';
import { StageSVG, W, H } from './stage.js';
import { CastTable, Legend, ScriptLines, DotText } from './sheet.js';
import { openEditor, PresenceMarks } from './editor.js';
import { DraftMovesBar } from './moves.js';
import { confirmBox, ask } from './dialog.js';
import { MenuBar, MOD, openContextMenu } from './menubar.js';
import { undoAll, redoAll } from './undo.js';
import { history, auth, mode } from './db.js';
import { importDocComments, commentReport } from './doccomments.js';
import { docIdOf } from './gdrive.js';
import { CHANGELOG_URL } from './version.js';
import { canEdit, onlySuggest } from './access.js';
import { ModeSwitch, SuggestBar, markedBlock, markedScript, suggesting, startSuggest, noteDiff, InlineDiff, liveLines, rememberBase } from './suggest.js';
import { workIndex, duplicatePersons } from './cast.js';
import { resolveAnchor } from './script.js';
import { others, NameTags, ringStyle } from './presence.js';
import { RichEdit, runSpan, shiftMarks, lastRichEditor, applyToSelection, TEXT_COLORS, BG_COLORS, readEditor, selectionIn, setSelectionIn, attrsOf, marksOf, runsOf, markStyle } from './richtext.js';
import { blockUpdates, showUpdates, DIAGRAM_FIXED } from './update.js';
import { neighborDrafts } from './neighbors.js';
import { loadPhotoSrc, detectCorners, warpToStage, photoForSave } from './trace.js';
import { CommentsButton, BlockCommentChip, startComment, commentOnBlock, toggleComments, commentsOpen, commentsMini, toggleCommentsMini } from './comments.js';

const byOrder = (a, b) => (a.order || 0) - (b.order || 0);
export const itemsOf = (b) => Object.entries(b.items || {}).map(([id, it]) => ({ id, ...it })).sort(byOrder);

function ctx() {
  const { w, d } = S.route.params;
  const drafts = S.d.drafts || [];
  const draft = drafts.find((x) => x.id === d);
  const track = draft && (S.d.tracks || []).find((t) => t.id === draft.trackId);
  const ep = track && (S.d.episodes || []).find((e) => e.id === track.episodeId);
  return { w, d, draft, track, ep, work: S.d.work, drafts };
}

function touch(w, d) {
  saveLater(P.doc(w, 'drafts', d), { updatedAt: Date.now(), updatedBy: S.user.name }, 2500);
}

// テマ友を画面で直接書き換えているあいだは、保存が終わるまで手元の内容を使う
function scriptOf(draft) {
  const loc = S.ui.scriptLocal;
  if (loc && draft && loc.d === draft.id) {
    if (loc.saved && draft.script === loc.text && JSON.stringify(draft.scriptMarks || []) === JSON.stringify(loc.marks)) S.ui.scriptLocal = null;
    else return { text: loc.text, marks: loc.marks };
  }
  return { text: (draft && draft.script) || '', marks: (draft && draft.scriptMarks) || [] };
}
let scriptTimer = null;
function saveScriptLocal(w, d, text, marks) {
  S.ui.scriptLocal = { d, text, marks, saved: false };
  saveLater(P.doc(w, 'drafts', d), { script: text, scriptMarks: marks, updatedAt: Date.now(), updatedBy: S.user.name }, 700);
  clearTimeout(scriptTimer);
  // タイミングの位置（語句の場所）も、少し落ち着いてから合わせ直す
  scriptTimer = setTimeout(async () => {
    flushAll();
    const blocks = S.d.blocks || [];
    const ops = [];
    for (const b of blocks) {
      const r = resolveAnchor(text, b.anchor);
      if (r.ok && r.offset !== b.anchor.offset) ops.push({ op: 'update', path: P.doc(w, 'blocks', b.id), data: { 'anchor.offset': r.offset } });
      if (b.cueEnd && b.anchorEnd && b.anchorEnd.text) { const e = resolveAnchor(text, b.anchorEnd); if (e.ok && e.offset !== b.anchorEnd.offset) ops.push({ op: 'update', path: P.doc(w, 'blocks', b.id), data: { 'anchorEnd.offset': e.offset } }); }
    }
    if (ops.length) await db.batch(ops);
    if (S.ui.scriptLocal && S.ui.scriptLocal.text === text) S.ui.scriptLocal.saved = true;
  }, 1500);
}

// ツールバーとメニューバーで使う操作：差し込み・行頭の印・文字の色
function docActions(w, d, rows) {
  // 差し込む先の図解：カーソルのある文章の図解、なければ選んでいる図解（いちばん下に入れる）
  const target = () => {
    const el = document.activeElement;
    const blk = el && el.closest && el.closest('[data-pblock]');
    const id = (blk && blk.dataset.pblock) || S.ui.activeBlock;
    for (const row of rows || []) for (const x of row.blocks) if (x.b.id === id) return x.b;
    toast('図解の文章の中をクリックしてから押してください', 'info', 3000);
    return null;
  };
  const add = (kind, e) => {
    const b = target();
    if (!b) return;
    const t = insertTarget(b);
    // 文章の中にカーソルがあるときの「文章」は、欄を分けずに次の行を作る
    if (kind === 'text' && t.itemId) { insertMarker(e, b, '●'); return; }
    insertNew(w, d, b, kind, t, rows);
  };
  const mark = (m, e) => { const b = target(); if (b) insertMarker(e, b, m); };
  const apply = (k, v) => {
    const sel = window.getSelection();
    const node = sel && sel.anchorNode;
    const el = (node && (node.nodeType === 1 ? node : node.parentElement).closest('.rich')) || lastRichEditor();
    if (!el || !applyToSelection(el, k, v)) toast('色を付ける文字を、なぞって選んでください', 'info', 2500);
  };
  return { add, mark, apply };
}

// 文字の色・塗りのツールバー（Word・Googleドキュメントのように、選んだ文字に付ける）
function FormatBar(w, d, rows) {
  const keep = (e) => e.preventDefault();
  const { add, mark, apply } = docActions(w, d, rows);
  const sw = (k, v, label, color, title) => h('button', { class: 'fmt-btn', title, onpointerdown: keep, onclick: () => apply(k, v) },
    h('span', { class: 'fmt-sw', style: k === 'bg' ? { background: color } : { color } }, label));
  return h('div', { class: 'format-bar' },
    h('button', { class: 'fmt-btn fmt-bold', title: '太字（もう一度押すと元に戻す）', onpointerdown: keep, onclick: () => apply('b', 1) }, 'B'),
    h('span', { class: 'fmt-sep' }),
    h('span', { class: 'fmt-label' }, '文字の色'),
    sw('c', 'black', 'A', TEXT_COLORS.black, '黒（自動の青字も黒にする）'),
    sw('c', 'blue', 'A', TEXT_COLORS.blue, '青（更新）'),
    sw('c', 'pink', 'A', TEXT_COLORS.pink, 'ピンク（再更新）'),
    sw('c', 'red', 'A', TEXT_COLORS.red, '赤（重要）'),
    sw('c', 'gray', 'A', 'var(--label-gray)', '灰色（キャラ名と同じ色）'),
    h('button', { class: 'fmt-btn', title: '付けた色を消す（更新した行は自動で青になります）', onpointerdown: keep, onclick: () => apply('c', null) }, '色を消す'),
    h('span', { class: 'fmt-sep' }),
    h('span', { class: 'fmt-label' }, '塗り'),
    sw('bg', 'gray', 'あ', BG_COLORS.gray, '灰色で塗る'),
    h('button', { class: 'fmt-btn', title: '塗りを消す', onpointerdown: keep, onclick: () => apply('bg', null) }, '塗りを消す'),
    h('span', { class: 'fmt-sep' }),
    h('span', { class: 'fmt-label' }, '行頭'),
    ['●', '☆', '＊', '→'].map((m) => h('button', { class: 'fmt-btn', title: `カーソルのある行の頭に「${m}」`, onpointerdown: keep, onclick: (e) => mark(m, e) }, m)),
    h('span', { class: 'fmt-sep' }),
    h('span', { class: 'fmt-label' }, '足す'),
    INSERT_KINDS.map(([k, ic, label]) => h('button', { class: 'fmt-btn fmt-ins', title: `カーソルの位置に${label === '直前の図を複製' ? '直前の図の複製' : label}を入れる`, onpointerdown: keep, onclick: (e) => add(k, e) }, icon(ic, 15), label)),
    h('span', { class: 'fmt-sep' }),
    h('button', { class: 'fmt-btn fmt-ins', title: `選んだ語句・図解にコメント（${MOD}+Alt+M）`, onpointerdown: keep, onclick: startComment }, icon('comment', 15), 'コメント'));
}

// テマ友の段（行のまとまり）を、その場で書き換えられる欄にする
// 指で使う端末では、テマ友の行を押すたびにキーボードが出ないよう、ふだんは書き換えられないようにしておく
// （行を押して出る「文字を直す」で、その段だけ書き換えられる）
const touchOnly = () => window.matchMedia && window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(any-pointer: fine)').matches;

function ScriptEditor(w, d, draft, row, hls, allText, allMarks) {
  const lines = row.lines;
  const start = lines[0].start, end = lines[lines.length - 1].end;
  const at = attrsOf(allText, allMarks);
  const lineSel = S.ui.lineSel;
  return RichEdit({
    key: 'se-' + row.start, cls: 'script-ed' + (S.ui.scriptTyping === row.start ? ' typing' : ''), pkey: 'script@' + start,
    editable: !touchOnly() || S.ui.scriptTyping === row.start,
    sig: allText.slice(start, end) + '|' + JSON.stringify(allMarks.filter((m) => m.e > start && m.s < end)) + '|' + JSON.stringify(hls) + '|' + lineSel + '|' + lines.map((l) => (l.indent ? 1 : 0) + (l.label ? 'L' + l.label.s + '-' + l.label.e : '')).join(','),
    lines: () => lines.map((l) => {
      const cls = 'rl sline' + (l.indent ? ' indent' : '') + (l.blank ? ' blank' : '') + (lineSel === l.start ? ' picked' : '');
      if (l.blank || l.end === l.start) return h('div', { class: cls, 'data-ls': l.start, onclick: (e) => onLine(e, l) }, h('span', { 'data-s': l.start, 'data-blank': '1' }), h('br'));
      // 1文字ずつの見た目（キャラ名・タイミングの語句・印・色・塗り）でまとめる
      const look = (i) => {
        const lab = l.label && i >= l.label.s && i < l.label.e;
        const hl = hls.some(([a, b]) => i >= a && i < b);
        const mk = (l.hide || []).some(([a, b]) => i >= a && i < b);
        const gray = (l.gray || []).some(([a, b]) => i >= a && i < b);
        return [lab || gray ? 1 : 0, hl ? 1 : 0, mk ? 1 : 0, at.c[i] || '', at.bg[i] || '', at.b[i] || ''].join('/');
      };
      const segs = [];
      let i = l.start;
      while (i < l.end) {
        const k = look(i);
        let j = i + 1;
        while (j < l.end && look(j) === k) j++;
        segs.push([i, j, k]);
        i = j;
      }
      return h('div', { class: cls, 'data-ls': l.start, onclick: (e) => onLine(e, l) }, segs.map(([a, b, k]) => {
        const [lab, hl, mk, c, bg, bo] = k.split('/');
        return h('span', {
          'data-s': a, 'data-c': c, 'data-bg': bg, 'data-b': bo,
          class: [lab === '1' ? 'spk' : '', hl === '1' ? 'hl' : '', mk === '1' ? 'mk' : ''].filter(Boolean).join(' ') || null,
          style: markStyle(c, bg, bo),
        }, allText.slice(a, b));
      }));
    }),
    onChange: (slice, c, bg, bo) => {
      const text = allText.slice(0, start) + slice + allText.slice(end);
      const nc = [...at.c.slice(0, start), ...c, ...at.c.slice(end)];
      const nbg = [...at.bg.slice(0, start), ...bg, ...at.bg.slice(end)];
      const nb = [...at.b.slice(0, start), ...bo, ...at.b.slice(end)];
      saveScriptLocal(w, d, text, marksOf(nc, nbg, nb));
      rerender();
    },
  });
}

function autosize(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 2 + 'px';
}

// ---------- テーマ活動の友上の選択 ----------
function pointOffset(node, off) {
  let el = node.nodeType === 3 ? node.parentElement : node;
  if (node.nodeType !== 3) {
    const child = node.childNodes[off];
    const probe = child && child.nodeType === 1 ? (child.matches('[data-s]') ? child : child.querySelector('[data-s]')) : null;
    if (probe) return +probe.dataset.s;
    const all = node.querySelectorAll ? node.querySelectorAll('[data-s]') : [];
    if (all.length) { const last = all[all.length - 1]; return +last.dataset.s + (last.dataset.blank ? 0 : last.textContent.length); }
    el = node.closest && node.closest('[data-s]');
    if (!el) return null;
    return +el.dataset.s;
  }
  el = el && el.closest('[data-s]');
  if (!el) return null;
  return +el.dataset.s + (el.dataset.blank ? 0 : off);
}

document.addEventListener('selectionchange', () => {
  if (S.route.name !== 'draft') return;
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount) return;
  const r = sel.getRangeAt(0);
  if (r.collapsed) return;
  const root = document.querySelector('.sheet-edit');
  if (!root || !root.contains(r.commonAncestorContainer)) return;
  const { draft } = ctx();
  if (!draft) return;
  const text = scriptOf(draft).text;
  let a = pointOffset(r.startContainer, r.startOffset);
  let b = pointOffset(r.endContainer, r.endOffset);
  if (a == null || b == null) return;
  if (b < a) [a, b] = [b, a];
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  if (b <= a) return;
  const cur = S.ui.sel;
  if (cur && cur.a === a && cur.b === b) return;
  S.ui.sel = { a, b, text: text.slice(a, b) };
  S.ui.lineSel = null;
  rerender();
});

function onLine(e, line) {
  const s = window.getSelection();
  if (s && !s.isCollapsed) return;
  const { draft } = ctx();
  const text = scriptOf(draft).text;
  S.ui.lineSel = line.start;
  const rowEl = e.target.closest('.srow');
  S.ui.lineRow = rowEl ? +rowEl.getAttribute('data-prow') : null;
  S.ui.lineText = text.slice(line.start, line.end);
  S.ui.lineAuto = autoTiming(text, line);
  S.ui.lineInfo = line;
  S.ui.sel = null;
  rerender();
}

// 行の最初の数語をタイミングにする（キャラクター名は除く）
export function autoTiming(text, line) {
  let start = line.label ? line.label.e : line.body != null ? line.body : line.start;
  const body = text.slice(start, line.end);
  const lead = body.match(/^\s*/)[0].length;
  start += lead;
  const rest = text.slice(start, line.end);
  if (!rest.trim()) return null;
  let t;
  if (/^[\x00-\x7f]/.test(rest)) {
    const m = rest.match(/^\S+(?:\s+\S+){0,2}/);
    t = m ? m[0] : rest;
    const cut = t.search(/[.!?;:](\s|$)/);
    if (cut > 0) t = t.slice(0, cut + 1);
  } else {
    const m = rest.match(/^[^、。！？!?,，\s]{1,10}[、。！？!?,，]?/);
    t = m ? m[0] : rest.slice(0, 10);
  }
  return { offset: start, text: t };
}

function clearSel() {
  S.ui.sel = null; S.ui.lineSel = null; S.ui.reanchor = null; S.ui.reanchorEnd = false; S.ui.rangeStart = null;
  const s = window.getSelection();
  if (s) s.removeAllRanges();
  rerender();
}

async function makeBlock(withCue) {
  const { w, d } = ctx();
  let offset, anchorText, cue = '';
  if (S.ui.sel) {
    offset = S.ui.sel.a; anchorText = S.ui.sel.text;
    if (withCue) cue = S.ui.sel.text.replace(/\s*\n\s*/g, ' ').slice(0, 80);
  } else if (S.ui.lineSel != null) {
    const a = S.ui.lineAuto;
    if (a) { offset = a.offset; anchorText = a.text; cue = a.text; }
    else { offset = S.ui.lineSel; anchorText = ''; }
  } else return;
  const { id, itemId } = await createBlock(w, d, { cue, offset, anchorText });
  S.ui.focusItem = itemId;
  S.ui.activeBlock = id;
  touch(w, d);
  clearSel();
}

// タイミングの文字：テマ友の中の、付けた位置の文章
const cueOf = (t) => String(t || '').replace(/\s*\n\s*/g, ' ').trim().slice(0, 80);
function cueText(b, r) {
  if (!b.cue) return '';
  const { draft } = ctx();
  const text = scriptOf(draft).text;
  const t = b.anchor && b.anchor.text;
  if (t && r && r.ok && text.substr(r.offset, t.length) === t) return cueOf(t);
  return b.cue;
}

// 付け替え先：なぞって選んだ語句。行をタップしたときは、その行の最初の数語
const reanchorPick = () => (S.ui.sel ? { a: S.ui.sel.a, text: S.ui.sel.text }
  : S.ui.lineSel != null && S.ui.lineAuto ? { a: S.ui.lineAuto.offset, text: S.ui.lineAuto.text } : null);
async function reanchorTo(blockId) {
  const { w, d } = ctx();
  const pick = reanchorPick();
  if (!pick) return;
  if (S.ui.reanchorEnd) return reanchorEndTo(blockId, pick);
  // 範囲の図解は、始まりが終わりより後ろにならないようにする
  const b = (S.d.blocks || []).find((x) => x.id === blockId);
  const end = b && b.cueEnd && b.anchorEnd && b.anchorEnd.text ? resolveAnchor(scriptOf(ctx().draft).text, b.anchorEnd) : null;
  if (end && end.ok && pick.a >= end.offset) { toast('始まりは、終わりのタイミングより前を選んでください', 'info', 3000); return; }
  // 位置を付け替えたら、タイミングの文字も選んだテマ友の文章にする
  await db.update(P.doc(w, 'blocks', blockId), { anchor: { offset: pick.a, text: pick.text }, cue: cueOf(pick.text) });
  touch(w, d);
  clearSel();
  toast('タイミングを付け替えました');
}
// 《A》～《B》の終わりのタイミングを付ける・付け替える（始まりより後ろだけ）
async function reanchorEndTo(blockId, pick) {
  const { w, d, draft } = ctx();
  const b = (S.d.blocks || []).find((x) => x.id === blockId);
  if (!b) return;
  const start = resolveAnchor(scriptOf(draft).text, b.anchor);
  if (pick.a <= (start.ok ? start.offset : b.anchor.offset)) { toast('終わりは、始まりのタイミングより後ろを選んでください', 'info', 3000); return; }
  await db.update(P.doc(w, 'blocks', blockId), { anchorEnd: { offset: pick.a, text: pick.text }, cueEnd: cueOf(pick.text) });
  touch(w, d);
  clearSel();
  toast('終わりのタイミングを付けました');
}
async function clearCueEnd(blockId) {
  const { w, d } = ctx();
  await db.update(P.doc(w, 'blocks', blockId), { cueEnd: DEL, anchorEnd: DEL });
  touch(w, d);
  clearSel();
}
// タイミングの付け替えを始める（end=true なら終わりのタイミング）
function startReanchor(blockId, end) {
  S.ui.reanchor = blockId; S.ui.reanchorEnd = !!end; S.ui.rangeStart = null;
  S.ui.sel = null; S.ui.lineSel = null;
  rerender();
}
// 範囲（《A》～《B》）で図解を作る：選んだ語句を始まりにして、終わりを選んでもらう
function startRange() {
  const pick = reanchorPick();
  if (!pick) return;
  S.ui.rangeStart = { a: pick.a, text: pick.text };
  S.ui.sel = null; S.ui.lineSel = null;
  const s = window.getSelection();
  if (s) s.removeAllRanges();
  rerender();
}
async function makeRangeBlock() {
  const { w, d } = ctx();
  const st = S.ui.rangeStart, pick = reanchorPick();
  if (!st || !pick) return;
  if (pick.a <= st.a) { toast('終わりは、始まりのタイミングより後ろを選んでください', 'info', 3000); return; }
  const { id, itemId } = await createBlock(w, d, { cue: cueOf(st.text), offset: st.a, anchorText: st.text });
  await db.update(P.doc(w, 'blocks', id), { anchorEnd: { offset: pick.a, text: pick.text }, cueEnd: cueOf(pick.text) });
  S.ui.focusItem = itemId;
  S.ui.activeBlock = id;
  touch(w, d);
  clearSel();
}
async function clearCue(blockId) {
  const { w, d } = ctx();
  await db.update(P.doc(w, 'blocks', blockId), { cue: '' });
  touch(w, d);
  clearSel();
}

// キャラクター名（薄い文字）と字下げの自動判定を、行ごとに手で直す
// patch：{ n: キャラクター名の文字数 | null（自動）, ind: true/false | null（自動） }。all=true ならすべて自動に戻す
async function setLineFix(lineText, patch, all) {
  const { w, d, draft } = ctx();
  const list = (draft.spkFix || []).filter((f) => f.t !== lineText);
  const cur = (draft.spkFix || []).find((f) => f.t === lineText) || {};
  if (!all) {
    const f = { t: lineText };
    for (const k of ['n', 'ind']) {
      const v = k in patch ? patch[k] : cur[k];
      if (v != null) f[k] = v;
    }
    if (f.n != null || f.ind != null) list.push(f);
  }
  await db.update(P.doc(w, 'drafts', d), { spkFix: list });
  clearSel();
}
// 文字の位置から、その行を探す
function lineAt(offset) {
  const { draft } = ctx();
  const text = (draft && draft.script) || '';
  return parseLines(text, draft && draft.spkFix).find((l) => offset >= l.start && offset <= l.end) || null;
}
function LineFixButtons() {
  const { draft } = ctx();
  const text = (draft && draft.script) || '';
  const keep = (e) => e.preventDefault();
  const sel = S.ui.sel;
  const line = sel ? lineAt(sel.a) : S.ui.lineInfo;
  if (!line || line.blank) return [];
  const t = text.slice(line.start, line.end);
  const btns = [];
  if (sel) {
    // 行の頭からなぞった部分を、キャラクター名（薄い文字）にする
    if (sel.b <= line.end && !text.slice(line.start, sel.a).trim()) {
      btns.push(h('button', { class: 'btn', onpointerdown: keep, onclick: () => setLineFix(t, { n: sel.b - line.start }) }, '選んだ部分をキャラ名にする'));
    }
    return btns;
  }
  if (line.label) btns.push(h('button', { class: 'btn', onpointerdown: keep, onclick: () => setLineFix(t, { n: 0 }) }, 'キャラ名ではない'));
  else {
    const c = t.search(/[:：]/);
    if (c > 0) btns.push(h('button', { class: 'btn', onpointerdown: keep, onclick: () => setLineFix(t, { n: c + 1 }) }, `「${t.slice(0, Math.min(c, 12)).trim()}${c > 12 ? '…' : ''}」はキャラ名`));
  }
  btns.push(h('button', { class: 'btn', onpointerdown: keep, onclick: () => setLineFix(t, { ind: !line.indent }) }, line.indent ? '字下げしない' : '字下げする'));
  if (line.fixed) btns.push(h('button', { class: 'btn', onpointerdown: keep, onclick: () => setLineFix(t, {}, true) }, '自動判定に戻す'));
  return btns;
}

export function SelectionBar() {
  if (S.route.name !== 'draft') return null;
  const { sel, lineSel, reanchor, rangeStart } = S.ui;
  if (!sel && lineSel == null && !reanchor && !rangeStart) return null;
  const preview = (t) => { t = (t || '').replace(/\s+/g, ' '); return t.length > 28 ? t.slice(0, 28) + '…' : t; };
  const keep = (e) => e.preventDefault();
  if (rangeStart) {
    const pick = reanchorPick();
    return h('div', { class: 'selbar' },
      h('div', { class: 'selbar-text' }, pick ? `タイミング：《${preview(rangeStart.text)}》～《${preview(pick.text)}》` : `《${preview(rangeStart.text)}》～ の終わりを、行をタップするか語句をなぞって選んでください`),
      h('div', { class: 'selbar-btns' },
        pick ? h('button', { class: 'btn primary', onpointerdown: keep, onclick: makeRangeBlock }, 'この範囲で図解を追加') : null,
        h('button', { class: 'btn ghost', onpointerdown: keep, onclick: clearSel }, 'やめる')));
  }
  if (reanchor && S.ui.reanchorEnd) {
    const pick = reanchorPick();
    const b = (S.d.blocks || []).find((x) => x.id === reanchor);
    return h('div', { class: 'selbar' },
      h('div', { class: 'selbar-text' }, pick ? `終わりのタイミングを《${preview(pick.text)}》にします` : '終わりのタイミングを、左のテーマ活動の友で行をタップするか、語句をなぞって選んでください'),
      h('div', { class: 'selbar-btns' },
        pick ? h('button', { class: 'btn primary', onpointerdown: keep, onclick: () => reanchorTo(reanchor) }, 'ここを終わりにする') : null,
        !pick && b && b.cueEnd ? h('button', { class: 'btn', onpointerdown: keep, onclick: () => clearCueEnd(reanchor) }, '終わりのタイミングを外す') : null,
        h('button', { class: 'btn ghost', onpointerdown: keep, onclick: clearSel }, 'やめる')));
  }
  if (reanchor) {
    const pick = reanchorPick();
    return h('div', { class: 'selbar' },
      h('div', { class: 'selbar-text' }, pick ? `タイミングを《${preview(pick.text)}》に付け替えます` : '左のテーマ活動の友で、行をタップするか、語句をなぞって選んでください'),
      h('div', { class: 'selbar-btns' },
        pick ? h('button', { class: 'btn primary', onpointerdown: keep, onclick: () => reanchorTo(reanchor) }, 'ここに付け替える') : null,
        !pick ? h('button', { class: 'btn', onpointerdown: keep, onclick: () => clearCue(reanchor) }, 'タイミングなしにする') : null,
        h('button', { class: 'btn ghost', onpointerdown: keep, onclick: clearSel }, 'やめる')));
  }
  return h('div', { class: 'selbar' },
    h('div', { class: 'selbar-text' }, sel ? `タイミング：《${preview(sel.text)}》` : S.ui.lineAuto ? `タイミング：《${preview(S.ui.lineAuto.text)}》` : 'この行（空行）'),
    h('div', { class: 'selbar-btns' },
      h('button', { class: 'btn primary', onpointerdown: keep, onclick: () => makeBlock(true) }, sel ? '選んだ語句で図解を追加' : 'この行に図解を追加'),
      reanchorPick() ? h('button', { class: 'btn', onpointerdown: keep, onclick: startRange, title: 'ここを始まりにして、次に終わりのタイミングを選びます' }, 'ここから範囲で追加') : null,
      h('button', { class: 'btn', onpointerdown: keep, onclick: startComment, title: `${sel ? '選んだ語句' : 'この行'}にコメントします（${MOD}+Alt+M）` }, icon('comment', 16), 'コメント'),
      LineFixButtons(),
      lineSel != null && S.ui.lineRow != null && touchOnly() ? h('button', { class: 'btn', onpointerdown: keep, onclick: startScriptTyping }, '文字を直す') : null,
      h('button', { class: 'btn ghost selbar-close', onpointerdown: keep, onclick: clearSel, 'aria-label': '閉じる', title: '閉じる' }, icon('close', 20))));
}

// 指で使う端末：押した行の段だけ書き換えられるようにして、行の終わりにカーソルを置く
function startScriptTyping() {
  const row = S.ui.lineRow, ls = S.ui.lineSel;
  S.ui.scriptTyping = row;
  clearSel();
  requestAnimationFrame(() => {
    const el = document.querySelector(`.srow[data-prow="${row}"] .script-ed`);
    if (!el) return;
    el.focus();
    const line = el.querySelector(`[data-ls="${ls}"]`);
    const r = document.createRange();
    if (line) { r.selectNodeContents(line); r.collapse(false); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); }
  });
}
// 書き換えている段から離れたら、また書き換えられない状態に戻す
document.addEventListener('focusout', (e) => {
  if (S.ui.scriptTyping == null || !e.target.closest || !e.target.closest('.script-ed')) return;
  setTimeout(() => {
    const a = document.activeElement;
    if (a && a.closest && a.closest('.script-ed.typing, .format-bar')) return;
    S.ui.scriptTyping = null;
    rerender();
  }, 200);
});

// 新しい図解の位置より前にある、最後の図（人の位置を引き継ぐため）

// ---------- 図解の項目操作 ----------
function blockPath(w, b) { return P.doc(w, 'blocks', b.id); }

async function moveItem(w, b, items, i, to) {
  if (to < 0 || to >= items.length || to === i) return;
  const a = items.slice();
  const [m] = a.splice(i, 1);
  a.splice(to, 0, m);
  const patch = {};
  a.forEach((it, k) => { patch[`items.${it.id}.order`] = k + 1; });
  await db.update(blockPath(w, b), patch);
}

// 図・写真を、文章の欄の cut 行目の前に入れる（文章はそこで2つに分ける）
async function moveIntoText(w, b, items, i, textId, cut) {
  const path = blockPath(w, b);
  const patch = { ...takePending(path) };
  const raw = (b.items && b.items[textId]) || items.find((x) => x.id === textId);
  const text = raw.text || '';
  const lines = text.split('\n');
  if (cut <= 0 || cut >= lines.length) return;
  const pos = lines.slice(0, cut).reduce((n, ln) => n + ln.length + 1, 0);
  const { before, after } = splitText(text, raw.marks || [], pos);
  if (!before) return;
  const moving = items[i];
  const rest = items.filter((_, k) => k !== i);
  const t = rest.findIndex((x) => x.id === textId);
  patch[`items.${textId}.text`] = before.text;
  patch[`items.${textId}.marks`] = before.marks;
  const tail = after ? { id: newId(8), kind: 'text', ...after } : null;
  const seq = [...rest.slice(0, t + 1), moving, ...(tail ? [tail] : []), ...rest.slice(t + 1)];
  seq.forEach((it, k) => {
    if (it === tail) { const { id, ...r } = it; patch[`items.${id}`] = { ...r, order: k + 1 }; }
    else patch[`items.${it.id}.order`] = k + 1;
  });
  await db.update(path, patch);
  touch(w, S.route.params.d);
}

// 説明・図・写真を、つまみをドラッグ（スマホは指）して並べ替える。
// 高さがまちまちなので、動かしている間は画面の要素を直接ずらし、離したときに順番を保存する
function startItemDrag(e, w, b, items, i) {
  e.preventDefault();
  const el = e.target.closest('.item');
  const box = el && el.parentElement;
  if (!box) return;
  const els = [...box.children].filter((x) => x.classList.contains('item'));
  if (els.length < 2) return;
  const rects = els.map((x) => x.getBoundingClientRect());
  const gap = els.length > 1 ? Math.max(0, rects[1].top - rects[0].bottom) : 0;
  const myH = rects[i].height + gap;
  const startY = e.clientY;
  let to = i;
  // 図・写真は、文章の欄の行と行の間にも落とせる（落とした所で文章を2つに分ける）
  let into = null; // { itemId, cut（何行目の前で分けるか） }
  const mark = document.createElement('div');
  mark.className = 'drop-line';
  const canSplit = items[i].kind !== 'text';
  const textGap = (y) => {
    if (!canSplit) return null;
    for (let k = 0; k < els.length; k++) {
      const tid = els[k].dataset.item;
      const tit = items.find((x) => x.id === tid);
      if (k === i || !tit || tit.kind !== 'text') continue;
      const lines = [...els[k].querySelectorAll('.note-ed .rl')];
      if (lines.length < 2) continue;
      const lr = lines.map((x) => x.getBoundingClientRect());
      if (y < lr[0].top + lr[0].height / 2 || y > lr[lr.length - 1].bottom - lr[lr.length - 1].height / 2) continue;
      let best = 1;
      for (let j = 1; j < lr.length; j++) if (Math.abs(lr[j].top - y) < Math.abs(lr[best].top - y)) best = j;
      return { itemId: tid, cut: best, rect: { left: lr[best].left, width: lr[best].width, top: (lr[best - 1].bottom + lr[best].top) / 2 } };
    }
    return null;
  };
  el.classList.add('dragging');
  try { e.target.setPointerCapture(e.pointerId); } catch (er) { /* noop */ }
  const move = (ev) => {
    const dy = ev.clientY - startY;
    el.style.transform = `translateY(${dy}px)`;
    into = textGap(ev.clientY);
    if (into) {
      els.forEach((x, k) => { if (k !== i) x.style.transform = ''; });
      Object.assign(mark.style, { left: into.rect.left + 'px', width: into.rect.width + 'px', top: (into.rect.top - 1.5) + 'px' });
      if (!mark.parentNode) document.body.appendChild(mark);
      if (ev.clientY < 80) window.scrollBy(0, -10);
      else if (ev.clientY > window.innerHeight - 60) window.scrollBy(0, 10);
      return;
    }
    mark.remove();
    // 動かしている向きの端（下へなら下の端、上へなら上の端）が、ほかの項目の真ん中を越えたら入れ替える
    // （写真のように背の高いものでも、少し動かすだけで短い文章の向こうへ行けるように）
    const lo = rects[i].bottom + dy, hi = rects[i].top + dy;
    to = i;
    for (let k = 0; k < els.length; k++) {
      const c = rects[k].top + rects[k].height / 2;
      if (k > i && dy > 0 && lo > c) to = k;
      if (k < i && dy < 0 && hi < c && to === i) to = k;
    }
    els.forEach((x, k) => {
      if (k === i) return;
      const shift = i < to && k > i && k <= to ? -myH : i > to && k < i && k >= to ? myH : 0;
      x.style.transform = shift ? `translateY(${shift}px)` : '';
    });
    if (ev.clientY < 80) window.scrollBy(0, -10);
    else if (ev.clientY > window.innerHeight - 60) window.scrollBy(0, 10);
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    el.classList.remove('dragging');
    mark.remove();
    // 元の位置へ戻るアニメーションは出さない（すぐに新しい順番で描き直すため）
    els.forEach((x) => { x.style.transition = 'none'; x.style.transform = ''; });
    setTimeout(() => els.forEach((x) => { x.style.transition = ''; }), 300);
    if (into) moveIntoText(w, b, items, i, into.itemId, into.cut);
    else if (to !== i) moveItem(w, b, items, i, to);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

async function removeItem(w, d, b, it, quiet) {
  if (it.kind !== 'text' && !quiet && !(await confirmBox(it.kind === 'diagram' ? 'この図を削除しますか？' : 'この写真を削除しますか？', { ok: '削除', danger: true }))) return;
  const ops = [{ op: 'update', path: blockPath(w, b), data: { [`items.${it.id}`]: DEL } }];
  if (it.refId) ops.push({ op: 'remove', path: P.doc(w, it.kind === 'diagram' ? 'diagrams' : 'images', it.refId) });
  await db.batch(ops);
  touch(w, d);
  if (quiet) toast(`${ITEM_NAME[it.kind] || '項目'}を削除しました（${MOD}Z で元に戻せます）`);
}

// 図・写真を押して選ぶ（Googleドキュメントの画像と同じ：選んで Delete で消す、Enter で編集）
function selectItem(it, el) {
  if (S.ui.selItem !== it.id) { S.ui.selItem = it.id; rerender(); }
  const box = el && el.closest && el.closest('.item');
  if (box && document.activeElement !== box) box.focus({ preventScroll: true });
}
function itemKeys(e, w, d, b, it, i, items) {
  if (e.target !== e.currentTarget && !(e.target.classList && e.target.classList.contains('thumb'))) return; // 見出しの欄やボタンを使っているとき
  const mod = e.ctrlKey || e.metaKey;
  const focusAt = (k) => {
    const el = document.querySelector(`[data-pblock="${b.id}"] [data-item="${items[k] && items[k].id}"]`);
    if (!el) return;
    if (items[k].kind === 'text') { const r = el.querySelector('.rich'); if (r) r.focus(); S.ui.selItem = null; rerender(); }
    else { S.ui.selItem = items[k].id; el.focus(); rerender(); }
  };
  if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); S.ui.selItem = null; removeItem(w, d, b, it, true); }
  else if (e.key === 'Enter' && it.kind === 'diagram') { e.preventDefault(); openEditor(w, it.refId); }
  else if (e.key === 'Escape') { e.preventDefault(); S.ui.selItem = null; e.currentTarget.blur(); rerender(); }
  else if (mod && e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); moveItem(w, b, items, i, i + (e.key === 'ArrowUp' ? -1 : 1)); }
  else if (!mod && (e.key === 'ArrowUp' || e.key === 'ArrowLeft')) { e.preventDefault(); focusAt(i - 1); }
  else if (!mod && (e.key === 'ArrowDown' || e.key === 'ArrowRight')) { e.preventDefault(); focusAt(i + 1); }
  else if (mod && e.key.toLowerCase() === 'd' && it.kind === 'diagram') { e.preventDefault(); duplicateDiagram(w, d, b, it); }
}
// 選んだ図・写真の外を押したら、選ぶのをやめる
document.addEventListener('pointerdown', (e) => {
  if (S.ui.selItem && !(e.target.closest && e.target.closest(`[data-item="${S.ui.selItem}"]`))) { S.ui.selItem = null; rerender(); }
}, true);

async function removeBlock(w, d, b) {
  if (!(await confirmBox(`《${b.cue || 'タイミングなし'}》の図解を削除しますか？\n中の図・写真も消えます。`, { ok: '削除', danger: true }))) return;
  const ops = [{ op: 'remove', path: blockPath(w, b) }];
  for (const it of itemsOf(b)) if (it.refId) ops.push({ op: 'remove', path: P.doc(w, it.kind === 'diagram' ? 'diagrams' : 'images', it.refId) });
  await db.batch(ops);
  touch(w, d);
}

// 表示順で直前にある図を探す
function previousDiagram(rows, block, beforeOrder = Infinity) {
  let last = null;
  for (const row of rows) {
    for (const { b } of row.blocks) {
      for (const it of itemsOf(b)) {
        if (b.id === block.id && (it.order || 0) >= beforeOrder) return last;
        if (it.kind === 'diagram') last = it;
      }
      if (b.id === block.id) return last;
    }
  }
  return last;
}

// ---------- 図解のページ（タイミングごとに、文章・図・写真を1枚のページのように並べる） ----------
// 中身はこれまでどおり items（order の順に並べたもの）。文章の途中に図や写真を差し込むときは、その文章を2つに分ける

// 差し込む先を決める。at を渡せばその位置（何番目の前か）。なければ、この図解の文章の欄にカーソルがあればその位置、それもなければいちばん下
function insertTarget(b, at) {
  if (at != null) return { at };
  const el = document.activeElement;
  const pk = el && el._rtSetup && el.dataset.pkey;
  const blk = el && el.closest && el.closest('[data-pblock]');
  if (pk && pk.startsWith('note:') && blk && blk.dataset.pblock === b.id) {
    const sel = selectionIn(el) || el._lastSel;
    if (sel) return { itemId: pk.slice(5), pos: sel[0] };
  }
  return { at: Infinity };
}

// 文章を行の区切りで2つに分ける（カーソルが行の途中なら、その行の終わりで分ける）
function splitText(text, marks, pos) {
  const lines = text.split('\n');
  let li = 0, st = 0;
  while (li < lines.length - 1 && pos > st + lines[li].length) { st += lines[li].length + 1; li++; }
  const cutLine = pos <= st ? li : li + 1;
  const beforeLen = lines.slice(0, cutLine).reduce((n, ln) => n + ln.length + 1, 0) - 1;
  const at = attrsOf(text, marks);
  const part = (a, z) => ({ text: text.slice(a, z), marks: marksOf(at.c.slice(a, z), at.bg.slice(a, z), at.b.slice(a, z)) });
  const before = cutLine > 0 ? part(0, beforeLen) : null;
  const after = cutLine < lines.length ? part(beforeLen + 1, text.length) : null;
  return { before, after: after && after.text.trim() ? after : null };
}

// newOnes（{ kind, ... } の配列）を差し込み、新しい項目の id を返す
async function insertItems(w, d, b, target, newOnes) {
  const items = itemsOf(b);
  const path = blockPath(w, b);
  const patch = { ...takePending(path) }; // 打ち込み中でまだ保存していない文章も、ここで一緒に保存する
  let at = Math.min(target.at == null ? items.length : target.at, items.length);
  let tail = null;
  if (target.itemId) {
    const idx = items.findIndex((x) => x.id === target.itemId);
    if (idx < 0) at = items.length;
    else {
      const raw = (b.items && b.items[target.itemId]) || items[idx];
      const { before, after } = splitText(raw.text || '', raw.marks || [], target.pos || 0);
      if (!before) at = idx;
      else {
        at = idx + 1;
        if (after) {
          patch[`items.${target.itemId}.text`] = before.text;
          patch[`items.${target.itemId}.marks`] = before.marks;
          tail = { id: newId(8), kind: 'text', ...after };
        }
      }
    }
  }
  const added = newOnes.map((it) => ({ id: newId(8), ...it }));
  const seq = [...items.slice(0, at), ...added, ...(tail ? [tail] : []), ...items.slice(at)];
  const fresh = new Set([...added, ...(tail ? [tail] : [])]);
  seq.forEach((it, k) => {
    if (fresh.has(it)) { const { id, ...rest } = it; patch[`items.${id}`] = { ...rest, order: k + 1 }; }
    else patch[`items.${it.id}.order`] = k + 1;
  });
  await db.update(path, patch);
  touch(w, d);
  return added.map((x) => x.id);
}

// 差し込む位置より前にある、いちばん近い図
function diagramBefore(rows, b, target) {
  const items = itemsOf(b);
  let order = Infinity;
  if (target.itemId) { const it = items.find((x) => x.id === target.itemId); if (it) order = (it.order || 0) + 0.5; }
  else if (target.at < items.length) order = items[target.at].order || 0;
  return previousDiagram(rows, b, order);
}

// 文章・図・写真をページに足す
async function insertNew(w, d, b, kind, target, rows) {
  if (kind === 'text') {
    const [id] = await insertItems(w, d, b, target, [{ kind: 'text', text: '● ' }]);
    S.ui.focusItem = id;
    return;
  }
  if (kind === 'diagram' || kind === 'copy') {
    let shapes = {};
    if (kind === 'copy') {
      const prev = diagramBefore(rows, b, target);
      const src = prev && ((S.d.diagrams || []).find((g) => g.id === prev.refId) || await db.get(P.doc(w, 'diagrams', prev.refId)));
      shapes = (src && src.shapes) || {};
    }
    const gid = await createDiagram(w, d, shapes);
    await insertItems(w, d, b, target, [{ kind: 'diagram', refId: gid, caption: '' }]);
    openEditor(w, gid);
    return;
  }
  if (kind === 'image') {
    const f = await pickFile('image/*');
    if (f) await insertImages(w, d, b, target, [f]);
  }
}

async function insertImages(w, d, b, target, files) {
  try {
    toast('写真を縮小して保存しています…');
    const refs = [];
    for (const f of files) refs.push(await createImage(w, d, await compressImage(f)));
    await insertItems(w, d, b, target, refs.map((refId) => ({ kind: 'image', refId, caption: '', w: 68 })));
  } catch (e) { toast(e.message || String(e), 'error', 6000); }
}

// 文章の欄の先頭で Backspace：前も文章ならつなげる。空の欄なら消す
function noteKeyDown(e, el, w, d, b, it) {
  if (e.key !== 'Backspace' || e.isComposing) return false;
  const sel = selectionIn(el);
  if (!sel || sel[0] !== 0 || sel[1] !== 0) return false;
  const items = itemsOf(b);
  const idx = items.findIndex((x) => x.id === it.id);
  const prev = items[idx - 1];
  const cur = readEditor(el);
  const path = blockPath(w, b);
  if (prev && prev.kind === 'text') {
    e.preventDefault();
    const pr = (b.items && b.items[prev.id]) || prev;
    const pt = pr.text || '';
    const pa = attrsOf(pt, pr.marks || []);
    const text = pt + '\n' + cur.text;
    const marks = marksOf([...pa.c, null, ...cur.c], [...pa.bg, null, ...cur.bg], [...pa.b, null, ...cur.b]);
    const patch = { ...takePending(path), [`items.${prev.id}.text`]: text, [`items.${prev.id}.marks`]: marks, [`items.${it.id}`]: DEL };
    if (b.items && b.items[prev.id]) { b.items[prev.id].text = text; b.items[prev.id].marks = marks; }
    focusNoteLater(prev.id, pt.length + 1);
    db.update(path, patch).then(() => touch(w, d));
    return true;
  }
  if (!cur.text && items.length > 1) {
    e.preventDefault();
    const back = items.slice(0, idx).reverse().find((x) => x.kind === 'text');
    if (back) focusNoteLater(back.id, ((b.items[back.id] || back).text || '').length);
    db.update(path, { ...takePending(path), [`items.${it.id}`]: DEL }).then(() => touch(w, d));
    return true;
  }
  return false;
}
function focusNoteLater(itemId, pos) {
  let n = 0;
  const tryFocus = () => {
    const el = document.querySelector(`.rich[data-pkey="note:${itemId}"]`);
    if (el) { el.focus(); setSelectionIn(el, pos); return; }
    if (++n < 20) setTimeout(tryFocus, 30);
  };
  setTimeout(tryFocus, 30);
}

// 行頭に「●」などを入れる（カーソルのある行。行の途中なら次の行を作る）。カーソルがどこにもなければ、いちばん下の文章の終わりに
function insertMarker(e, b, mark) {
  e.preventDefault();
  let el = document.activeElement;
  const blk = el && el.closest && el.closest('[data-pblock]');
  if (!(el && el._rtSetup && blk && blk.dataset.pblock === b.id && (el.dataset.pkey || '').startsWith('note:'))) {
    const all = [...document.querySelectorAll(`[data-pblock="${b.id}"] .rich.note-ed`)];
    el = all[all.length - 1];
    if (!el) { toast('先に「文章」を足してください'); return; }
  }
  const m = readEditor(el);
  const v = m.text;
  const sel = document.activeElement === el ? selectionIn(el) : null;
  const pos = sel ? sel[0] : v.length;
  const ls = v.lastIndexOf('\n', pos - 1) + 1;
  const le = v.indexOf('\n', pos) === -1 ? v.length : v.indexOf('\n', pos);
  const line = v.slice(ls, le);
  let at, del, ins;
  const head = line.match(/^(●|☆|＊|→|・)\s?/);
  if (!line.trim() || (head && head[0].length === line.length)) { at = ls; del = line.length; ins = mark + ' '; }
  else if (pos === ls && head) { at = ls; del = head[0].length; ins = mark + ' '; }
  else { at = le; del = 0; ins = '\n' + mark + ' '; }
  const text = v.slice(0, at) + ins + v.slice(at + del);
  const fill = (arr) => [...arr.slice(0, at), ...Array.from(ins, () => null), ...arr.slice(at + del)];
  el._rt.onChange(text, fill(m.c), fill(m.bg), fill(m.b));
  rerender();
  setTimeout(() => { el.focus(); setSelectionIn(el, at + ins.length); }, 0);
}

// 文章の欄（直接編集。更新した行は青、ツールバーで色を付けられる）
function NoteEditor(w, d, b, it) {
  const u = b._u;
  const raw = (b.items && b.items[it.id]) || it;
  const text = raw.text || '';
  const marks = raw.marks || [];
  const at = attrsOf(text, marks);
  const lines = text.split('\n');
  const autoNew = lines.map((ln) => !!(u && u.line(it.id, ln)));
  // 提案がある文章は、消す所を取り消し線、足す所を緑の文字で出す。書いているあいだもそのまま（Googleドキュメントと同じ。suggest.js）
  const df = noteDiff(w, b, it.id);
  // 提案を重ねて表示しているあいだは、書き換えられない
  if (df && !df.plan) return h('div', { key: 'sg-' + it.id, class: 'rich note-ed sg-inline', 'data-pkey': 'note:' + it.id, style: { '--sg': df.color } }, InlineDiff(df.from, df.to));
  const own = suggesting();
  const autofocus = S.ui.focusItem === it.id;
  if (autofocus) queueMicrotask(() => { S.ui.focusItem = null; });
  return RichEdit({
    key: 'ne-' + it.id, cls: 'note-ed', autofocus, composeGreen: own, pkey: 'note:' + it.id, placeholder: '● 動き　☆ 意味　＊ ポイント　→ 補足',
    sig: text + '|' + JSON.stringify(marks) + '|' + autoNew.join('') + (df ? '|sg|' + own + JSON.stringify([df.from, own ? '' : df.to, df.color]) : ''),
    lines: () => {
      if (df) return liveLines(text, marks, df, own, (li) => (autoNew[li] ? ' auto-upd' : ''));
      let pos = 0;
      return lines.map((ln, li) => {
        const st = pos; pos += ln.length + 1;
        const runs = runsOf(st, st + ln.length, at);
        return h('div', { class: 'rl' + (autoNew[li] ? ' auto-upd' : '') },
          runs.length ? runs.map((r) => runSpan(text, r)) : h('br'));
      });
    },
    onChange: (nt, c, bg, bo) => {
      const nm = marksOf(c, bg, bo);
      rememberBase(w, b);
      if (b.items && b.items[it.id]) { b.items[it.id].text = nt; b.items[it.id].marks = nm; }
      saveLater(blockPath(w, b), { [`items.${it.id}.text`]: nt, [`items.${it.id}.marks`]: nm });
      touch(w, d);
      rerender();
    },
    onKeyDown: (e, el) => noteKeyDown(e, el, w, d, b, it),
    // 写真を貼り付けたら、カーソルの位置に差し込む
    onPasteFiles: (files, el) => {
      const sel = selectionIn(el) || [0];
      insertImages(w, d, b, { itemId: it.id, pos: sel[0] }, files);
    },
  });
}

const ITEM_NAME = { text: '文章', diagram: '図', image: '写真' };
const INSERT_KINDS = [['text', 'text', '文章'], ['diagram', 'stage', '図'], ['copy', 'copy', '直前の図を複製'], ['image', 'photo', '写真']];

// 項目と項目のあいだの「＋」。押すと、そこに足すものを選べる
function InsertSlot(w, d, b, at, rows, last) {
  const open = S.ui.insertAt && S.ui.insertAt.b === b.id && S.ui.insertAt.at === at;
  const toggle = () => { S.ui.insertAt = open ? null : { b: b.id, at }; rerender(); };
  const pick = (kind) => { S.ui.insertAt = null; rerender(); insertNew(w, d, b, kind, { at }, rows); };
  const hasPrev = !!diagramBefore(rows, b, { at });
  return h('div', { key: 'slot-' + at, class: 'ins-slot' + (open ? ' open' : '') + (last ? ' last' : '') },
    h('button', { class: 'ins-btn', type: 'button', title: 'ここに文章・図・写真を足す', 'aria-label': 'ここに文章・図・写真を足す', 'aria-expanded': open ? 'true' : 'false', onclick: toggle }, icon('plus', 14)),
    open ? h('div', { class: 'ins-menu' },
      INSERT_KINDS.filter(([k]) => k !== 'copy' || hasPrev).map(([k, ic, label]) =>
        h('button', { class: 'btn tiny', type: 'button', onclick: () => pick(k) }, icon(ic, 15), label)),
      h('button', { class: 'icon-btn', type: 'button', title: '閉じる', 'aria-label': '閉じる', onclick: toggle }, icon('close', 14))) : h('span'));
}

function ItemView(w, d, b, it, i, items, rows) {
  const name = ITEM_NAME[it.kind] || '項目';
  const grip = items.length > 1 ? h('button', {
    class: 'icon-btn item-grip', title: `ドラッグして、この${name}を動かす`, 'aria-label': `この${name}を動かす（矢印キーでも動かせます）`,
    onpointerdown: (e) => startItemDrag(e, w, b, items, i),
    onkeydown: (e) => { if (e.key === 'ArrowUp') { e.preventDefault(); moveItem(w, b, items, i, i - 1); } else if (e.key === 'ArrowDown') { e.preventDefault(); moveItem(w, b, items, i, i + 1); } },
  }, icon('grip', 18)) : null;
  const bar = (extra) => h('div', { class: 'item-tools' },
    grip,
    extra,
    h('span', { class: 'grow' }),
    h('button', { class: 'btn tiny del-btn', onclick: () => removeItem(w, d, b, it) }, icon('trash', 14), `この${name}を削除`));

  const sel = S.ui.selItem === it.id;
  // 図・写真は、選べる（フォーカスできる）まとまりにして、キーボードで消す・動かす・編集できるようにする
  const pickable = {
    key: it.id, 'data-item': it.id, tabindex: '0', 'aria-label': `${name}${it.caption ? '「' + it.caption + '」' : ''}（Delete で削除${it.kind === 'diagram' ? '、Enter で編集' : ''}）`,
    onkeydown: (e) => itemKeys(e, w, d, b, it, i, items),
    onfocus: (e) => { if (e.target === e.currentTarget && S.ui.selItem !== it.id) { S.ui.selItem = it.id; rerender(); } },
  };
  if (it.kind === 'text') {
    return h('div', { key: it.id, class: 'item text', 'data-item': it.id },
      h('div', { class: 'text-gutter' }, grip),
      NoteEditor(w, d, b, it));
  }
  if (it.kind === 'diagram') {
    const g = (S.d.diagrams || []).find((x) => x.id === it.refId);
    return h('div', { ...pickable, class: 'item diagram' + (sel ? ' selected' : '') },
      h('input', {
        class: 'caption' + (it.caption ? '' : ' is-empty'), value: it.caption || '', placeholder: '図の見出し（任意）', 'data-pkey': 'cap:' + it.id,
        oninput: (e) => { e.target.classList.toggle('is-empty', !e.target.value); saveLater(blockPath(w, b), { [`items.${it.id}.caption`]: e.target.value }); touch(w, d); },
      }),
      b._u && b._u.diagram(it.id, it.refId) ? h('div', { class: 'upd small' }, DIAGRAM_FIXED) : null,
      (() => { const ed = others().filter((p) => p.g === it.refId); return h('div', { class: 'pres-edit' + (ed.length ? '' : ' empty') }, NameTags(ed, 'on-thumb'), ed.length ? h('span', { class: 'muted small' }, 'が図を編集中') : null); })(),
      h('button', {
        class: 'thumb', tabindex: '-1', title: 'クリックで選ぶ（もう一度クリック、ダブルクリック、Enter で図を編集）',
        onclick: (e) => { if (sel || e.detail > 1) openEditor(w, it.refId); else selectItem(it, e.target); },
      },
        g ? StageSVG(g.shapes, { idx: workIndex(S.d.work), roleVis: g.roleVis || {} }) : h('div', { class: 'muted small pad' }, '読み込み中…'),
        (() => {
          const ed = g ? others().filter((p) => p.g === it.refId) : [];
          return h('svg', { class: 'pres-overlay', viewBox: `0 0 ${W} ${H}`, xmlns: 'http://www.w3.org/2000/svg', 'aria-hidden': 'true' }, ed.length ? PresenceMarks(g.shapes, ed, 0.8) : []);
        })(),
        h('span', { class: 'thumb-hint' }, '編集')),
      g ? OverCount(g.shapes) : null,
      g ? DupNote(g.shapes) : null,
      bar([
        h('button', { class: 'btn tiny', onclick: () => openEditor(w, it.refId) }, '編集'),
        h('button', { class: 'btn tiny', onclick: () => duplicateDiagram(w, d, b, it) }, '複製して下に追加'),
      ]));
  }
  if (it.kind === 'image') {
    const im = (S.d.images || []).find((x) => x.id === it.refId);
    const pw = photoWidth(it);
    const items0 = items;
    const prevImg = i > 0 && items0[i - 1].kind === 'image';
    const inRow = (it.beside && prevImg) || (items0[i + 1] && items0[i + 1].kind === 'image' && items0[i + 1].beside);
    // 写真の操作（Googleドキュメントの画像と同じく、選んだときだけ写真のすぐ下に小さなツールバー。削除などは ⋮ と右クリックのメニュー、Delete キー）
    const menuItems = () => [
      im && diagramLike[im.id] === true ? { label: '図解にする', onclick: () => photoToDiagram(w, d, b, it, im) } : null,
      inRow ? null : { label: 'ページの幅に', onclick: () => setPhotoWidth(w, d, b, it, 100) },
      prevImg ? { label: '前の写真の横に並べる', checked: !!it.beside, onclick: () => setBeside(w, d, b, it, items0[i - 1], !it.beside) } : null,
      im ? { label: '右に90°回転', onclick: () => rotatePhoto(w, d, im, 1) } : null,
      im ? { label: '左に90°回転', onclick: () => rotatePhoto(w, d, im, -1) } : null,
      '-',
      { label: '写真を削除', kbd: 'Delete', onclick: () => removeItem(w, d, b, it) },
    ];
    const tb = (ic, label, onclick, pressed) => h('button', {
      class: 'icon-btn tb-btn' + (pressed ? ' on' : ''), type: 'button', title: label, 'aria-label': label, 'aria-pressed': pressed == null ? null : String(pressed),
      onmousedown: (e) => e.preventDefault(), onclick,
    }, icon(ic, 18));
    if (sel) checkDiagramLike(im);
    const canDiagram = !!(im && diagramLike[im.id] === true);
    const toolbar = sel ? h('div', { class: 'img-toolbar', role: 'toolbar', 'aria-label': '写真の操作' },
      prevImg ? [
        tb('inline', '1枚で置く', () => { if (it.beside) setBeside(w, d, b, it, items0[i - 1], false); }, !it.beside),
        tb('beside', '前の写真の横に並べる', () => { if (!it.beside) setBeside(w, d, b, it, items0[i - 1], true); }, !!it.beside),
        h('span', { class: 'tb-sep' }),
      ] : null,
      im ? tb('rotate', '右に90°回転', () => rotatePhoto(w, d, im, 1)) : null,
      inRow ? null : tb('fitwidth', 'ページの幅に', () => setPhotoWidth(w, d, b, it, 100)),
      tb('more', '写真のオプション', (e) => { const r = e.currentTarget.getBoundingClientRect(); openContextMenu(r.left, r.bottom + 4, menuItems(), rerender); })) : null;
    return h('div', { ...pickable, oncontextmenu: (e) => { if (e.target.closest('input')) return; selectItem(it, e.target); e.itemMenu = menuItems(); }, class: 'item image' + (sel ? ' selected' : '') + (inRow ? ' in-row' : ''), style: inRow ? { width: pw + '%' } : null },
      h('input', {
        class: 'caption' + (it.caption ? '' : ' is-empty'), value: it.caption || '', placeholder: '写真の見出し（任意）例：＜木のイメージ＞', 'data-pkey': 'cap:' + it.id,
        oninput: (e) => { e.target.classList.toggle('is-empty', !e.target.value); saveLater(blockPath(w, b), { [`items.${it.id}.caption`]: e.target.value }); touch(w, d); },
      }),
      h('div', { class: 'photo-box' + (sel && canDiagram ? ' has-conv' : ''), style: { width: inRow ? '100%' : pw + '%' } },
        // 並べ替えのつまみは、場所を取らないよう写真の左上に重ねる
        grip ? h('span', { class: 'photo-grip' }, grip) : null,
        // 図解っぽい写真は、写真の右上に「図解にする」
        sel && canDiagram ? h('button', { class: 'photo-conv', type: 'button', title: 'この写真を下絵にした図解を作り、写真は消します', onmousedown: (e) => e.preventDefault(), onclick: () => photoToDiagram(w, d, b, it, im) }, icon('stage', 16), '図解にする') : null,
        im ? h('img', { class: 'photo', src: im.data, alt: it.caption || '参考写真', onpointerdown: (e) => selectItem(it, e.target), draggable: 'false' }) : h('div', { class: 'muted small pad' }, '読み込み中…'),
        h('span', {
          class: 'photo-resize', title: 'ドラッグして大きさを変える', 'aria-label': '写真の大きさを変える（左右の矢印キーでも変えられます）', tabindex: '0', role: 'slider',
          'aria-valuemin': '10', 'aria-valuemax': '100', 'aria-valuenow': String(pw),
          onpointerdown: (e) => startPhotoResize(e, w, d, b, it),
          onkeydown: (e) => { const k = { ArrowLeft: -5, ArrowRight: 5, ArrowDown: -5, ArrowUp: 5 }[e.key]; if (k) { e.preventDefault(); setPhotoWidth(w, d, b, it, pw + k); } },
        }),
        h('span', { class: 'photo-pct' }, pw + '%')),
      toolbar ? h('div', { class: 'item-tools' }, toolbar) : null);
  }
  return null;
}

// 図解っぽい写真（舞台の枠が写っている）か。写真を選んだときに一度だけ調べる（image id → true / false / 'wait'）
const diagramLike = {};
function checkDiagramLike(im) {
  if (!im || !im.data || diagramLike[im.id] != null) return;
  diagramLike[im.id] = 'wait';
  loadPhotoSrc(im.data).then((p) => { diagramLike[im.id] = !!detectCorners(p); if (diagramLike[im.id]) rerender(); }).catch(() => { diagramLike[im.id] = false; });
}
// 写真を下絵にした図解を作り、写真の項目をその図解に置き換える（元の写真は消す。下絵の四隅はあとで合わせ直せる）
async function photoToDiagram(w, d, b, it, im) {
  toast('図解にしています…');
  try {
    const photo = await loadPhotoSrc(im.data);
    const pts = detectCorners(photo);
    if (!pts) throw new Error('舞台の枠が見つかりませんでした');
    const sv = photoForSave(photo);
    const iid = await createImage(w, d, warpToStage(photo, pts));
    const oid = await createImage(w, d, { data: sv.data, w: sv.w, h: sv.h });
    const gid = newId();
    await db.batch([
      { op: 'set', path: P.doc(w, 'diagrams', gid), data: { draftId: d, shapes: {}, trace: { img: iid, orig: oid, pts: pts.map(([x, y]) => [x * sv.k, y * sv.k]), op: 0.5 }, createdAt: Date.now() } },
      { op: 'update', path: blockPath(w, b), data: { [`items.${it.id}`]: { kind: 'diagram', refId: gid, caption: it.caption || '', order: it.order || 0 } } },
      { op: 'remove', path: P.doc(w, 'images', it.refId) },
    ]);
    touch(w, d);
    S.ui.selItem = null;
    openEditor(w, gid);
  } catch (e) { toast('図解にできませんでした: ' + (e.message || e), 'error', 6000); }
}

// 写真を90°回す（dir 1：右回り、-1：左回り）。写真そのものを回して保存し直す（元に戻すで戻せる）
const rotating = new Set();
async function rotatePhoto(w, d, im, dir) {
  if (rotating.has(im.id)) return;
  rotating.add(im.id);
  try {
    const img = await new Promise((res, rej) => { const x = new Image(); x.onload = () => res(x); x.onerror = () => rej(new Error('写真を読み込めませんでした')); x.src = im.data; });
    const sw = img.naturalWidth, sh = img.naturalHeight;
    const c = document.createElement('canvas');
    c.width = sh; c.height = sw;
    const ctx = c.getContext('2d');
    ctx.translate(sh / 2, sw / 2);
    ctx.rotate(dir * Math.PI / 2);
    ctx.drawImage(img, -sw / 2, -sh / 2);
    let q = 0.85, data = c.toDataURL('image/jpeg', q);
    while (data.length > 450000 && q > 0.4) { q -= 0.1; data = c.toDataURL('image/jpeg', q); }
    await db.update(P.doc(w, 'images', im.id), { data, w: c.width, h: c.height });
    touch(w, d);
  } catch (e) { toast('回転できませんでした: ' + (e.message || e), 'error'); }
  rotating.delete(im.id);
}

// 写真を前の写真の横に並べる（並べるときは、2枚が1行に入る幅にする）
function setBeside(w, d, b, it, prev, on) {
  const patch = { [`items.${it.id}.beside`]: on ? true : DEL };
  if (on && photoWidth(prev) + photoWidth(it) > 98) { patch[`items.${prev.id}.w`] = 48; patch[`items.${it.id}.w`] = 48; }
  db.update(blockPath(w, b), patch);
  touch(w, d);
}
// 写真の大きさ（ページの幅に対する %）。角のつまみをドラッグして、自由に変える
function setPhotoWidth(w, d, b, it, v) {
  v = Math.round(Math.max(10, Math.min(100, v)));
  db.update(blockPath(w, b), { [`items.${it.id}.w`]: v });
  touch(w, d);
}
function startPhotoResize(e, w, d, b, it) {
  e.preventDefault();
  e.stopPropagation();
  const box = e.target.closest('.photo-box');
  // 横に並べた写真は、行（ページの幅）に対する割合。大きさを変えるのは写真のまとまり（項目）ごと
  const rowEl = box && box.closest('.item-row');
  const page = rowEl || (box && box.parentElement);
  if (!page) return;
  const full = page.getBoundingClientRect().width;
  const target = rowEl ? box.closest('.item') : box;
  const left = target.getBoundingClientRect().left;
  const pct = box.querySelector('.photo-pct');
  let v = photoWidth(it);
  box.classList.add('resizing');
  try { e.target.setPointerCapture(e.pointerId); } catch (er) { /* noop */ }
  const move = (ev) => {
    v = Math.round(Math.max(10, Math.min(100, ((ev.clientX - left) / full) * 100)));
    target.style.width = v + '%';
    if (pct) pct.textContent = v + '%';
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    box.classList.remove('resizing');
    if (v !== photoWidth(it)) setPhotoWidth(w, d, b, it, v);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
}

async function duplicateDiagram(w, d, b, it) {
  const src = (S.d.diagrams || []).find((g) => g.id === it.refId);
  const gid = await createDiagram(w, d, (src && src.shapes) || {});
  const items = itemsOf(b);
  await insertItems(w, d, b, { at: items.findIndex((x) => x.id === it.id) + 1 }, [{ kind: 'diagram', refId: gid, caption: '' }]);
  openEditor(w, gid);
}

// 練習で送られてきた動きの変更（図のないタイミング）：前の図を写し、動いた人を新しい位置にした図を、そのタイミングのいちばん下に足す
async function figFromMove(w, d, m, base) {
  const b = (S.d.blocks || []).find((x) => x.id === m.blockId);
  if (!b) { toast('そのタイミングが見つかりません（消された可能性があります）', 'error'); return false; }
  const shapes = JSON.parse(JSON.stringify(base.shapes || {}));
  for (const [id, p] of Object.entries(m.moves || {})) if (shapes[id] && shapes[id].t === 'person') shapes[id] = { ...shapes[id], x: p.x, y: p.y };
  const gid = await createDiagram(w, d, shapes);
  await insertItems(w, d, b, { at: Infinity }, [{ kind: 'diagram', refId: gid, caption: '' }]);
  openEditor(w, gid);
  return true;
}

// ページに写真のファイルを落としたら、落とした項目の下（項目の外ならいちばん下）に差し込む
function onDocDrop(e, w, d, b) {
  const files = [...((e.dataTransfer && e.dataTransfer.files) || [])].filter((f) => /^image\//.test(f.type));
  if (!files.length) return;
  e.preventDefault();
  const itemEl = e.target.closest && e.target.closest('.item');
  const els = [...e.currentTarget.querySelectorAll(':scope > .item')];
  const k = itemEl ? els.indexOf(itemEl) : -1;
  insertImages(w, d, b, { at: k >= 0 ? k + 1 : Infinity }, files);
}

function BlockCard(w, d, b, r, rowIndex, indexInRow, rows) {
  const items = itemsOf(b);
  const canMerge = rowIndex > 0 && indexInRow === 0;
  const { draft } = ctx();
  const hasScript = !!scriptOf(draft).text;
  b._u = blockUpdates(draft, b, Object.fromEntries((S.d.diagrams || []).map((g) => [g.id, g])));
  const here = others().filter((p) => p.d === d && p.block === b.id && !p.g && !p.caret);
  // ボタンは、選んでいる（押した）図解にだけ出す（CSS で隠す。作り直すと入力中の欄が外れるため）
  const active = S.ui.activeBlock === b.id;
  // 指で押したときは、選ばれていない段のタイミングを1回目に押しても、付け替えにはせず選ぶだけにする
  const pick = (e) => { if (S.ui.activeBlock !== b.id) { S.ui.activeBlock = b.id; S.ui.justPicked = e && e.pointerType === 'touch' ? b.id : null; rerender(); } };
  const doc = [];
  // 「前の写真の横に並べる」写真は、前の写真と同じ行にまとめる
  let row = null;
  items.forEach((it, i) => {
    const v = ItemView(w, d, b, it, i, items, rows);
    if (it.kind === 'image' && it.beside && row && items[i - 1] && items[i - 1].kind === 'image') { row.children.push(v); return; }
    doc.push(InsertSlot(w, d, b, i, rows, false));
    if (it.kind === 'image' && items[i + 1] && items[i + 1].kind === 'image' && items[i + 1].beside) { row = h('div', { key: 'row-' + it.id, class: 'item-row' }, v); doc.push(row); }
    else { row = null; doc.push(v); }
  });
  doc.push(InsertSlot(w, d, b, items.length, rows, true));
  const sgColor = markedBlock(w, b);
  return h('div', {
    key: b.id, class: 'block' + (sgColor ? ' sg-mark' : '') + (b.cue ? '' : ' nocue') + (here.length ? ' has-pres' : '') + (active ? ' active' : ''), 'data-pblock': b.id, style: sgColor ? { ...ringStyle(here), '--sg': sgColor } : ringStyle(here),
    onpointerdown: pick, onfocusin: pick,
  },
    NameTags(here, 'on-block'),
    h('div', { class: 'block-head' },
      // タイミングはテマ友の文章そのもの。押すと、テマ友での位置を選び直せる
      h('div', { class: 'cue-field' },
        h('span', { class: 'cue-br' }, '《'),
        h('button', {
          type: 'button', 'aria-label': 'タイミング（押すとテマ友での位置を付け替えます）', title: '押すと、テマ友での位置を付け替えます',
          class: 'cue-btn' + (b._u && b._u.cue && b.cue ? ' upd' : '') + (S.ui.reanchor === b.id && !S.ui.reanchorEnd ? ' picking' : '') + (b.cue ? '' : ' empty'),
          onclick: () => { if (S.ui.justPicked === b.id) { S.ui.justPicked = null; return; } if (!hasScript) { toast('テマ友を貼り付けると、タイミングを付けられます'); return; } startReanchor(S.ui.reanchor === b.id && !S.ui.reanchorEnd ? null : b.id); },
        }, cueText(b, r) || (hasScript ? 'タイミングなし（押して付ける）' : 'タイミングなし')),
        h('span', { class: 'cue-br' }, '》'),
        // 《A》～《B》の範囲で書いた図解：終わりのタイミング
        // 押すと、終わりのタイミングを付け替えられる
        b.cue && b.cueEnd ? [h('span', { class: 'cue-br' }, '～《'), h('button', {
          type: 'button', title: '押すと、終わりのタイミングを付け替えます',
          class: 'cue-end' + (S.ui.reanchor === b.id && S.ui.reanchorEnd ? ' picking' : ''),
          onclick: () => { if (S.ui.justPicked === b.id) { S.ui.justPicked = null; return; } startReanchor(S.ui.reanchor === b.id && S.ui.reanchorEnd ? null : b.id, true); },
        }, b.cueEnd), h('span', { class: 'cue-br' }, '》')] : null),
      BlockCommentChip(b.id),
      h('details', { class: 'kebab' },
        h('summary', { title: 'その他の操作' }, icon('more')),
        h('div', { class: 'menu' },
          h('button', { class: 'linklike', onclick: (e) => { e.target.closest('details').open = false; commentOnBlock(b.id); } }, 'この図解にコメント'),
          canMerge ? h('button', { class: 'linklike', onclick: (e) => { e.target.closest('details').open = false; db.update(blockPath(w, b), { newRow: false }); } }, '上の段とまとめる') : null,
          b.newRow === false ? h('button', { class: 'linklike', onclick: (e) => { e.target.closest('details').open = false; db.update(blockPath(w, b), { newRow: true }); } }, 'この位置で段を分ける') : null,
          h('button', { class: 'linklike', onclick: (e) => { e.target.closest('details').open = false; startReanchor(b.id); } }, 'タイミング（テマ友での位置）を付け替える'),
          b.cue && hasScript ? h('button', { class: 'linklike', onclick: (e) => { e.target.closest('details').open = false; startReanchor(b.id, true); } }, b.cueEnd ? '終わりのタイミング（～《》）を付け替える' : '終わりのタイミング（～《》）を付ける') : null,
          b.cueEnd ? h('button', { class: 'linklike', onclick: (e) => { e.target.closest('details').open = false; db.update(blockPath(w, b), { cueEnd: DEL, anchorEnd: DEL }); } }, '終わりのタイミング（～《》）を外す') : null,
          h('button', { class: 'linklike danger', onclick: (e) => { e.target.closest('details').open = false; removeBlock(w, d, b); } }, 'この図解を削除')))),
    !r.ok ? h('div', { class: 'warn small' }, 'テーマ活動の友の中にこの語句が見つかりません。「⋯」→「位置を付け替える」で直してください。') : null,
    h('div', {
      class: 'doc' + (items.length ? '' : ' is-empty'),
      ondragover: (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); },
      ondrop: (e) => onDocDrop(e, w, d, b),
    }, doc));
}

// ---------- テーマ活動の友の貼り付け ----------
function ScriptModal(w, d, draft, blocks) {
  const m = S.ui.scriptEdit;
  const changed = draft.script !== m.base;
  const close = () => { S.ui.scriptEdit = null; rerender(); };
  return h('div', { class: 'overlay', onclick: (e) => { if (e.target.classList.contains('overlay')) close(); } },
    h('div', { class: 'dialog wide' },
      h('h2', null, 'テマ友を貼り付け・編集'),
      h('p', { class: 'muted small' }, 'このトラックのテーマ活動の友をそのまま貼り付けてください。「PETER:」「ピーター:」のような行頭のキャラクター名は自動で薄い文字になります。キャラクター名で始まる行から次の空行まではセリフとして字下げし、空行のあとでキャラクター名のない行はナレーションとして字下げしません（NARRATOR・ナレーションの行も字下げしません）。うまく判定されない行は、保存したあとに行をタップすると直せます。'),
      h('details', { class: 'mark-help small' },
        h('summary', null, '字下げやキャラ名を、文章に印を書いて直す'),
        h('p', { class: 'muted' }, '印は画面・PDF・Wordには表示されません。'),
        h('table', { class: 'mark-table' },
          h('tr', null, h('td', null, h('code', null, '[字下げ]')), h('td', null, '行頭に書くと、その行から次の空行まで字下げします')),
          h('tr', null, h('td', null, h('code', null, '[字下げなし]')), h('td', null, '行頭に書くと、その行から次の空行まで字下げしません')),
          h('tr', null, h('td', null, h('code', null, '{ピーター:}')), h('td', null, '{ } で囲んだ部分を薄い文字（キャラ名）にします。行頭に書くと、その行のキャラ名になります')),
          h('tr', null, h('td', null, h('code', null, '{}')), h('td', null, '行頭に書くと、その行はキャラ名なしになります'))),
        h('p', { class: 'muted' }, '例：', h('code', null, '{Dursoi A:}The clouds open their portals.'), '　／　', h('code', null, '[字下げなし]He pretends to be a full-fledged warrior,'), '　［ ］｛ ｝は全角でもかまいません。')),
      changed ? h('div', { class: 'warn' }, '開いている間に、ほかの人がテーマ活動の友を更新しました。',
        h('button', { class: 'btn tiny', onclick: () => { S.ui.scriptEdit = { value: draft.script || '', base: draft.script || '' }; rerender(); } }, '最新のテマ友を読み込む')) : null,
      h('textarea', { class: 'script-ta', value: m.value, oninput: (e) => { m.value = e.target.value; }, spellcheck: false, ref: (el) => el.focus() }),
      h('div', { class: 'actions end' },
        h('button', { class: 'btn ghost', onclick: close }, 'キャンセル'),
        h('button', {
          class: 'btn primary', onclick: async () => {
            const cur = scriptOf(draft);
            const marks = shiftMarks(cur.text, m.value, cur.marks);
            S.ui.scriptLocal = null;
            await saveScript(w, d, m.value, blocks, S.user);
            await db.update(P.doc(w, 'drafts', d), { scriptMarks: marks });
            S.ui.scriptEdit = null;
            toast('テマ友を保存しました');
            rerender();
          },
        }, '保存'))));
}

// ---------- 画面 ----------
// 舞台の人がメンバーより多いときの、控えめなお知らせ
function OverCount(shapes) {
  const ix = workIndex(S.d.work);
  const members = ix.list.filter((c) => c.id && !c.tag).length;
  const n = Object.values(shapes || {}).filter((s) => s && s.t === 'person').length;
  if (!members || n <= members) return null;
  return h('div', { class: 'over-note' }, `舞台の人がメンバーより${n - members}人多くなっています（${n}／${members}）`);
}

// 同じ人が図に2人以上いるときの警告（赤字）
function DupNote(shapes) {
  const d = duplicatePersons(shapes, workIndex(S.d.work));
  if (!d.length) return null;
  return h('div', { class: 'over-note dup-note' }, `同じ人が図に2人以上います：${d.map((x) => `${x.text}（${x.n}人）`).join('、')}`);
}

// 稿を削除する（その稿しかないときは、トラックごと削除）
async function removeDraft(w, draft, track, siblings) {
  const only = siblings.length <= 1;
  const ok = await confirmBox(only
    ? `「${track ? track.title : 'このトラック'}」の稿はこの${draftName(draft)}だけです。削除すると、トラックごと削除されます。`
    : `${draftName(draft)}を削除しますか？`, {
    title: only ? 'トラックを削除' : '稿を削除', ok: '削除', danger: true,
    detail: 'この稿のテーマ活動の友・タイミング・図・写真もすべて削除されます（削除したあと、このライブラリーの中にいるあいだは、右上の「↶」で元に戻せます）。ほかの稿はそのまま残ります。',
  });
  if (!ok) return;
  if (only) {
    await deleteTrack(w, draft.trackId);
    toast('トラックを削除しました');
    go(`#/w/${w}`);
  } else {
    const next = siblings.find((x) => x.id !== draft.id);
    await deleteDraft(w, draft.id);
    toast(`${draftName(draft)}を削除しました`);
    go(`#/w/${w}/d/${next.id}`);
  }
}

// 中身（テマ友・図解）がまだない稿
export const isEmptyDraft = (d) => !d.script && !d.figs;

// 稿を選ぶプルダウン。いちばん下の「＋ 新しい稿を作る」で稿を増やす（ライブラリーのページとトラックのページで共通）
export function DraftPicker({ drafts, cur, edit, onPick, onNew, canNew = true }) {
  const value = cur || (drafts[0] && drafts[0].id);
  return Select({
    class: 'draft-picker', value, 'aria-label': '稿を選ぶ・新しい稿を作る', title: '稿を選ぶ・新しい稿を作る',
    onchange: (e) => {
      const v = e.target.value;
      e.target.value = value;
      if (v === '__new') onNew(); else if (v && v !== value) onPick(v);
    },
  },
  drafts.map((x, i) => h('option', { value: x.id }, `${draftName(x)}${i === 0 ? '（最新）' : ''}`)),
  edit ? h('option', { value: '__new', disabled: !canNew }, '＋ 新しい稿を作る') : null);
}

// 「使い方」：最初の数回だけ開いておき、あとはたたんでおく
const HOWTO_KEY = 'zukai.howtoViews';
let howtoCountedFor = null;
function howtoViews() { try { return +(localStorage.getItem(HOWTO_KEY) || 0); } catch (e) { return 99; } }
function HowTo(d) {
  if (howtoCountedFor !== d) {
    howtoCountedFor = d;
    try { localStorage.setItem(HOWTO_KEY, String(howtoViews() + 1)); } catch (e) { /* 使えない環境 */ }
  }
  return h('details', {
    class: 'howto-box', open: howtoViews() <= 3,
    ontoggle: (e) => { if (!e.target.open) { try { localStorage.setItem(HOWTO_KEY, '99'); } catch (er) { /* 使えない環境 */ } } },
  },
  h('summary', null, icon('help', 16), '使い方'),
  h('ul', null,
    h('li', null, 'テマ友の行をタップすると、その行の最初の数語をタイミングにして図解を追加できます。語句をなぞって選ぶと、選んだ語句をタイミングにできます。'),
    h('li', null, '行をタップすると、キャラ名（薄い文字）や字下げも直せます。'),
    touchOnly()
      ? h('li', null, 'テマ友の文字を直すときは、行を押して出る「文字を直す」を押してください。説明はそのまま書き換えられます。')
      : h('li', null, 'テマ友と説明は、その場で書き換えられます。文字をなぞって選んでから、上の色のボタンを押してください。'),
    h('li', null, '図解はタイミングごとの1枚のページです。押して選ぶと、文章・図・写真を好きな位置に足せます（上のツールバーの「足す」でカーソルの位置に入ります。項目のあいだの「＋」からも足せます）。'),
    touchOnly() ? null : h('li', null, 'Googleドキュメントの図解をコピーして、このページで Ctrl+V を押すと、このトラックに取り込めます。')));
}

// テマ友なしで図解を足す（図だけ先に描きたいとき）
async function addBlockNoScript(w, d, rows) {
  const { id, itemId } = await createBlock(w, d, { cue: '', offset: 0, anchorText: '' });
  S.ui.focusItem = itemId;
  S.ui.activeBlock = id;
  touch(w, d);
}

// 新しい稿を作る（稿の名前と「すべて黒字にする」を確かめてから）
export async function newDraftFlow(w, draft, siblings) {
  const nextNo = Math.max(0, ...siblings.map((x) => x.no || 0)) + 1;
  const r = await ask({
    title: '新しい稿を作る', message: `${draftName(draft)}を複製して、新しい稿を作ります。`, ok: '作る',
    fields: [
      { key: 'name', label: '新しい稿の名前', value: `第${nextNo}稿`, required: true, hint: '「最終稿」「2.5稿」などに書き換えられます。数字だけなら「第〇稿」になります。' },
      { key: 'keepBlue', type: 'checkbox', label: '青字をそのままにする', value: false, hint: 'チェックしないと、前の稿で青字だったところは黒になり、新しい稿で変えたところだけが青になります。ピンク・赤・灰色の文字はそのまま残ります。' },
    ],
  });
  if (!r) return;
  const nd = await copyDraft(w, draft.id, S.user, { label: normalizeDraftName(r.name), keepBlue: !!r.keepBlue });
  toast('新しい稿を作りました');
  go(`#/w/${w}/d/${nd}`);
}

// Googleドキュメントのようなメニューバー（ファイル・編集・表示・挿入・表示形式・ヘルプ）。中身はこのページのボタンと同じ操作
// Googleドキュメントについたコメントを、この稿に写す（取り込んだときのドキュメントを覚えていればそれ、なければ URL を聞く）
async function importCommentsFlow(w, draft) {
  let docId = draft.srcDoc || '';
  const r = await ask({
    title: 'Googleドキュメントのコメントを取り込む', ok: '取り込む',
    message: '解決していないコメントを、付けた文字の場所に写します。写し済みのコメントは2回は写しません。',
    detail: '付けた文字がこの稿に見つからないコメントは、最初の図解に付けます。解決済みのコメントは写しません。',
    fields: [{ key: 'url', label: 'GoogleドキュメントのURL', value: docId ? `https://docs.google.com/document/d/${docId}/edit` : '', required: true, placeholder: 'https://docs.google.com/document/d/…', hint: docId ? 'この稿を取り込んだときのドキュメントです。別のドキュメントから写すときは書き換えてください。' : '' }],
    validate: (v) => (docIdOf(v.url) ? '' : 'GoogleドキュメントのURLを貼ってください'),
  });
  if (!r) return;
  docId = docIdOf(r.url);
  try {
    const token = await auth.driveToken(true);
    toast('コメントを写しています…', 'info', 4000);
    const res = await importDocComments(w, docId, token, [draft.id], { name: (S.user && S.user.name) || '', email: (S.user && S.user.email) || '' });
    if (docId !== draft.srcDoc) db.update(P.doc(w, 'drafts', draft.id), { srcDoc: docId }).catch(() => {});
    toast(commentReport(res), 'info', 10000);
  } catch (e) {
    toast('コメントを写せませんでした：' + (e.message || e), 'error', 12000);
  }
}
// 前の稿の未解決のコメントを、この稿に写す（2.69.0 より前に作った稿のため。写し済みのものは2回は写さない）
const prevDraftOf = (draft, siblings) => (siblings || []).filter((x) => x.id !== draft.id && (x.no || 0) < (draft.no || 0)).sort((a, b) => (b.no || 0) - (a.no || 0))[0] || null;
async function carryCommentsFlow(w, draft, siblings) {
  const prev = prevDraftOf(draft, siblings);
  if (!prev) return;
  const [pb, pc, mine] = await Promise.all([
    db.list(P.col(w, 'blocks'), ['draftId', prev.id]).catch(() => []),
    db.list(P.col(w, 'comments'), ['draftId', prev.id]).catch(() => []),
    db.list(P.col(w, 'comments'), ['draftId', draft.id]).catch(() => []),
  ]);
  const have = new Set(mine.map((c) => c.carriedFrom).filter(Boolean));
  const list = carryComments(pc).filter((c) => !have.has(c.id));
  if (!list.length) { toast(`${draftName(prev)}に、写していない未解決のコメントはありません`, 'info', 6000); return; }
  const ok = await confirmBox(`${draftName(prev)}の未解決のコメント ${list.length}件を、返信ごとこの稿に写します。`, {
    title: '前の稿のコメントを写す', ok: '写す',
    detail: '同じタイミングの図解・同じ文字の所に付けます。見つからないものは図解全体に付けます。解決済みのコメントと、写し済みのコメントは写しません。',
  });
  if (!ok) return;
  const { relinkComments } = await import('./pdfimport.js');
  const nb = await db.list(P.col(w, 'blocks'), ['draftId', draft.id]).catch(() => []);
  const ops = relinkComments(w, pb, nb, list, draft.id);
  await db.batch(ops);
  toast(`コメントを${ops.length}件写しました`);
}
const NOEV = { preventDefault() {} };
function docMenus({ w, d, draft, track, siblings, text, rows, empty, draftPath }) {
  const act = docActions(w, d, rows);
  const has = text || (S.d.blocks || []).length;
  const color = (v, label) => ({ label: `文字の色：${label}`, onclick: () => act.apply('c', v) });
  return [
    { label: 'ファイル', items: [
      { label: '新しい稿を作る', disabled: empty, onclick: () => newDraftFlow(w, draft, siblings) },
      ...siblings.map((x, i) => ({ label: `${draftName(x)}${i === 0 ? '（最新）' : ''}を開く`, checked: x.id === d, onclick: () => go(`#/w/${w}/d/${x.id}`) })),
      '-',
      { label: '閲覧モード', disabled: empty, onclick: () => go(`#/w/${w}/show/d/${d}`) },
      { label: 'PDFで見る・書き出す（PDF・Googleドキュメント・Word）', disabled: empty, onclick: () => go(`#/w/${w}/print/d/${d}`) },
      { label: '前の稿のコメントを写す', disabled: !prevDraftOf(draft, siblings) || onlySuggest(S.d.work), onclick: () => carryCommentsFlow(w, draft, siblings) },
      { label: 'Googleドキュメントのコメントを取り込む', disabled: empty || mode === 'local' || onlySuggest(S.d.work), onclick: () => importCommentsFlow(w, draft) },
      '-',
      ...(() => { const nb = neighborDrafts(d); return [
        { label: nb.prev ? `前のトラック（${nb.prev.track.title || ''}）を開く` : '前のトラックを開く', disabled: !nb.prev, onclick: () => go(`#/w/${w}/d/${nb.prev.draft.id}`) },
        { label: nb.next ? `次のトラック（${nb.next.track.title || ''}）を開く` : '次のトラックを開く', disabled: !nb.next, onclick: () => go(`#/w/${w}/d/${nb.next.draft.id}`) },
      ]; })(),
      { label: 'ライブラリーに戻る', onclick: () => go(`#/w/${w}`) },
      { label: 'この稿を削除', onclick: () => removeDraft(w, draft, track, siblings) },
    ] },
    { label: '編集', items: [
      { label: '元に戻す', kbd: MOD + 'Z', disabled: !history.canUndo(), onclick: undoAll },
      { label: 'やり直す', kbd: MOD + 'Y', disabled: !history.canRedo(), onclick: redoAll },
      '-',
      { label: text ? 'テマ友を編集' : 'テマ友を貼り付け', onclick: () => { S.ui.scriptEdit = { value: text, base: text }; rerender(); } },
      { label: 'メンバー一覧を編集', onclick: () => go(`#/w/${w}/cast`) },
    ] },
    { label: '表示', items: [
      draft.updMark ? { label: '更新箇所を青字にする', checked: draft.updShow !== false, onclick: () => db.update(draftPath, { updShow: draft.updShow === false }) } : null,
      { label: '使い方を表示', checked: !!document.querySelector('.howto-box[open]'), disabled: empty, onclick: () => { const el = document.querySelector('.howto-box'); if (el) { el.open = !el.open; el.scrollIntoView({ block: 'nearest' }); } } },
      { label: '閲覧モード', disabled: empty, onclick: () => go(`#/w/${w}/show/d/${d}`) },
      { label: 'コメントの一覧', checked: commentsOpen(), onclick: () => toggleComments() },
      { label: 'コメントを小さく表示', checked: commentsMini(), onclick: () => toggleCommentsMini() },
    ] },
    { label: '挿入', items: [
      ...INSERT_KINDS.map(([k, , label]) => ({ label, disabled: !has, onclick: () => act.add(k, NOEV) })),
      '-',
      ...['●', '☆', '＊', '→'].map((m) => ({ label: `行頭に「${m}」`, disabled: !has, onclick: () => act.mark(m, NOEV) })),
      '-',
      { label: 'コメント', kbd: MOD + 'Alt+M', disabled: !has, onclick: startComment },
    ] },
    { label: '表示形式', items: [
      { label: '太字', kbd: MOD + 'B', onclick: () => act.apply('b', 1) },
      '-',
      color('black', '黒'), color('blue', '青（更新）'), color('pink', 'ピンク（再更新）'), color('red', '赤（重要）'), color('gray', '灰色'),
      { label: '文字の色を消す', onclick: () => act.apply('c', null) },
      '-',
      { label: '灰色で塗る', onclick: () => act.apply('bg', 'gray') },
      { label: '塗りを消す', onclick: () => act.apply('bg', null) },
    ] },
    { label: 'ヘルプ', items: [
      { label: 'キーボード ショートカット', kbd: MOD + '/', onclick: showDocShortcuts },
      { label: '更新履歴', onclick: () => window.open(CHANGELOG_URL, '_blank', 'noopener') },
    ] },
  ];
}
function showDocShortcuts() {
  ask({
    title: 'キーボード ショートカット', ok: '閉じる', cancel: false, fields: [],
    message: [
      ['元に戻す', MOD + 'Z'], ['やり直す', MOD + 'Y'], ['太字', MOD + 'B'], ['貼り付け・取り込み', MOD + 'V'],
      ['保存（自動で保存されます）', MOD + 'S'], ['書き出し（印刷）', MOD + 'P'], ['ショートカットの一覧', MOD + '/'],
      ['メニューを開く', 'Alt+F（ファイル）・E（編集）・V（表示）・I（挿入）・O（表示形式）・H（ヘルプ）'],
      ['図・写真を選ぶ', 'クリック（Tab でも移れます）'], ['選んだ図・写真を削除', 'Delete / Backspace'], ['選んだ図を編集', 'Enter / ダブルクリック'],
      ['選んだ図を複製', MOD + 'D'], ['選んだ語句・図解にコメント', MOD + 'Alt+M'], ['前・次の項目へ', '↑ / ↓'], ['選んだ項目を上下に動かす', MOD + 'Shift+↑ / ↓'], ['選ぶのをやめる', 'Esc'],
    ].map(([a, k]) => `${a}　${k}`).join('\n'),
  });
}
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || !S.route || S.route.name !== 'draft' || S.ui.editDiagram) return;
  if (e.key === '/') { e.preventDefault(); showDocShortcuts(); return; }
  const k = e.key.toLowerCase();
  if (k === 's' && !e.shiftKey) { e.preventDefault(); flushAll(); toast('変更はすべて自動で保存されています'); return; }
  if (k === 'p' && !e.shiftKey) { e.preventDefault(); flushAll(); go(`#/w/${S.route.params.w}/print/d/${S.route.params.d}`); return; }
  // 太字（Googleドキュメントと同じ Ctrl+B）
  const el = document.activeElement;
  if (e.key.toLowerCase() === 'b' && !e.shiftKey && el && el.classList && el.classList.contains('rich')) { e.preventDefault(); applyToSelection(el, 'b', 1); }
});

// 話・トラックの名前と、前後のトラックへのボタン（それぞれ最新の稿を開く）
// 固定した上の部分の高さを測り、書式のバーをそのすぐ下に止める（--head-bottom）
let headObs = null, headEl = null;
function watchHead() {
  const el = document.querySelector('.draft-head');
  if (!el || el === headEl) return;
  headEl = el;
  if (headObs) headObs.disconnect();
  const set = () => {
    const tb = document.querySelector('.topbar');
    const t = tb ? tb.offsetHeight : 48;
    document.documentElement.style.setProperty('--topbar-h', t + 'px');
    document.documentElement.style.setProperty('--head-bottom', (t + (el.isConnected ? el.offsetHeight : 0)) + 'px');
  };
  headObs = new ResizeObserver(set);
  headObs.observe(el);
  set();
}

function TrackNav(w, d, ep, track) {
  const nb = neighborDrafts(d);
  const btn = (n, side) => n ? h('a', {
    class: 'track-nav ' + side, href: `#/w/${w}/d/${n.draft.id}`, title: `${side === 'prev' ? '前' : '次'}のトラック（${n.track.title || ''}）を開く`,
  }, side === 'prev' ? '‹ ' : '', n.track.title || (side === 'prev' ? '前のトラック' : '次のトラック'), side === 'next' ? ' ›' : '') : null;
  return h('div', { class: 'muted small track-line' },
    btn(nb.prev, 'prev'),
    h('span', null, ep ? ep.title : '', ' ・ ', track ? track.title : ''),
    btn(nb.next, 'next'));
}

export function DraftView() {
  requestAnimationFrame(watchHead);
  const { w, d, draft, track, ep, work, drafts } = ctx();
  if (!S.d.drafts || work === undefined) return h('main', { class: 'page' }, h('p', { class: 'muted' }, '読み込み中…'));
  if (!draft) return h('main', { class: 'page' }, h('p', null, 'この稿は見つかりませんでした（削除された可能性があります）。'), h('a', { href: `#/w/${w}` }, 'ライブラリーページへ'));
  // 閲覧者は、PDF用の表示で見る
  // 閲覧者（提案可）は、いつも提案モードで開く
  if (work && onlySuggest(work) && !suggesting()) { queueMicrotask(() => startSuggest(w)); return h('main', { class: 'page' }, h('p', { class: 'muted' }, '提案モードで開いています…')); }
  if (work && !canEdit(work) && !onlySuggest(work)) { queueMicrotask(() => location.replace(`#/w/${w}/print/d/${d}`)); return h('main', { class: 'page' }, h('p', { class: 'muted' }, '閲覧用の表示に切り替えています…')); }
  const blocks = S.d.blocks || [];
  const text = scriptOf(draft).text;
  const rows = buildRows(text, blocks, draft.spkFix);
  const hls = highlightRanges(text, blocks);
  const siblings = drafts.filter((x) => x.trackId === draft.trackId).sort((a, b) => (b.no || 0) - (a.no || 0));
  const draftPath = P.doc(w, 'drafts', d);
  const isLatest = siblings[0] && siblings[0].id === d;
  const empty = !text && !blocks.length;
  const off = (on, title) => (on ? { class: ' is-off', title: 'まだ中身がありません', 'aria-disabled': 'true' } : { class: '', title });

  return h('main', { class: 'page draft-page' },
    // 上の部分（題名・メニュー・ボタン）は、スクロールしても上に残す。書式のバーはそのすぐ下に止まる（高さは watchHead で測る）
    h('div', { class: 'draft-head' },
      h('div', { class: 'grow' },
        h('div', { class: 'title-row' },
          h('h1', { class: 'sheet-name', title: draftTitle(work, ep, track, draft) }, draftTitle(work, ep, track, draft)),
          TrackNav(w, d, ep, track)),
        MenuBar('doc', docMenus({ w, d, draft, track, siblings, text, rows, empty, draftPath }), rerender)),
      h('div', { class: 'actions' },
        ModeSwitch(w),
        CommentsButton(),
        DraftPicker({ drafts: siblings, cur: d, edit: true, canNew: !empty, onPick: (id) => go(`#/w/${w}/d/${id}`), onNew: () => newDraftFlow(w, draft, siblings) }),
        h('button', { class: 'btn', onclick: () => { S.ui.scriptEdit = { value: text, base: text }; rerender(); } }, text ? 'テマ友を編集' : 'テマ友を貼り付け'),
        (() => { const o = off(empty, '図を大きく、1枚ずつ見ます（プレゼンテーションのように）'); return h('a', { class: 'btn' + o.class, href: empty ? null : `#/w/${w}/show/d/${d}`, title: o.title, 'aria-disabled': o['aria-disabled'] }, '閲覧モード'); })(),
        (() => { const o = off(empty, 'PDFの形で見ます。そこから PDF・Googleドキュメント・Word を選んで書き出せます'); return h('a', { class: 'btn primary' + o.class, href: empty ? null : `#/w/${w}/print/d/${d}`, title: o.title, 'aria-disabled': o['aria-disabled'] }, 'PDF'); })(),
        h('details', { class: 'kebab' },
          h('summary', { title: 'その他の操作', 'aria-label': 'その他の操作' }, icon('more')),
          h('div', { class: 'menu' },
            draft.updMark ? h('button', { class: 'linklike', onclick: (e) => { e.target.closest('details').open = false; db.update(draftPath, { updShow: draft.updShow === false }); } }, draft.updShow === false ? '更新箇所を青字にする' : '更新箇所を青字にしない') : null,
            h('button', { class: 'linklike danger', onclick: (e) => { e.target.closest('details').open = false; removeDraft(w, draft, track, siblings); } }, 'この稿を削除'))))),
    SuggestBar(w, d),
    markedScript(w, d) ? h('div', { class: 'small sg-note' }, 'テマ友・図解っ子などにも、提案の直しがあります（右のカードで確かめられます）。') : null,
    DraftMovesBar(w, d, draft, (gid) => openEditor(w, gid), (m, base) => figFromMove(w, d, m, base)),
    !isLatest ? h('div', { class: 'note' }, `これは古い稿（${draftName(draft)}）です。編集すると、この稿が書き換わります。`) : null,
    showUpdates(draft) ? h('div', { class: 'small upd-note' }, '青字は前の稿から変えたところです（書き出しでも青字。右上の「…」でやめられます）。') : null,
    h('section', { class: 'info-panel' },
      h('label', { class: 'field' }, h('span', null, '図解っ子'),
        h('input', { value: draft.zukaikko || '', placeholder: '例：C、B', 'data-pkey': 'zk', oninput: (e) => { saveLater(draftPath, { zukaikko: e.target.value }); touch(w, d); } })),
      h('label', { class: 'field' }, h('span', null, '表現したいこと（場面', h('i', { class: 'dot' }), '）'),
        h('input', { value: draft.theme || '', 'data-pkey': 'theme', oninput: (e) => { saveLater(draftPath, { theme: e.target.value }); touch(w, d); } })),
      h('details', { class: 'cast-peek' },
        h('summary', null, `メンバー一覧（${(work.cast || []).length}人）`),
        CastTable(work.cast),
        h('a', { class: 'small', href: `#/w/${w}/cast` }, 'メンバー一覧を編集')),
      draft.updatedAt ? h('div', { class: 'muted small' }, `最終更新 ${fmtTime(draft.updatedAt)} ${draft.updatedBy || ''}`) : null),
    empty ? null : HowTo(d),
    text || blocks.length ? FormatBar(w, d, rows) : h('div', { class: 'format-bar empty-bar' }),
    Legend(),
    empty ? h('div', { class: 'empty' },
      h('p', null, 'まだテマ友も図解もありません。'),
      h('div', { class: 'actions center' },
        h('button', { class: 'btn primary', onclick: () => { S.ui.scriptEdit = { value: '', base: '' }; rerender(); } }, 'テマ友を貼り付ける'),
        h('button', { class: 'btn', onclick: () => addBlockNoScript(w, d, null) }, 'テマ友なしで図解を追加')),
      h('p', { class: 'muted small' }, 'Googleドキュメントの図解を Ctrl+A → Ctrl+C でコピーして、このページで Ctrl+V を押すと、テマ友・タイミング・図をまとめて取り込めます。')) : null,
    !empty ? h('div', { class: 'sheet-edit' }, rows.map((row, ri) => h('div', { key: 'row' + row.start, class: 'srow', 'data-prow': row.start },
      (() => {
        const here = others().filter((p) => p.d === d && p.row === row.start && !p.block && !p.g && !p.caret);
        return h('div', { class: 'scol' + (here.length ? ' has-pres' : ''), style: ringStyle(here) }, NameTags(here, 'on-row'),
          text ? ScriptEditor(w, d, draft, row, hls, text, scriptOf(draft).marks)
            : h('div', { class: 'no-script muted small' }, h('p', null, 'テマ友はまだありません。'),
              h('button', { class: 'btn small', onclick: () => { S.ui.scriptEdit = { value: '', base: '' }; rerender(); } }, 'テマ友を貼り付ける')));
      })(),
      h('div', { class: 'ncol' },
        row.blocks.map(({ b, r }, k) => BlockCard(w, d, b, r, ri, k, rows)),
        row.blocks.length === 0 ? h('div', { class: 'ncol-empty muted small' }, ri === 0 ? '左のテーマ活動の友の行をタップすると、ここに図解ができます。' : '') : null)))) : null,
    !text && blocks.length ? h('div', { class: 'actions pad-top' }, h('button', { class: 'btn', onclick: () => addBlockNoScript(w, d, rows) }, icon('plus', 16), '図解を追加（テマ友なし）')) : null,
    S.ui.scriptEdit ? ScriptModal(w, d, draft, blocks) : null,
  );
}

export { DotText };
