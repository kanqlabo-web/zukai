// Googleドキュメントについたコメントを、図解メーカーのコメントとして写す
// ・Drive の comments.list で、本文・書いた人・返信・解決済みか・コメントを付けた文字（引用）を取る（drive.readonly の許可で読める）
// ・解決済み・削除済みのコメントは写さない
// ・引用の文字を、稿のテマ友 → 図解の文章 → タイミングの文字の順に探して、そこに付ける。見つからなければ、その稿の最初の図解に付ける
// ・写したコメントには gid（Google のコメントの id）を付け、同じコメントを2回写さない
// ・保存する人は写した人。本文の頭に元の書いた人を「（名前）」で残す
import { db, newId } from './db.js';
import { P } from './model.js';
import { unzip } from './gdrive.js';

const API = 'https://www.googleapis.com/drive/v3';
const FIELDS = 'nextPageToken,comments(id,content,createdTime,resolved,deleted,author(displayName),quotedFileContent(value),replies(id,content,createdTime,deleted,author(displayName)))';

// ドキュメントのコメントを全部（ページをまたいで）取る
export async function fetchDocComments(docId, token) {
  const out = [];
  let page = '';
  for (let guard = 0; guard < 50; guard++) {
    const url = `${API}/files/${encodeURIComponent(docId)}/comments?pageSize=100&includeDeleted=false&fields=${encodeURIComponent(FIELDS)}${page ? '&pageToken=' + encodeURIComponent(page) : ''}`;
    const r = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) {
      let msg = '';
      try { msg = (await r.json()).error.message; } catch (e) { /* 本文なし */ }
      throw new Error(`コメントを読めませんでした（${r.status}）${msg ? '：' + msg : ''}`);
    }
    const j = await r.json();
    out.push(...(j.comments || []));
    if (!j.nextPageToken) break;
    page = j.nextPageToken;
  }
  return out;
}

