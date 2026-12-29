// 起動・ログイン・画面の切り替え
import { h, render } from './vdom.js';
import { db, auth, initDB, mode, onDBError, history } from './db.js';
import { UndoButtons, undoAll, redoAll } from './undo.js';
import { S, rerender, setRenderers, toast, go, adminMsg } from './state.js';
import { P } from './model.js';
import { DialogView, isDialogOpen, closeDialog } from './dialog.js';
import { saveMyProfile, handleGroupResult } from './access.js';
import { canEdit as canEditWork } from './access.js';
import { betaOn, setBeta } from './beta.js';
import { versionLabel, CHANGELOG_URL, watchForUpdate, reloadToLatest } from './version.js';
import { PHONE, phoneDevice, setPcView } from './device.js';

// 画面のプログラムは起動のときに読み込む（スマホ版は phone.js だけ。編集・取り込み・書き出しのプログラムは読まない）
// M.Select などは、読み込み終わるまで使わない（S.phase が 'ready' になるのは、読み込み終わってから）
const M = {};
const noop = () => {};
const Select = (...a) => M.Select(...a);
const loadViews = () => import(PHONE ? './phone.js' : './pc.js').then((m) => Object.assign(M, m));

const $app = document.getElementById('app');
const $modal = document.getElementById('modal');
const $toasts = document.getElementById('toasts');
const $dialog = document.getElementById('dialog');
const $update = document.getElementById('update');

let subs = [];
function unsubAll() { for (const u of subs) { try { u(); } catch (e) { /* noop */ } } subs = []; }

// ---------- ルーティング ----------
function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, '').replace(/\?.*$/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'join' && parts[1] && parts[2]) return { name: 'join', params: { w: parts[1], key: parts[2] } };
  if (parts[0] === 'w' && parts[1]) {
    const w = parts[1];
    if (parts[2] === 'cast') return { name: 'cast', params: { w } };
    if (parts[2] === 'people') return { name: 'people', params: { w } };
    if (parts[2] === 'd' && parts[3]) return { name: 'draft', params: { w, d: parts[3] } };
    if (parts[2] === 'print' && parts[3] && parts[4]) return { name: 'print', params: { w, kind: parts[3], id: parts[4] } };
    if (parts[2] === 'show' && parts[3] && parts[4]) return { name: 'show', params: { w, kind: parts[3], id: parts[4] } };
    return { name: 'work', params: { w } };
  }
  return { name: 'home', params: {} };
}

function watch(key, fn) {
  subs.push(fn((v) => { S.d[key] = v; rerender(); M.openPendingEditor(); }));
}

