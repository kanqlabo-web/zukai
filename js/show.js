// 閲覧モード（プレゼンテーションのように、図を大きく見せる）
// 図を1枚ずつ表示し、横（縦長の画面では下）に、そのタイミングの説明とテーマ活動の友を出す。
// ←→キー・図の左右・テーマ活動の友の行をクリックで移動する。
import { h } from './vdom.js';
import { Select } from './select.js';
import { S, rerender, go } from './state.js';
import { draftTitle } from './model.js';
import { needImage } from './showdata.js';
import { workIndex } from './cast.js';
import { buildRows, highlightRanges, sortBlocks } from './script.js';
import { DotText, CueTitle, ScriptLines } from './sheet.js';
import { canEdit } from './access.js';
import { icon } from './icons.js';
import { ShowFigure, ShowMoveButton, MoveSheet, moveEditing, ShowMeSelect, MeNote } from './moves.js';
import { betaOn } from './beta.js';
import { PHONE } from './device.js';
import { PhoneShowBar, PhoneSheets } from './phone-show.js';

// 図の編集と音声（ベータ版）は、使うときだけ読み込む（スマホ版を軽くするため）
const openEditorAfter = (...a) => import('./editor.js').then((m) => m.openEditorAfter(...a));
let AU = null;
const audioMod = () => {
  if (!AU && betaOn()) { AU = { loading: true }; import('./audio.js').then((m) => { AU = m; rerender(); }); }
  return AU && !AU.loading ? AU : null;
};
const ShowAudioBar = (...a) => { const m = audioMod(); return m ? m.ShowAudioBar(...a) : null; };
const audioOnNav = (...a) => { const m = audioMod(); return m ? m.audioOnNav(...a) : undefined; };
const audioKey = (...a) => { const m = audioMod(); return m ? m.audioKey(...a) : false; };
const audioLyricOn = () => { const m = audioMod(); return m ? m.audioLyricOn() : false; };
const audioSeekLine = (...a) => { const m = audioMod(); return m ? m.audioSeekLine(...a) : false; };

const byOrder = (a, b) => (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0);
const V = { key: '', i: 0, scrolled: -1, side: null };

try { V.side = localStorage.getItem('zukai.showSide') || null; } catch (e) { /* 使えない環境 */ }

// 1枚ずつの並び（図ごと。図のないタイミングは、前の図のまま）
function stepsOf(data) {
  const out = [];
  data.targets.forEach((t, ti) => {
    const text = t.draft.script || '';
    const sorted = sortBlocks(text, t.blocks || []);
    let last = null;
    if (!sorted.length) out.push({ ti, did: t.draft.id, b: null, off: 0, fig: null });
    for (const { b, r } of sorted) {
      const items = Object.entries(b.items || {}).map(([id, it]) => ({ id, ...it })).sort(byOrder);
      // 図だけを1枚ずつ。写真は説明の欄に出す
      const figs = items.filter((it) => it.kind === 'diagram');
      const texts = items.filter((it) => it.kind === 'text');
      const imgs = items.filter((it) => it.kind === 'image');
      if (figs.length) {
        figs.forEach((f, k) => out.push({ ti, did: t.draft.id, b, off: r.offset, fig: f, texts, imgs, part: figs.length > 1 ? [k + 1, figs.length] : null }));
        last = figs[figs.length - 1];
      } else {
        out.push({ ti, did: t.draft.id, b, off: r.offset, fig: last, carried: !!last, texts, imgs });
      }
    }
  });
  // スマホ版：図がまだ1枚もないタイミング（トラックの始めなど）は、空けずに同じトラックのこのあと最初の図を出す（「次の図」の札）
  if (PHONE) {
    let ahead = null, ati = -1;
    for (let i = out.length - 1; i >= 0; i--) {
      const x = out[i];
      if (x.ti !== ati) { ahead = null; ati = x.ti; } // 図は同じトラックの中から
      if (x.fig && !x.carried && !x.ahead) ahead = x.fig;
      else if (!x.fig && x.b && ahead) { x.fig = ahead; x.ahead = true; }
    }
  }
  return out;
}

