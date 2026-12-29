// 共有モード：Firebase（Firestore + Googleログイン）に保存する。
import { GOOGLE_CLIENT_ID, GOOGLE_SIGNIN_ON } from './firebase-config.js';
const V = '12.19.0';
const BASE = `https://www.gstatic.com/firebasejs/${V}/`;

let F, A, fs, auth, DEL, app, cfgNow;

export async function init(cfg, del) {
  DEL = del;
  const [appMod, authMod, fsMod] = await Promise.all([
    import(BASE + 'firebase-app.js'),
    import(BASE + 'firebase-auth.js'),
    import(BASE + 'firebase-firestore.js'),
  ]);
  F = fsMod;
  A = authMod;
  cfgNow = cfg;
  app = appMod.initializeApp(cfg);
  try {
    fs = F.initializeFirestore(app, {
      localCache: F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }),
    });
  } catch (e) {
    console.warn('オフラインキャッシュを使わずに起動します', e);
    fs = F.getFirestore(app);
  }
  auth = A.getAuth(app);
  try { await A.setPersistence(auth, A.browserLocalPersistence); } catch (e) { /* 既定のまま */ }
  if (USE_GIS) loadGis().catch(() => {});
}

// ---------- iPhone・iPad のログイン（Google Identity Services） ----------
// iPad の Safari は「デスクトップ用のサイトを表示」で Mac と同じ名乗りをするので、指で触れるかどうかでも見分ける
const APPLE_TOUCH = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const USE_GIS = GOOGLE_SIGNIN_ON && !!GOOGLE_CLIENT_ID && APPLE_TOUCH;
let gisLoad = null;
function loadGis() {
  if (!gisLoad) gisLoad = new Promise((ok, ng) => {
    if (window.google && google.accounts && google.accounts.oauth2) { ok(); return; }
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => ok();
    s.onerror = () => { gisLoad = null; ng(new Error('Googleのログインを読み込めませんでした')); };
    document.head.appendChild(s);
  });
  return gisLoad;
}
// Google のログインの窓を開いて、鍵（アクセストークン）をもらう。
// Safari は押した直後でないと窓を開かせないので、読み込みが済んでいれば待たずにすぐ開く。
function gisToken(scope, hint) {
  return new Promise((ok, ng) => {
    const open = () => {
      const err = (code, msg) => { const e = new Error(msg || code); e.code = 'auth/' + code; ng(e); };
      const c = google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID,
        scope,
        ...(hint ? { login_hint: hint } : { prompt: 'select_account' }),
        callback: (r) => {
          if (r && r.access_token) ok(r);
          else err(r && r.error === 'access_denied' ? 'cancelled-popup-request' : 'internal-error', r && (r.error_description || r.error));
        },
        error_callback: (e) => err(e && e.type === 'popup_failed_to_open' ? 'popup-blocked' : 'popup-closed-by-user', e && e.message),
      });
      c.requestAccessToken();
    };
    if (window.google && google.accounts && google.accounts.oauth2) open();
    else loadGis().then(open, ng);
  });
}

const ref = (p) => F.doc(fs, p);
function q(col, where) {
  const c = F.collection(fs, col);
  if (!where) return c;
  return where.length === 3 ? F.query(c, F.where(where[0], where[1], where[2])) : F.query(c, F.where(where[0], '==', where[1]));
}
// Firestore は「配列の中の配列」を保存できないため、内側の配列を { _a: [...] } に包んで保存し、読むときに戻す
// （手書き囲み・線の点の並び [[x, y], …] など）
const plain = (v) => v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
function enc(v, inArr = false) {
  if (Array.isArray(v)) { const a = v.map((x) => enc(x, true)); return inArr ? { _a: a } : a; }
  if (plain(v)) { const o = {}; for (const k in v) o[k] = enc(v[k]); return o; }
  return v;
}
function dec(v) {
  if (Array.isArray(v)) return v.map(dec);
  if (plain(v)) {
    const ks = Object.keys(v);
    if (ks.length === 1 && ks[0] === '_a' && Array.isArray(v._a)) return v._a.map(dec);
    const o = {}; for (const k of ks) o[k] = dec(v[k]); return o;
  }
  return v;
}
function conv(patch) {
  const o = {};
  for (const k in patch) o[k] = patch[k] && patch[k].__del ? F.deleteField() : enc(patch[k]);
  return o;
}
const data = (s) => dec(s.data());