function onRoute() {
  const r = parseRoute();
  // スマホ版：稿のページ・書き出し・メンバー一覧・共有は開かず、閲覧モードかライブラリーのページへ
  if (PHONE && S.phase === 'ready') {
    const { w } = r.params;
    const to = r.name === 'draft' ? `#/w/${w}/show/d/${r.params.d}`
      : r.name === 'print' ? `#/w/${w}/show/${r.params.kind}/${r.params.id}`
        : r.name === 'cast' || r.name === 'people' ? `#/w/${w}` : null;
    if (to) { location.replace(to); return; }
  }
  const same = JSON.stringify(r) === JSON.stringify(S.route);
  if (same && subs.length) return;
  // 別のページに移ったら、前のページで開いていたダイアログや図の編集は閉じる
  if (!same) { closeDialog(); if (M.isEditorOpen()) M.closeEditor(true); }
  S.route = r;
  unsubAll();
  S.d = {};
  S.ui = { ...(S.ui.keep || {}) };
  if (S.phase !== 'ready') { rerender(); return; }
  const { w, d } = r.params;
  if (r.name === 'home') {
    watch('works', (cb) => db.watchList('works', ['participants', 'array-contains', S.user.email], cb, (e) => {
      // 一覧が読めないときは、Firestore のルールが古いままのことが多い
      S.d.works = [];
      S.d.worksError = (e && e.code) || 'error';
      rerender();
    }));
  }
  // 同時に開いている人の表示：自分の場所を知らせ、ほかの人の場所を読む
  const pw = r.name === 'join' ? null : (w || null);
  M.setPresence(pw, { view: r.name, d: d || ((r.name === 'print' || r.name === 'show') && r.params.kind === 'd' ? r.params.id : null), block: null, row: null, g: null, sel: null });
  if (r.name === 'join') { joinByLink(r.params); return; }
  if (w && inviteInHash()) { joinByInvite(w, inviteInHash()); return; }
  if (w && r.name !== 'print' && r.name !== 'show') {
    // 参加していないライブラリーは読めない（その場合は「見つかりません」と表示）
    // リンク共有がオンなら、そのまま参加してから開き直す（ページの URL をそのまま送られてきた人）
    const denied = () => { if (tryJoin(w)) return; S.d.work = null; rerender(); };
    watch('work', (cb) => db.watchDoc(P.work(w), (v) => { cb(v); syncShareKey(w, v); }, denied));
    watch('episodes', (cb) => db.watchList(P.col(w, 'episodes'), null, cb, denied));
    watch('tracks', (cb) => db.watchList(P.col(w, 'tracks'), null, cb, denied));
    watch('drafts', (cb) => db.watchList(P.col(w, 'drafts'), null, cb, denied));
  }
  // 練習で送られてきた動きの変更（moves.js）
  if (w && betaOn() && (r.name === 'work' || r.name === 'draft' || r.name === 'show')) watch('moves', (cb) => db.watchList(P.col(w, 'moves'), ['state', 'open'], cb, () => {}));
  // スマホ版の閲覧モードでは、そのタイミングのコメントを見たり付けたりする
  if (PHONE && r.name === 'show') watch('comments', (cb) => db.watchList(P.col(w, 'comments'), null, cb, () => {}));
  if (r.name === 'work') watch('comments', (cb) => db.watchList(P.col(w, 'comments'), null, cb, () => {}));
  if (r.name === 'draft') {
    watch('blocks', (cb) => db.watchList(P.col(w, 'blocks'), ['draftId', d], cb, () => { S.d.work = null; rerender(); }));
    watch('diagrams', (cb) => db.watchList(P.col(w, 'diagrams'), ['draftId', d], cb, () => { S.d.work = null; rerender(); }));
    watch('images', (cb) => db.watchList(P.col(w, 'images'), ['draftId', d], cb, () => { S.d.work = null; rerender(); }));
    watch('comments', (cb) => db.watchList(P.col(w, 'comments'), ['draftId', d], cb, () => {}));
    watch('suggestions', (cb) => db.watchList(P.col(w, 'suggestions'), ['state', 'open'], cb, () => {}));
  }
  // 提案モード（suggest.js）：別のライブラリーに移ったら終える。再読み込みのあとは続きから
  if (M.suggestRoute) M.suggestRoute(r);
  if (r.name === 'print' || r.name === 'show') {
    S.d.print = null; S.d.printError = null;
    // 「書き出す」から来たとき（#…?export）は、すぐに書き出しの画面を出す
    const exp = r.name === 'print' && /\?export\b/.test(location.hash);
    if (exp) window.history.replaceState(window.history.state, '', location.href.replace(/\?export\b/, ''));
    // 閲覧モードは、まず端末の控え（オフラインキャッシュ）から出し、そのあとサーバーから読み直して違えば差し替える
    // （iPhone の Safari でほかのアプリから戻ると、サーバーにつながり直すまで何秒も待たされていた）
    const show = r.name === 'show';
    const fast = show && PHONE; // スマホ版だけ
    M.loadPrint(r.params, show, { cache: fast }).then((data) => {
      S.d.print = data; syncShareKey(w, data && data.work); rerender(); if (exp) M.autoExport();
      if (fast) refreshShow(r, data);
    }).catch((e) => { if (tryJoin(w)) return; S.d.printError = e.message || String(e); rerender(); });
  }
  window.scrollTo(0, 0);
  rerender();
}
window.addEventListener('hashchange', onRoute);