// rev：スマホ版で写真メモを足したとき（phone-show.js）に上がる
let cache = { data: null, rev: 0, steps: [] };
function steps() {
  const data = S.d.print;
  if (cache.data !== data || cache.rev !== (data && data.rev)) {
    const fresh = data ? stepsOf(data) : [];
    // 同じ閲覧モードで中身が増えたとき（あとから前後のトラックが届いた）は、いま見ている図のまま
    if (data && cache.data === data) {
      const old = cache.steps[V.i];
      let j = -1;
      if (V.wantN != null) j = Math.min(fresh.length - 1, V.wantN - 1);
      else if (old) j = fresh.findIndex((x) => x.did === old.did && (x.b && x.b.id) === (old.b && old.b.id) && (x.fig && x.fig.id) === (old.fig && old.fig.id));
      if (!data.partial) V.wantN = null;
      if (j >= 0 && j !== V.i) {
        V.i = j; V.scrolled = -1;
        try { history.replaceState(null, '', location.hash.replace(/\?.*$/, '') + '?' + (j + 1)); } catch (e) { /* noop */ }
      }
    }
    cache = { data, rev: data && data.rev, steps: fresh };
  }
  return cache.steps;
}

// auto：音声に合わせて送ったとき（音声の位置は動かさない）
function goTo(i, auto = false) {
  const n = steps().length;
  const j = Math.max(0, Math.min(n - 1, i));
  if (j === V.i) return;
  V.i = j;
  V.wantN = null; // 自分で送ったら、あとから届いた分でも今の図のまま
  if (!auto) audioOnNav(steps()[j]);
  V.zoom = null;
  try { history.replaceState(null, '', location.hash.replace(/\?.*$/, '') + '?' + (j + 1)); } catch (e) { /* noop */ }
  rerender();
}
const next = () => goTo(V.i + 1);
const AUDIO = { steps, cur: () => V.i, goTo };
const prev = () => goTo(V.i - 1);

function backHref() {
  const d = S.d.print;
  if (!d) return '#/';
  if (PHONE) return `#/w/${d.w}`; // スマホ版には稿のページがない
  return d.kind === 'd' ? `#/w/${d.w}/d/${d.id}` : `#/w/${d.w}`;
}

// テーマ活動の友の行をクリック：その位置までのいちばん後ろのタイミングへ
function jumpToText(ti, off) {
  const list = steps();
  let best = -1;
  list.forEach((s, i) => { if (s.ti === ti && s.off <= off) best = i; });
  if (best < 0) best = list.findIndex((s) => s.ti === ti);
  if (best >= 0) {
    // 同じタイミングに図が何枚かあるときは、その最初の図へ
    const s = list[best];
    while (best > 0 && list[best - 1].b === s.b && s.b) best--;
    goTo(best);
  }
}

function Figure(data, t, s, idx, prevShapes) {
  if (!s.fig) return h('div', { class: 'show-empty' }, 'このタイミングには図がありません');
  return ShowFigure(data, t, s, idx, prevShapes);
}

