// Googleドキュメントについたコメントを、図解メーカーのコメントとして写す
// ・Drive の comments.list で、本文・書いた人・返信・解決済みか・コメントを付けた文字（引用）を取る（drive.readonly の許可で読める）
// ・解決済み・削除済みのコメントは写さない
// ・引用の文字を、稿のテマ友 → 図解の文章 → タイミングの文字の順に探して、そこに付ける。見つからなければ、その稿の最初の図解に付ける
// ・写したコメントには gid（Google のコメントの id）を付け、同じコメントを2回写さない
// ・保存する人は写した人。本文の頭に元の書いた人を「（名前）」で残す
import { db, newId } from './db.js';
import { P } from './model.js';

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

// 1つのコメントを付ける場所。drafts：[{ draft, blocks }]（探す順）。{ draftId, at, lost } か null
export function placeOf(q, drafts) {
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

const who = (a) => (a && a.displayName ? `（${a.displayName}）` : '');
const tsOf = (t) => { const v = Date.parse(t || ''); return Number.isFinite(v) ? v : Date.now(); };

// コメントを写す。draftIds：探す稿（この順に探す）。by：写した人 { name, email }
// 返り値：{ added, already, resolved, lost, skipped }
export async function importDocComments(w, docId, token, draftIds, by) {
  const list = await fetchDocComments(docId, token);
  const drafts = [];
  const have = new Set();
  for (const id of draftIds) {
    const [draft, blocks, comments] = await Promise.all([
      db.get(P.doc(w, 'drafts', id)),
      db.list(P.col(w, 'blocks'), ['draftId', id]),
      db.list(P.col(w, 'comments'), ['draftId', id]).catch(() => []),
    ]);
    if (!draft) continue;
    drafts.push({ draft: { ...draft, id, script: draft.script || '' }, blocks: blocks || [] });
    for (const c of comments || []) if (c.gid) have.add(c.gid);
  }
  const res = { added: 0, already: 0, resolved: 0, lost: 0, skipped: 0 };
  const ops = [];
  for (const c of list) {
    if (c.deleted) continue;
    if (c.resolved) { res.resolved++; continue; }
    if (have.has(c.id)) { res.already++; continue; }
    const q = unescape(c.quotedFileContent && c.quotedFileContent.value);
    const place = placeOf(q, drafts);
    if (!place) { res.skipped++; continue; }
    if (place.lost) res.lost++;
    const head = place.lost && q.trim() ? `［元の場所「${q.trim().slice(0, 40)}」が見つかりませんでした］\n` : '';
    const replies = {};
    for (const r of c.replies || []) {
      if (r.deleted || !String(r.content || '').trim()) continue; // 「解決」「再び開く」だけの返信は本文がない
      replies[newId(8)] = { text: who(r.author) + r.content, by, ts: tsOf(r.createdTime) };
    }
    ops.push({ op: 'set', path: P.doc(w, 'comments', newId()), data: { draftId: place.draftId, at: place.at, text: head + who(c.author) + (c.content || ''), by, ts: tsOf(c.createdTime), replies, done: false, gid: c.id } });
    res.added++;
  }
  for (let i = 0; i < ops.length; i += 400) await db.batch(ops.slice(i, i + 400));
  return res;
}

// 結果を一言で
export function commentReport(r) {
  if (!r.added && !r.already) return r.resolved ? `写すコメントはありませんでした（解決済み ${r.resolved}件は写しません）` : 'ドキュメントにコメントはありませんでした';
  const parts = [r.added ? `コメントを${r.added}件写しました` : '新しく写すコメントはありませんでした'];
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