function refreshShow(r, cached) {
  M.loadPrint(r.params, true, { full: true }).then((fresh) => {
    if (S.route !== r || S.d.print !== cached) return; // 別のページに移った
    const key = (d) => JSON.stringify([d.work, d.targets.map((t) => [t.draft, t.track, t.blocks, t.diagrams])]);
    const wait = () => new Promise((ok) => { const f = () => (cached.partial ? setTimeout(f, 200) : ok()); f(); });
    wait().then(() => {
      if (S.route !== r || S.d.print !== cached || key(fresh) === key(cached)) return;
      // 読み込み済みの写真は引き継ぐ
      for (const t of fresh.targets) { const o = cached.targets.find((x) => x.draft.id === t.draft.id); if (o) Object.assign(t.images, o.images); }
      S.d.print = fresh;
      rerender();
    });
  }).catch(() => {});
}

// ---------- ページの URL をそのまま共有リンクにする ----------
// リンク共有がオンのライブラリーは、ページの URL（#/w/…）を開いただけで、リンク共有の権限（閲覧者／編集者）で参加できる。
// 読めなかったとき（まだ参加していない）に1回だけ参加を試し、参加できたら同じページを開き直す。
// 2.78.0 で付けていた ?k=… は要らなくなったので、アドレス欄からは外す（付いた URL も、そのまま使える）。
const joinTried = new Set();
// 編集者として招待するリンク（#/w/…?invite=合言葉）：開いたら編集者として参加し（閲覧者だった人も編集者に）、合言葉をアドレス欄から外して開き直す
function inviteInHash() {
  const m = /[?&]invite=([A-Za-z0-9]+)/.exec(location.hash);
  return m ? m[1] : null;
}
async function joinByInvite(w, key) {
  const hash = location.hash.replace(/([?&])invite=[A-Za-z0-9]+&?/, '$1').replace(/[?&]$/, '');
  window.history.replaceState(window.history.state, '', location.href.split('#')[0] + hash);
  try {
    const before = await db.getQuiet(P.work(w));
    const was = before && Array.isArray(before.participants) && before.participants.includes(S.user.email) && !(before.viewers || []).includes(S.user.email);
    if (!was) { await db.joinInvite(w, key, S.user.email); toast('ライブラリーに編集者として参加しました'); }
  } catch (e) {
    toast('この招待リンクでは参加できませんでした。リンクが無効になっている可能性があります。共有した人に確認してください。', 'error', 8000);
  }
  S.route = {}; onRoute();
}
function keyInHash() {
  const m = /[?&]k=([A-Za-z0-9]+)/.exec(location.hash);
  return m ? m[1] : null;
}
function syncShareKey(w, work) {
  if (!work || !S.route.params || S.route.params.w !== w || !keyInHash()) return;
  const hash = location.hash.replace(/([?&])k=[A-Za-z0-9]+&?/, '$1').replace(/[?&]$/, '');
  window.history.replaceState(window.history.state, '', location.href.split('#')[0] + hash);
}
function tryJoin(w) {
  if (!w || joinTried.has(w) || mode === 'local' || !S.user) return false;
  joinTried.add(w);
  joinThenOpen(w, keyInHash());
  return true;
}
async function joinThenOpen(w, key) {
  try {
    const role = await db.joinWork(w, key || '', S.user.email);
    toast(role === 'viewer' ? 'ライブラリーに閲覧者として参加しました' : role === 'suggester' ? 'ライブラリーに閲覧者（提案可）として参加しました' : 'ライブラリーに参加しました');
  } catch (e) { /* 参加できなければ、開き直して「見つかりません」を出す */ }
  if (S.route.params && S.route.params.w === w) { S.route = {}; onRoute(); }
}