export function ShowView() {
  if (S.d.printError) return h('main', { class: 'page' }, h('p', null, S.d.printError), h('a', { href: '#/' }, '戻る'));
  const data = S.d.print;
  if (!data) return h('div', { class: 'loading' }, '閲覧モードを準備しています…');
  if (V.key !== data) {
    V.key = data;
    const m = /\?(\d+)$/.exec(location.hash);
    V.i = m ? Math.max(0, +m[1] - 1) : 0;
    V.wantN = null;
    // まだ開いた稿だけのとき（前後のトラックはあとから届く）、?番号 は全部そろってから合わせる
    if (m && data.partial) { V.wantN = +m[1]; V.i = 0; }
    // トラックから来たときは、そのトラックの最初の図から（前後のトラックへもそのまま進める）
    if ((!m || data.partial) && data.focus) V.i = Math.max(0, steps().findIndex((s) => data.targets[s.ti].draft.id === data.focus));
    // 図の編集から来たとき（?g=図の id）は、その図から
    const g = /\?g=([^&]+)$/.exec(location.hash);
    if (g) {
      const i = steps().findIndex((s) => s.fig && s.fig.refId === g[1] && !s.carried);
      V.i = Math.max(0, i);
      try { history.replaceState(null, '', location.hash.replace(/\?.*$/, '') + '?' + (V.i + 1)); } catch (e) { /* noop */ }
    }
    V.scrolled = -1;
  }
  const list = steps();
  if (V.i >= list.length) V.i = Math.max(0, list.length - 1);
  const s = list[V.i];
  if (!s) return h('main', { class: 'page' }, h('p', null, '表示できる図がありません。'), h('a', { class: 'btn', href: backHref() }, '← 戻る'));
  const t = data.targets[s.ti];
  const idx = workIndex(data.work);
  const title = draftTitle(data.work, t.ep, t.track, t.draft);
  document.title = title;
  const text = t.draft.script || '';
  const rows = buildRows(text, t.blocks || [], t.draft.spkFix);
  const hls = highlightRanges(text, t.blocks || []);
  const side = V.side || 'auto';
  // ひとつ前の図（自分目線で、前の位置を出すのに使う）
  const prevShapes = (() => {
    for (let i = V.i - 1; i >= 0; i--) {
      const p = list[i];
      if (p.fig && !(s.fig && p.fig.refId === s.fig.refId)) { const g = data.targets[p.ti].diagrams[p.fig.refId]; return g ? g.shapes || {} : null; }
    }
    return null;
  })();

  // いまのタイミングのテマ友の段（次のタイミングの手前まで）
  const nextOff = (() => {
    for (let i = V.i + 1; i < list.length; i++) if (list[i].ti === s.ti && list[i].b !== s.b) return list[i].off;
    return Infinity;
  })();

  return h('main', { class: 'show side-' + side + (PHONE ? ' is-phone' : ''), tabindex: '-1' },
    h('div', { class: 'show-bar' },
      h('a', { class: 'btn', href: backHref(), 'aria-label': '戻る' }, PHONE ? '←' : '← 戻る'),
      h('div', { class: 'show-title' }, title),
      h('div', { class: 'show-nav' },
        h('button', { class: 'btn', disabled: V.i === 0, onclick: prev, title: '前へ（←）' }, '◀'),
        h('span', { class: 'show-count' }, `${V.i + 1} / ${list.length}`),
        h('button', { class: 'btn', disabled: V.i >= list.length - 1, onclick: next, title: '次へ（→）' }, '▶')),
      PHONE ? null : Select({
        class: 'show-side', title: '説明とテーマ活動の友の位置', value: side,
        onchange: (e) => { V.side = e.target.value === 'auto' ? null : e.target.value; try { localStorage.setItem('zukai.showSide', V.side || ''); } catch (er) { /* noop */ } V.scrolled = -1; rerender(); },
      }, h('option', { value: 'auto' }, '説明の位置：自動'), h('option', { value: 'right' }, '説明の位置：右'), h('option', { value: 'bottom' }, '説明の位置：下')),
      PHONE ? null : ShowMeSelect(data),
      ShowMoveButton(data, t, s),
      s.fig && canEdit(data.work) && !PHONE ? h('button', { class: 'btn', title: 'この図を編集する', onclick: () => openEditorAfter(data.w, t.draft.id, s.fig.refId) }, icon('pencil', 16), '図を編集') : null,
      PHONE ? null : h('button', { class: 'btn', title: '全画面（F）', onclick: toggleFull }, '全画面')),
    ShowAudioBar(data, t, s, AUDIO),
    h('div', { class: 'show-body' },
      h('div', { class: 'show-fig' + (moveEditing() ? ' is-moving' : ''), onclick: (e) => { if (moveEditing()) return; const r = e.currentTarget.getBoundingClientRect(); if (e.clientX - r.left < r.width * 0.35) prev(); else next(); } },
        Figure(data, t, s, idx, prevShapes),
        s.carried ? h('div', { class: 'show-carried' }, '前の図のまま') : null,
        s.ahead ? h('div', { class: 'show-carried' }, '次の図') : null,
        s.part ? h('div', { class: 'show-carried' }, `このタイミングの図 ${s.part[0]} / ${s.part[1]}`) : null,
        V.i > 0 && !moveEditing() ? h('div', { class: 'show-arrow left' }, '‹') : null,
        V.i < list.length - 1 && !moveEditing() ? h('div', { class: 'show-arrow right' }, '›') : null),
      PhoneShowBar(data, t, s, nextOff),
      MoveSheet(data, t, s, idx),
      h('div', { class: 'show-side-pane' },
        h('div', { class: 'show-notes' },
          MeNote(data, t, s, idx, prevShapes),
          s.b && s.b.cue ? CueTitle(s.b.cue, false, s.b.cueEnd) : h('div', { class: 'cue muted' }, s.b ? '（タイミングの語句なし）' : ''),
          (s.texts || []).map((it) => h('div', { key: it.id, class: 'p-text', 'data-it': it.id }, DotText(it.text, null, it.marks))),
          (s.imgs || []).length ? h('div', { class: 'show-photos' }, s.imgs.map((it) => {
            const im = t.images[it.refId];
            if (!im) needImage(data, t, it.refId);
            return im ? h('figure', { key: it.id },
              h('img', { src: im.data, alt: it.caption || '参考写真', title: 'クリックで大きく表示', onclick: () => { V.zoom = { src: im.data, cap: it.caption || '' }; rerender(); } }),
              it.caption ? h('figcaption', null, it.caption) : null) : null;
          })) : null),
        h('div', { class: 'show-script' },
          text ? rows.map((row) => h('div', {
            key: 'r' + row.start,
            class: 'show-row' + (s.b && row.start <= s.off && s.off < row.end ? ' cur' : '') + (row.start > s.off && row.start < nextOff ? ' cur' : ''),
          }, ScriptLines(text, row.lines, hls, { onLine: (e, l) => { if (!audioSeekLine(s.ti, l.start)) jumpToText(s.ti, l.end); } })))
            : h('p', { class: 'muted' }, '（テマ友なし）')))),
    PhoneSheets(data, t, s, nextOff),
    V.zoom ? h('div', { class: 'show-zoom', onclick: () => { V.zoom = null; rerender(); } },
      h('img', { src: V.zoom.src, alt: V.zoom.cap || '参考写真' }),
      V.zoom.cap ? h('div', { class: 'show-zoom-cap' }, V.zoom.cap) : null) : null);
}