export async function get(path) {
  const s = await F.getDoc(ref(path));
  return s.exists() ? data(s) : null;
}
// 手元の控え（開いている画面のデータ）から読む。なければサーバーから
export async function getCached(path) {
  try { const s = await F.getDocFromCache(ref(path)); return s.exists() ? data(s) : null; } catch (e) { return get(path); }
}
// 端末の控え（オフラインキャッシュ）だけから読む。控えになければ undefined（getFromCache）・空の配列（listFromCache）
// iPhone の Safari でほかのアプリから戻ったときなど、サーバーとの接続が戻るまで何秒も待たされないように使う
export async function getFromCache(path) {
  try { const s = await F.getDocFromCache(ref(path)); return s.exists() ? data(s) : null; } catch (e) { return undefined; }
}
export async function listFromCache(col, where) {
  try { const s = await F.getDocsFromCache(q(col, where)); return s.docs.map((d) => ({ id: d.id, ...data(d) })); } catch (e) { return []; }
}
export async function set(path, d) { await F.setDoc(ref(path), enc(d)); }
export async function update(path, patch) { await F.updateDoc(ref(path), conv(patch)); }
export async function remove(path) { await F.deleteDoc(ref(path)); }
export async function list(col, where) {
  const s = await F.getDocs(q(col, where));
  return s.docs.map((d) => ({ id: d.id, ...data(d) }));
}
export async function batch(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const b = F.writeBatch(fs);
    for (const o of ops.slice(i, i + 400)) {
      if (o.op === 'set') b.set(ref(o.path), enc(o.data));
      else if (o.op === 'update') b.update(ref(o.path), conv(o.data));
      else if (o.op === 'remove') b.delete(ref(o.path));
    }
    await b.commit();
  }
}
// リンク共有でライブラリーに参加する（編集者として試し、だめなら閲覧者として）
export async function joinWork(w, key, email) {
  const r = ref(`works/${w}`);
  const lastJoin = { by: email, key, at: Date.now() };
  try {
    await F.updateDoc(r, { participants: F.arrayUnion(email), lastJoin });
    return 'editor';
  } catch (e) {
    if (e.code !== 'permission-denied') throw e;
  }
  // 閲覧者（提案可）のリンク（viewers と suggesters の両方に入る）。だめなら閲覧者
  try {
    await F.updateDoc(r, { participants: F.arrayUnion(email), viewers: F.arrayUnion(email), suggesters: F.arrayUnion(email), lastJoin });
    return 'suggester';
  } catch (e) {
    if (e.code !== 'permission-denied') throw e;
  }
  await F.updateDoc(r, { participants: F.arrayUnion(email), viewers: F.arrayUnion(email), lastJoin });
  return 'viewer';
}
// 編集者として招待するリンクで参加する（閲覧者・閲覧者（提案可）で参加していた人は編集者になる）
export async function joinInvite(w, key, email) {
  await F.updateDoc(ref(`works/${w}`), { participants: F.arrayUnion(email), viewers: F.arrayRemove(email), suggesters: F.arrayRemove(email), lastJoin: { by: email, key, at: Date.now() } });
  return 'editor';
}

export function watchDoc(path, cb, onErr) {
  return F.onSnapshot(ref(path), (s) => cb(s.exists() ? data(s) : null), onErr);
}
export function watchList(col, where, cb, onErr) {
  return F.onSnapshot(q(col, where), (s) => cb(s.docs.map((d) => ({ id: d.id, ...data(d) }))), onErr);
}