// ---------- リンクから参加 ----------
async function joinByLink({ w, key }) {
  S.ui.joining = true;
  rerender();
  const already = await db.getQuiet(P.work(w));
  if (already) { location.replace(`#/w/${w}`); return; }
  try {
    await db.joinWork(w, key, S.user.email);
    toast('ライブラリーに参加しました');
    location.replace(`#/w/${w}`);
  } catch (e) {
    S.ui.joining = false;
    S.ui.joinError = 'このリンクでは参加できませんでした。リンクが無効になっているか、共有が「制限付き」に変わった可能性があります。共有した人に確認してください。';
    rerender();
  }
}

// ---------- ログイン ----------
async function afterLogin(user) {
  if (!user) M.setPresence(null);
  S.user = user;
  if (!user) { S.phase = 'login'; unsubAll(); rerender(); return; }
  S.phase = 'ready';
  saveMyProfile(user);
  S.route = {};
  onRoute();
}

// LINE などのアプリの中のブラウザでは、Googleのログインができないことがある
const UA = navigator.userAgent;
const IOS = /iPhone|iPad|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const LINE_APP = / Line\//i.test(UA);
const IN_APP = /Line\/|FBAN|FBAV|Instagram|Twitter|MicroMessenger|KAKAOTALK|YJApp|; wv\)/i.test(UA) || (IOS && !/Safari\//.test(UA));
// LINE では URL に openExternalBrowser=1 を付けると Safari / Chrome で開き直せる
function openInBrowser() {
  const u = new URL(location.href);
  u.searchParams.set('openExternalBrowser', '1');
  location.href = u.href;
}
function InAppNote() {
  if (LINE_APP) return h('div', { class: 'inapp-note' },
    h('p', null, 'LINEの中のブラウザではログインできません。', IOS ? 'Safari' : 'Chrome', 'で開いてからログインしてください。'),
    h('button', { class: 'btn', onclick: openInBrowser }, IOS ? 'Safariで開く' : 'ブラウザで開く'));
  return h('div', { class: 'inapp-note' },
    h('p', null, 'アプリの中のブラウザ（LINEなど）では、ログインできないことがあります。', IOS ? 'Safari' : 'Chrome', 'で開いてからログインしてください。'),
    h('button', { class: 'btn', onclick: async () => {
      try { await navigator.clipboard.writeText(location.href); toast(`リンクをコピーしました。${IOS ? 'Safari' : 'Chrome'}に貼り付けて開いてください。`); } catch (e) { toast('コピーできませんでした。右上や下のメニューの「ブラウザで開く」を使ってください。', 'error', 8000); }
    } }, 'リンクをコピー'));
}

async function doSignIn() {
  if (LINE_APP) { openInBrowser(); return; }
  try { await auth.signIn(); } catch (e) {
    const code = e && e.code ? e.code : '';
    if (code.includes('popup-blocked')) toast('ポップアップがブロックされました。ブラウザの設定で許可してください。', 'error', 8000);
    else if (code.includes('unauthorized-domain')) toast(adminMsg('ログインできませんでした', 'E101'), 'error', 10000);
    else if (!code.includes('popup-closed') && !code.includes('cancelled')) {
      console.error(e);
      toast(IN_APP ? 'ログインできませんでした。Safari や Chrome で開くとログインできます。' : adminMsg('ログインできませんでした', 'E102' + (code ? ' ' + code.replace(/^auth\//, '') : '')), 'error', 10000);
    }
  }
}

// ---------- 画面の外枠 ----------
function Header() {
  const r = S.route;
  const work = S.d.work;
  const crumbs = [h('a', { href: '#/', class: 'brand' }, h('span', { class: 'brand-mark' }, '図'), h('span', { class: 'brand-name' }, '図解メーカー'))];
  if (work && r.params.w) {
    crumbs.push(h('span', { class: 'crumb-sep' }, '/'));
    crumbs.push(h('a', { href: `#/w/${r.params.w}`, class: 'crumb' }, work.title || '無題のライブラリー'));
  }
  if (r.name === 'draft') crumbs.push(...DraftCrumbs(r.params));
  if (r.name === 'cast') { crumbs.push(h('span', { class: 'crumb-sep' }, '/')); crumbs.push(h('span', { class: 'crumb' }, 'メンバー一覧')); }
  if (r.name === 'people') { crumbs.push(h('span', { class: 'crumb-sep' }, '/')); crumbs.push(h('span', { class: 'crumb' }, '共有')); }
  history.setScope(r.params.w || null);
  const canWrite = r.params.w && work && r.name !== 'print';
  return h('header', { class: 'topbar' },
    h('nav', { class: 'crumbs' }, crumbs),
    h('div', { class: 'top-right' },
      r.params.w && work && !PHONE ? M.PresenceBar() : null,
      canWrite && !PHONE ? h('div', { class: 'undo-btns' }, UndoButtons('icon-btn')) : null,
      mode === 'local' ? h('span', { class: 'badge demo', title: 'データはこのブラウザだけに保存されます' }, 'デモモード') : null,
      S.saving ? h('span', { class: 'saving' }, '保存中…') : null,
      S.user ? h('details', { class: 'usermenu' },
        h('summary', null, S.user.photo ? h('img', { src: S.user.photo, alt: '', class: 'avatar' }) : h('span', { class: 'avatar ph' }, (S.user.name || '?').slice(0, 1))),
        h('div', { class: 'menu' },
          h('div', { class: 'menu-who' }, S.user.name, h('small', null, S.user.email)),
          mode !== 'local' ? h('button', { class: 'linklike', onclick: () => auth.signOut() }, 'ログアウト') : null,
          phoneDevice ? h('button', { class: 'linklike', onclick: () => setPcView(PHONE) }, PHONE ? 'パソコン版の画面で見る' : 'スマホ版の画面に戻す') : null,
          PHONE ? null : h('label', { class: 'menu-beta', title: 'ためし中の機能（練習で演者が動きの変更を送る）を、この端末で使います' },
            h('input', { type: 'checkbox', checked: betaOn(), onchange: (e) => { setBeta(e.target.checked); S.route = {}; onRoute(); } }),
            h('span', null, 'ベータ版の機能を使う')),
          VersionLink('menu-version'),
        )) : null,
    ));
}

// 稿のページ：ライブラリー名 / 話 / トラック。トラックはプルダウンで、ほかのトラックの最新の稿に移る
const byOrder = (a, b) => (a.order || 0) - (b.order || 0) || (a.createdAt || 0) - (b.createdAt || 0);
function DraftCrumbs({ w, d }) {
  const drafts = S.d.drafts || [], tracks = S.d.tracks || [];
  const draft = drafts.find((x) => x.id === d);
  const track = draft && tracks.find((t) => t.id === draft.trackId);
  const ep = track && (S.d.episodes || []).find((e) => e.id === track.episodeId);
  if (!track) return [];
  const latest = (tid) => drafts.filter((x) => x.trackId === tid).sort((a, b) => (b.no || 0) - (a.no || 0))[0];
  const eps = (S.d.episodes || []).slice().sort(byOrder);
  const sep = () => h('span', { class: 'crumb-sep' }, '/');
  const out = [];
  if (ep) out.push(sep(), h('a', { href: `#/w/${w}`, class: 'crumb crumb-ep' }, ep.title || '無題の話'));
  out.push(sep(), Select({
    plain: true, caret: false, class: 'crumb crumb-pick', title: 'トラックを切り替える', 'aria-label': 'トラック', value: track.id,
    display: [h('span', { class: 'crumb-pick-name' }, track.title || '無題のトラック'),
      h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': 'true' }, h('path', { d: 'M7 10l5 5 5-5', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }))],
    onchange: (e) => { const x = latest(e.target.value); if (x && x.id !== d) go(`#/w/${w}/d/${x.id}`); },
  }, eps.map((e) => {
    const ts = tracks.filter((t) => t.episodeId === e.id && latest(t.id)).sort(byOrder);
    return ts.length ? h('optgroup', { key: e.id, label: e.title || '無題の話' }, ts.map((t) => h('option', { key: t.id, value: t.id }, t.title || '無題のトラック'))) : null;
  })));
  return out;
}

// バージョンと更新履歴へのリンク
function VersionLink(cls) {
  return h('a', { class: cls, href: CHANGELOG_URL, target: '_blank', rel: 'noopener', title: '更新履歴を見る' }, versionLabel());
}

function Gate(title, body) {
  return h('main', { class: 'gate' }, h('div', { class: 'gate-card' },
    h('div', { class: 'gate-mark' }, '図'),
    h('h1', null, title), body,
    VersionLink('gate-version')));
}

function PageView() {
  if (S.phase === 'loading') return h('div', { class: 'loading' }, '読み込み中…');
  if (S.phase === 'error') return Gate('うまく起動できませんでした', [
    h('p', null, adminMsg('うまく起動できませんでした', S.ui.errorCode || 'E201')),
    h('p', { class: 'muted small' }, 'ページを読み込み直すと直ることもあります。'),
    h('button', { class: 'btn', onclick: () => auth.signOut() }, 'ログアウト'),
  ]);
  if (S.phase === 'login') return Gate('図解メーカー', [
    h('p', null, 'テーマ活動の友・タイミング・図をみんなで作って、PDFに書き出すツールです。'),
    location.hash.startsWith('#/join/') || /[?&]k=/.test(location.hash) ? h('p', { class: 'ok-note' }, '共有されたライブラリーに参加するには、Googleでログインしてください。') : null,
    h('button', { class: 'btn primary big', onclick: doSignIn }, 'Googleでログイン'),
    IN_APP ? InAppNote() : null,
  ]);
  if (S.route.name === 'join') return Gate(S.ui.joinError ? '参加できませんでした' : 'ライブラリーに参加しています…', [
    S.ui.joinError ? h('p', null, S.ui.joinError) : h('p', { class: 'muted' }, 'しばらくお待ちください。'),
    S.ui.joinError ? h('a', { class: 'btn primary big', href: '#/' }, 'ホームへ') : null,
  ]);
  const r = S.route;
  if (r.name === 'print') return M.PrintView();
  if (r.name === 'show') return M.ShowView();
  let page;
  if (r.name === 'home') page = M.HomeView();
  else if (r.name === 'work') page = M.WorkView();
  else if (r.name === 'cast') page = M.CastView();
  else if (r.name === 'people') page = M.ShareView();
  else if (r.name === 'draft') page = M.DraftView();
  return [Header(), M.SuggestBanner ? M.SuggestBanner() : null, page, r.name === 'draft' ? M.SelectionBar() : null, r.name === 'draft' ? M.CommentsPanel() : null, r.name === 'work' ? M.WorkCommentsPanel(!!(S.d.work && canEditWork(S.d.work))) : null];
}

function renderPage() {
  document.body.classList.toggle('is-print', S.route.name === 'print' && S.phase === 'ready');
  document.body.classList.toggle('is-show', S.route.name === 'show' && S.phase === 'ready');
  render($app, PageView());
  if (!M.ready) return; // 画面のプログラムを読み込み中
  if (S.route.name === 'print' && S.phase === 'ready') { if (S.d.print) requestAnimationFrame(() => M.layoutPages()); } else M.clearPages();
  requestAnimationFrame(M.paintCarets);
  requestAnimationFrame(M.paintCommentMarks);
  requestAnimationFrame(M.paintPointers);
  M.afterShow(); // 描いた直後に（次のフレームまで待つと、図が一瞬新しい位置に出てしまう）
}
function renderModal() { if (!M.ready) return; render($modal, S.ui.editDiagram ? M.EditorView() : []); requestAnimationFrame(M.paintPointers); }
function renderToasts() {
  render($toasts, S.toasts.map((t) => h('div', { key: 't' + t.id, class: 'toast ' + t.kind }, t.msg)));
}

function renderDialog() { render($dialog, DialogView()); }
// 取り込みの進み具合（読み込み中だと分かるよう、回る印と、図の数の進み具合を出す）
function ImportProgress() {
  const m = S.ui.importing;
  if (!m) return null;
  const p = S.ui.importProg;
  return h('div', { class: 'import-panel', role: 'status', 'aria-live': 'polite' },
    h('svg', { class: 'spin', viewBox: '0 0 24 24', width: 20, height: 20, 'aria-hidden': 'true' },
      h('circle', { cx: 12, cy: 12, r: 9, fill: 'none', stroke: 'var(--line)', 'stroke-width': 3 }),
      h('path', { d: 'M12 3a9 9 0 0 1 9 9', fill: 'none', stroke: 'var(--accent-2)', 'stroke-width': 3, 'stroke-linecap': 'round' })),
    h('div', { class: 'grow' },
      h('div', null, m),
      p ? h('div', { class: 'import-bar' }, h('div', { style: `width:${Math.round((p.done / p.total) * 100)}%` })) : null,
      h('div', { class: 'muted small' }, '取り込みが終わるまで、このページを閉じないでください。')));
}

// 新しい版が公開されたときのお知らせ
function renderUpdate() {
  const v = S.newVersion;
  render($update, [ImportProgress(), v ? h('div', { class: 'update-bar' },
    h('span', null, `新しいバージョン ${v} が公開されました。`),
    h('button', { class: 'btn primary', onclick: () => reloadToLatest() }, '読み込み直す'),
    h('button', { class: 'icon-btn', title: 'あとで', 'aria-label': '閉じる', onclick: () => { S.newVersion = null; rerender(); } },
      h('svg', { viewBox: '0 0 24 24', width: 18, height: 18 }, h('path', { d: 'M6 6l12 12M18 6L6 18', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' })))) : null]);
}
setRenderers([renderPage, renderModal, renderDialog, renderToasts, renderUpdate]);
watchForUpdate((v) => { S.newVersion = v; rerender(); });
window.addEventListener('zukai-error', (e) => toast(e.detail, 'error', 8000));

// 「⋯」やアカウントのメニューは、ほかの所を押したらすぐ閉じる
const POPS = 'details.kebab[open], details.usermenu[open]';
document.addEventListener('pointerdown', (e) => {
  for (const d of document.querySelectorAll(POPS)) if (!d.contains(e.target)) d.open = false;
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') for (const d of document.querySelectorAll(POPS)) d.open = false;
});
// 全体の「元に戻す・やり直す」（文字の入力中は、入力欄の元に戻すを使う。図の編集中は図の編集画面が受け持つ）
history.onChange(() => rerender());
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || S.ui.editDiagram || isDialogOpen()) return;
  const t = e.target || {};
  if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable) return;
  const k = (e.key || '').toLowerCase();
  if (k === 'z') { e.preventDefault(); e.shiftKey ? redoAll() : undoAll(); }
  else if (k === 'y') { e.preventDefault(); redoAll(); }
});

onDBError((e) => {
  const msg = e && e.code === 'permission-denied' ? '権限がありません（このライブラリーが共有されているか、編集者になっているか確認してください）' : (e.message || String(e));
  toast(msg, 'error', 6000);
});

(async function start() {
  // グループ確認のウィンドウから戻ってきたときは、結果を渡して閉じるだけ
  if (handleGroupResult(location.hash)) return;
  rerender();
  try {
    await Promise.all([initDB(), loadViews()]);
    M.ready = true;
  } catch (e) {
    S.phase = 'error';
    console.error(e);
    S.ui.errorCode = 'E201';
    rerender();
    return;
  }
  auth.onChange((u) => afterLogin(u));
})();