function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else (document.querySelector('.show') || document.documentElement).requestFullscreen?.().catch(() => {});
}

// 描いたあと：いまの段が見えるようにテマ友をスクロール
export function afterShow() {
  if (S.route.name !== 'show') return;
  slidePeople();
  if (V.scrolled === V.i) return;
  if (audioLyricOn()) { V.scrolled = V.i; return; } // 音声を流している間は audio.js が行ごとに流す
  const pane = document.querySelector('.show-script');
  const cur = pane && pane.querySelector('.show-row.cur');
  if (!pane) return;
  V.scrolled = V.i;
  // スマホ版：いまのタイミングの行を、テマ友の欄のいちばん上にぴったり合わせる
  if (cur && PHONE) pane.scrollTo({ top: Math.max(0, pane.scrollTop + cur.getBoundingClientRect().top - pane.getBoundingClientRect().top - 2), behavior: 'smooth' });
  else if (cur) pane.scrollTo({ top: Math.max(0, cur.offsetTop - pane.offsetTop - 12), behavior: 'smooth' });
  const notes = document.querySelector('.show-notes');
  if (notes) notes.scrollTop = 0;
}

document.addEventListener('keydown', (e) => {
  if (S.route.name !== 'show' || e.target.closest('input,select,textarea') || moveEditing()) return;
  if (audioKey(e)) { e.preventDefault(); return; }
  if (V.zoom) { if (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter') { e.preventDefault(); V.zoom = null; rerender(); } return; }
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ' || e.key === 'ArrowDown') { e.preventDefault(); next(); }
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp' || e.key === 'ArrowUp') { e.preventDefault(); prev(); }
  else if (e.key === 'Home') goTo(0);
  else if (e.key === 'End') goTo(steps().length - 1);
  else if (e.key === 'f' || e.key === 'F') toggleFull();
  else if (e.key === 'Escape' && !document.fullscreenElement) go(backHref());
});

// スマホ：図を左右にスワイプ
let tx = null, ty = null, tt = 0, tapOk = false;
document.addEventListener('touchstart', (e) => {
  // スマホ版：解説の欄を軽くタップしても送る（文字を選んでいるとき・写真やリンクの上は除く）
  const sel = window.getSelection && window.getSelection();
  tapOk = PHONE && !!e.target.closest('.show-notes') && !e.target.closest('img, a, button') && !(sel && !sel.isCollapsed);
  tt = Date.now();
  // スマホ版は画面のどこでも（コメントの欄・拡大した写真・入力欄の上は除く）。パソコン版は図の上だけ
  const ok = PHONE ? !e.target.closest('.ph-sheet-back, .show-zoom, .ph-bar, .menu-layer, input, textarea') : e.target.closest('.show-fig');
  if (S.route.name !== 'show' || !ok || moveEditing()) { tx = null; return; }
  tx = e.touches[0].clientX; ty = e.touches[0].clientY;
}, { passive: true });
document.addEventListener('touchend', (e) => {
  if (tx == null) return;
  const dx = e.changedTouches[0].clientX - tx, dy = e.changedTouches[0].clientY - ty;
  tx = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) { (dx < 0 ? next : prev)(); return; }
  // タップ（短く、ほとんど動かさない）：画面の左側なら前、右側なら次（図の上と同じ）
  if (tapOk && Math.abs(dx) < 10 && Math.abs(dy) < 10 && Date.now() - tt < 350) {
    const x = e.changedTouches[0].clientX;
    (x < window.innerWidth * 0.35 ? prev : next)();
  }
});

// 図を送ったとき：同じ人（同じメンバー・同じ番号）は、前の図の位置から新しい位置へすべるように動かす
let lastPos = null, lastI = -1, lastData = null;
const posOf = (g) => {
  const m = /translate\(\s*([-\d.e]+)[ ,]+([-\d.e]+)\s*\)/.exec(g.getAttribute('transform') || '');
  return m ? [+m[1], +m[2]] : null;
};
function slidePeople() {
  if (V.i === lastI && S.d.print === lastData) return;
  const svg = document.querySelector('.show-fig svg');
  const now = new Map();
  if (svg) for (const g of svg.querySelectorAll('g[data-pk]')) { const p = posOf(g); if (p && !now.has(g.dataset.pk)) now.set(g.dataset.pk, { g, p }); }
  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (lastPos && S.d.print === lastData && Math.abs(V.i - lastI) === 1 && !reduce && svg) {
    const D = 650;
    let moved = 0;
    for (const [k, { g, p }] of now) {
      const o = lastPos.get(k);
      if (!o) { g.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 400, delay: D * 0.6, fill: 'backwards' }); continue; }
      if (Math.hypot(o[0] - p[0], o[1] - p[1]) < 0.5) continue;
      moved++;
      g.animate([{ transform: `translate(${o[0]}px, ${o[1]}px)` }, { transform: `translate(${p[0]}px, ${p[1]}px)` }], { duration: D, easing: 'cubic-bezier(.45,0,.25,1)' });
    }
    // 名前などの文字は、動き終わるころに出す
    if (moved) {
      const labels = svg.querySelector(':scope > g:last-of-type');
      if (labels) labels.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, delay: D * 0.8, fill: 'backwards' });
    }
  }
  lastPos = new Map([...now].map(([k, v]) => [k, v.p]));
  lastI = V.i; lastData = S.d.print;
}