// 引用の文字は HTML の書き方（&amp; など）のことがある
function unescape(s) {
  return String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

// text の中で q を探す。そのままで見つからなければ、空白・改行を無視して探す。[始め, 終わり] か null
export function findLoose(text, q) {
  text = String(text || ''); q = String(q || '');
  if (!q.trim() || !text) return null;
  const i = text.indexOf(q);
  if (i >= 0) return [i, i + q.length];
  const idx = [];
  let flat = '';
  for (let k = 0; k < text.length; k++) if (!/\s/.test(text[k])) { flat += text[k]; idx.push(k); }
  const fq = q.replace(/\s/g, '');
  if (!fq) return null;
  const j = flat.indexOf(fq);
  if (j < 0) return null;
  return [idx[j], idx[j + fq.length - 1] + 1];
}

// 図解の並び（テマ友の位置の順）
const blockOrder = (bs) => bs.slice().sort((a, b) => ((a.anchor && a.anchor.offset) || 0) - ((b.anchor && b.anchor.offset) || 0) || (a.createdAt || 0) - (b.createdAt || 0));

// コメントを付けた段落の文字（Drive の引用は「》」だけのこともあるので、ドキュメントを HTML で書き出して、コメントの印のある段落を見る）
// 返り値：[{ key: コメントの本文（空白を除く）, para: 段落の文字 }]。書き出せなければ []
export async function fetchCommentContexts(docId, token) {
  try {
    const r = await fetch(`${API}/files/${encodeURIComponent(docId)}/export?mimeType=application%2Fzip`, { headers: { Authorization: 'Bearer ' + token } });
    if (!r.ok) return [];
    const files = await unzip(await r.arrayBuffer());
    const name = Object.keys(files).find((n) => /\.html?$/i.test(n));
    if (!name) return [];
    const doc = new DOMParser().parseFromString(new TextDecoder().decode(files[name]), 'text/html');
    const strip = (el) => { const c = el.cloneNode(true); c.querySelectorAll('a[id^="cmnt"], sup').forEach((a) => a.remove()); return c.textContent.replace(/\u00a0/g, ' '); };
    const out = [];
    for (const ref of doc.querySelectorAll('a[id^="cmnt_ref"]')) {
      const n = ref.id.slice('cmnt_ref'.length);
      const body = doc.getElementById('cmnt' + n);
      const p = ref.closest('p, li, td');
      if (!body || !p) continue;
      const bp = body.closest('p') || body.parentElement;
      // 図（図形描画・画像）に付けたコメント：その図の前にある文字（同じ表のマスの中）から、どの図解かを決める
      const fig = !!p.querySelector('img') && strip(p).trim().length < 2;
      let before = '';
      let figNo = 0;
      if (fig) {
        try {
          const box = ref.closest('td') || doc.body;
          const rg = doc.createRange(); rg.setStart(box, 0); rg.setEndBefore(ref);
          const tmp = doc.createElement('div'); tmp.appendChild(rg.cloneContents());
          tmp.querySelectorAll('p, li, br').forEach((el) => el.append('\n'));
          // タイミング（《…》）のあとの何枚目の図か（図解の中に図が2枚以上あるとき、その図に付けるため）
          let n = 0;
          const tw = doc.createTreeWalker(tmp, 5); // 要素と文字
          for (let nd = tw.nextNode(); nd; nd = tw.nextNode()) {
            if (nd.nodeType === 3 && /[《≪«]/.test(nd.data)) n = 0;
            else if (nd.nodeType === 1 && nd.tagName === 'IMG') n++;
          }
          figNo = Math.max(0, n - 1);
          before = strip(tmp);
        } catch (e) { /* なし */ }
      }
      out.push({ key: strip(bp).replace(/\s/g, ''), para: strip(p).trim(), fig, before, figNo });
    }
    return out;
  } catch (e) { console.warn('コメントの段落を読めませんでした', e); return []; }
}

const BRACKETS = /[《》≪≫«»〈〉]/g;
const norm = (t) => String(t || '').replace(/\s/g, '');
// 段落 para の中の q の場所（段落が text にあれば、その中で q を探す。q がなければ段落全体）
function within(text, para, q) {
  const P2 = findLoose(text, para);
  if (!P2) return null;
  const inner = q ? findLoose(text.slice(P2[0], P2[1]), q) : null;
  return inner ? [P2[0] + inner[0], P2[0] + inner[1]] : P2;
}

// 1つのコメントを付ける場所。drafts：[{ draft, blocks }]（探す順）。para：コメントを付けた段落の文字。{ draftId, at, lost } か null
export function placeOf(q0, drafts, para = '', fig = null) {
  const q = String(q0 || '').replace(BRACKETS, '').trim();
  // 図に付けたコメント：図の前の文字にある、いちばん近いタイミング（《…》）の図解へ。なければ、図の前の説明の文章がある図解へ
  if (fig && fig.fig) {
    const hit = figBlock(drafts, fig.before || '', fig.figNo || 0);
    if (hit) return hit;
  }
  // タイミングの行（《…》）に付けたコメントは、そのタイミングの図解に
  const cue = /^[《≪«]\s*(.*?)\s*[》≫»]/.exec(String(para).trim());
  if (cue && norm(cue[1])) {
    for (const { draft, blocks } of drafts) {
      const b = blockOrder(blocks).find((x) => norm(x.cue) === norm(cue[1])) || blockOrder(blocks).find((x) => norm(x.cue) && (norm(x.cue).startsWith(norm(cue[1])) || norm(cue[1]).startsWith(norm(x.cue))));
      if (b) return { draftId: draft.id, at: { k: 'block', b: b.id } };
    }
  }
  // 段落の文字で場所を決めて、その中で引用を探す
  if (para && norm(para).length >= 2) {
    for (const { draft, blocks } of drafts) {
      const loc = within(draft.script, para, q);
      if (loc) return { draftId: draft.id, at: { k: 'script', s: loc[0], e: loc[1], q: draft.script.slice(loc[0], loc[1]) } };
      for (const b of blockOrder(blocks)) {
        for (const [it, item] of Object.entries(b.items || {})) {
          if (item.kind !== 'text') continue;
          const l2 = within(item.text, para, q);
          if (l2) return { draftId: draft.id, at: { k: 'note', b: b.id, it, s: l2[0], e: l2[1], q: item.text.slice(l2[0], l2[1]) } };
        }
      }
    }
  }
  for (const { draft, blocks } of drafts) {
    const loc = findLoose(draft.script, q);
    if (loc) return { draftId: draft.id, at: { k: 'script', s: loc[0], e: loc[1], q: draft.script.slice(loc[0], loc[1]) } };
  }
  for (const { draft, blocks } of drafts) {
    for (const b of blockOrder(blocks)) {
      for (const [it, item] of Object.entries(b.items || {})) {
        if (item.kind !== 'text') continue;
        const loc = findLoose(item.text, q);
        if (loc) return { draftId: draft.id, at: { k: 'note', b: b.id, it, s: loc[0], e: loc[1], q: item.text.slice(loc[0], loc[1]) } };
      }
      if (findLoose(b.cue, q)) return { draftId: draft.id, at: { k: 'block', b: b.id } };
    }
  }
  const first = drafts.find((x) => x.blocks.length);
  if (!first) return null;
  return { draftId: first.draft.id, at: { k: 'block', b: blockOrder(first.blocks)[0].id }, lost: true };
}

// 図解の中の n 枚目の図・写真に付ける（なければ図解全体）
function figAt(draftId, b, n) {
  const figs = Object.entries(b.items || {}).filter(([, it]) => it && (it.kind === 'diagram' || it.kind === 'image')).sort((x, y) => (x[1].order || 0) - (y[1].order || 0));
  const f = figs[Math.min(n, figs.length - 1)];
  return f ? { draftId, at: { k: 'fig', b: b.id, it: f[0] } } : { draftId, at: { k: 'block', b: b.id } };
}
function figBlock(drafts, before, n = 0) {
  const cues = [...String(before).matchAll(/[《≪«]\s*([^》≫»\n]*?)\s*[》≫»]/g)].map((m) => m[1]).filter((c) => norm(c));
  const cue = cues[cues.length - 1];
  if (cue) {
    for (const { draft, blocks } of drafts) {
      const bs = blockOrder(blocks);
      const b = bs.find((x) => norm(x.cue) === norm(cue)) || bs.find((x) => norm(x.cue) && (norm(x.cue).startsWith(norm(cue)) || norm(cue).startsWith(norm(x.cue))));
      if (b) return figAt(draft.id, b, n);
    }
  }
  const lines = String(before).split('\n').map((l) => l.replace(/[●⚫⬤]/g, '').trim()).filter((l) => norm(l).length >= 3).reverse();
  for (const line of lines.slice(0, 4)) {
    for (const { draft, blocks } of drafts) {
      for (const b of blockOrder(blocks)) {
        if (Object.values(b.items || {}).some((it) => it.kind === 'text' && findLoose(it.text, line))) return figAt(draft.id, b, n);
      }
    }
  }
  return null;
}

// コメントの名前は元のドキュメントで書いた人。copied：コピーしたもの（画面に但し書きを出す）、copiedBy：コピーした人（編集・削除できる）
const whoBy = (a, me) => ({ name: (a && a.displayName) || '名前なし', email: '', copied: true, copiedBy: me });
const tsOf = (t) => { const v = Date.parse(t || ''); return Number.isFinite(v) ? v : Date.now(); };

// コメントを写す。draftIds：探す稿（この順に探す）。by：写した人 { name, email }
// 返り値：{ added, already, resolved, lost, skipped }
export async function importDocComments(w, docId, token, draftIds, by) {
  const list = await fetchDocComments(docId, token);
  const ctx = list.some((c) => !c.resolved && !c.deleted) ? await fetchCommentContexts(docId, token) : [];
  const usedCtx = new Set();
  const paraOf = (c) => {
    const k = norm(c.content);
    if (!k) return '';
    const hit = ctx.find((x) => !usedCtx.has(x) && (x.key === k || x.key.startsWith(k.slice(0, 40)) || k.startsWith(x.key.slice(0, 40))) && x.key.length);
    if (!hit) return '';
    usedCtx.add(hit);
    lastCtx = hit;
    return hit.para;
  };
  let lastCtx = null;
  const drafts = [];
  const have = new Map(); // gid → 写したコメント
  for (const id of draftIds) {
    const [draft, blocks, comments] = await Promise.all([
      db.get(P.doc(w, 'drafts', id)),
      db.list(P.col(w, 'blocks'), ['draftId', id]),
      db.list(P.col(w, 'comments'), ['draftId', id]).catch(() => []),
    ]);
    if (!draft) continue;
    drafts.push({ draft: { ...draft, id, script: draft.script || '' }, blocks: blocks || [] });
    for (const c of comments || []) if (c.gid) have.set(c.gid, c);
  }
  const res = { added: 0, already: 0, resolved: 0, lost: 0, skipped: 0, moved: 0, renamed: 0 };
  const LOST = /^［元の場所「[^」]*」が見つかりませんでした］\n/;
  const ops = [];
  for (const c of list) {
    if (c.deleted) continue;
    if (c.resolved) { res.resolved++; continue; }
    const q = unescape(c.quotedFileContent && c.quotedFileContent.value);
    lastCtx = null;
    const para = paraOf(c);
    const fig = lastCtx && lastCtx.fig ? lastCtx : null;
    const old = have.get(c.id);
    // 前の形（写した人の名前で、本文の頭に「（書いた人）」）で写したものは、書いた人の名前に直す
    if (old && old.by && !old.by.copied) {
      const fix = (t, a) => String(t || '').replace(a && a.displayName ? `（${a.displayName}）` : '\u0000', '');
      const reps = {};
      const src = (c.replies || []).filter((r) => !r.deleted && String(r.content || '').trim());
      for (const [rid, r] of Object.entries(old.replies || {})) {
        const g = src.find((x) => x.author && String(r.text || '').startsWith(`（${x.author.displayName}）`));
        reps[rid] = g ? { ...r, text: fix(r.text, g.author), by: whoBy(g.author, old.by) } : r;
      }
      const upd = { by: whoBy(c.author, old.by), text: fix(old.text, c.author), replies: reps };
      ops.push({ op: 'update', path: P.doc(w, 'comments', old.id), data: upd });
      Object.assign(old, upd);
      res.renamed++;
    }
    if (old) {
      // 前に場所が見つからず最初の図解に付けたものは、今度見つかればそこへ移す
      if (LOST.test(old.text || '')) {
        const pl = placeOf(q, drafts, para, fig);
        if (pl && !pl.lost) { ops.push({ op: 'update', path: P.doc(w, 'comments', old.id), data: { draftId: pl.draftId, at: pl.at, text: String(old.text).replace(LOST, '') } }); res.moved++; continue; }
      }
      // 図に付いたコメントで、前は図解全体に付けたものは、その図に付け直す
      if (fig && old.at && old.at.k === 'block') {
        const pl = placeOf(q, drafts, para, fig);
        if (pl && pl.at.k === 'fig' && pl.at.b === old.at.b) { ops.push({ op: 'update', path: P.doc(w, 'comments', old.id), data: { at: pl.at } }); res.moved++; continue; }
      }
      res.already++; continue;
    }
    const place = placeOf(q, drafts, para, fig);
    if (!place) { res.skipped++; continue; }
    if (place.lost) res.lost++;
    const shown = (para || q).replace(/\s+/g, ' ').trim().slice(0, 40);
    const head = place.lost && shown ? `［元の場所「${shown.replace(/」/g, '』')}」が見つかりませんでした］\n` : '';
    const replies = {};
    for (const r of c.replies || []) {
      if (r.deleted || !String(r.content || '').trim()) continue; // 「解決」「再び開く」だけの返信は本文がない
      replies[newId(8)] = { text: r.content, by: whoBy(r.author, by), ts: tsOf(r.createdTime) };
    }
    ops.push({ op: 'set', path: P.doc(w, 'comments', newId()), data: { draftId: place.draftId, at: place.at, text: head + (c.content || ''), by: whoBy(c.author, by), ts: tsOf(c.createdTime), replies, done: false, gid: c.id } });
    res.added++;
  }
  for (let i = 0; i < ops.length; i += 400) await db.batch(ops.slice(i, i + 400));
  return res;
}

// 結果を一言で
export function commentReport(r) {
  if (!r.added && !r.already && !r.moved && !r.renamed) return r.resolved ? `写すコメントはありませんでした（解決済み ${r.resolved}件は写しません）` : 'ドキュメントにコメントはありませんでした';
  const parts = [r.added ? `コメントを${r.added}件写しました` : '新しく写すコメントはありませんでした'];
  if (r.moved) parts.push(`前に場所が見つからなかった${r.moved}件を、元の場所に移しました`);
  if (r.renamed) parts.push(`写し済みの${r.renamed}件の名前を、元のドキュメントで書いた人に直しました`);
  if (r.already) parts.push(`写し済みの${r.already}件はそのまま`);
  if (r.resolved) parts.push(`解決済みの${r.resolved}件は写していません`);
  if (r.lost) parts.push(`${r.lost}件は付けた文字が見つからず、最初の図解に付けました`);
  return parts.join('。');
}

// 貼り付けのデータから、コピー元のドキュメントの id（図や画像が入っていれば、その形式に入っている）
export function docIdOfClip(dt) {
  if (!dt) return '';
  let s = '';
  try { s = dt.getData('application/x-vnd.google-docs-image-clip+wrapped') || ''; } catch (e) { /* なし */ }
  return (/documents\/([\w-]{20,})\//.exec(s) || [])[1] || '';
}