export function onAuth(cb) {
  return A.onAuthStateChanged(auth, (u) => {
    cb(u ? { uid: u.uid, email: (u.email || '').toLowerCase(), name: u.displayName || u.email, photo: u.photoURL } : null);
  });
}
export async function signIn() {
  const p = new A.GoogleAuthProvider();
  p.setCustomParameters({ prompt: 'select_account' });
  if (USE_GIS) {
    const r = await gisToken('openid email profile');
    await A.signInWithCredential(auth, A.GoogleAuthProvider.credential(null, r.access_token));
    return;
  }
  await A.signInWithPopup(auth, p);
}
export async function signOut() { await A.signOut(auth); }
// Googleドライブのファイルを読むための一時的な鍵（選んだファイルだけ読める drive.file）
// readAll=true：URL で指定したドキュメントを読むため、ドライブ全体を読める許可（drive.readonly）をもらう
const driveTok = {};
export async function driveToken(readAll = false) {
  const k = readAll ? 'all' : 'file';
  if (driveTok[k] && driveTok[k].until > Date.now()) return driveTok[k].token;
  if (USE_GIS) {
    const r = await gisToken(readAll ? 'https://www.googleapis.com/auth/drive.readonly' : 'https://www.googleapis.com/auth/drive.file', auth.currentUser && auth.currentUser.email);
    driveTok[k] = { token: r.access_token, until: Date.now() + Math.min(50 * 60, (Number(r.expires_in) || 3600) - 60) * 1000 };
    return driveTok[k].token;
  }
  const p = new A.GoogleAuthProvider();
  p.addScope(readAll ? 'https://www.googleapis.com/auth/drive.readonly' : 'https://www.googleapis.com/auth/drive.file');
  if (auth.currentUser && auth.currentUser.email) p.setCustomParameters({ login_hint: auth.currentUser.email });
  const r = auth.currentUser ? await A.reauthenticateWithPopup(auth.currentUser, p) : await A.signInWithPopup(auth, p);
  const c = A.GoogleAuthProvider.credentialFromResult(r);
  if (!c || !c.accessToken) throw new Error('Googleドライブの許可をもらえませんでした');
  driveTok[k] = { token: c.accessToken, until: Date.now() + 50 * 60 * 1000 };
  return driveTok[k].token;
}

// ---------- 同時に開いている人の表示（Realtime Database） ----------
// 回数ではなく通信量で数えるので、カーソルを細かく送っても Firestore の無料枠を使わない。
// 接続が切れたら（タブを閉じた・電波が切れた）、サーバーが自動で消す（onDisconnect）。
let R = null, rdb = null, mine = null;
async function rt() {
  if (!rdb) {
    R = await import(BASE + 'firebase-database.js');
    rdb = R.getDatabase(app);
    // つなぎ直したら、切れたときに消す予約をし直して、自分の分を書き直す
    R.onValue(R.ref(rdb, '.info/connected'), (s) => {
      if (s.val() !== true || !mine) return;
      const r = R.ref(rdb, mine.path);
      R.onDisconnect(r).remove().then(() => R.set(r, mine.data)).catch(() => {});
    });
  }
  return R;
}
export const hasRoom = () => !!(cfgNow && cfgNow.databaseURL);
export async function roomSet(path, d) {
  await rt();
  const r = R.ref(rdb, path);
  if (!mine || mine.path !== path) await R.onDisconnect(r).remove();
  mine = { path, data: d };
  await R.set(r, d);
}
// 一部だけ書き換える（マウスの位置など、こまめに送るもの）
export async function roomPatch(path, d) {
  await rt();
  if (mine && mine.path === path) mine.data = { ...mine.data, ...d };
  await R.update(R.ref(rdb, path), d);
}
export async function roomRemove(path) {
  await rt();
  if (mine && mine.path === path) mine = null;
  const r = R.ref(rdb, path);
  await R.onDisconnect(r).cancel().catch(() => {});
  await R.remove(r);
}
export function roomWatch(path, cb, onErr) {
  let off = null, stop = false;
  rt().then(() => {
    if (stop) return;
    off = R.onValue(R.ref(rdb, path), (s) => cb(Object.entries(s.val() || {}).map(([id, v]) => ({ id, ...v }))), onErr);
  }, onErr);
  return () => { stop = true; if (off) off(); };
}
