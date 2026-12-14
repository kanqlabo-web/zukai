// メンバー一覧の番号付けと参照
// 番号は一覧の上から順に 1, 2, 3… と自動で付く。「記号」を設定した人（CD など）は番号を使わない。
import { newId } from './db.js';

export function ensureCastIds(cast) {
  let changed = false;
  const out = (cast || []).map((c) => {
    if (c.id) return c;
    changed = true;
    return { ...c, id: newId(8) };
  });
  return { cast: out, changed };
}

// 役の一覧（兼役は複数）。古いデータ（role / label の1つだけ）にも対応
export function rolesOf(c) {
  if (!c) return [];
  if (Array.isArray(c.roles)) return c.roles.map((r) => r || { name: '', label: '' });
  if (c.role || c.label) return [{ name: c.role || '', label: c.label || '' }];
  return [];
}
export function roleText(c) { return rolesOf(c).map((r) => r.name).filter(Boolean).join('・'); }

export function numberCast(cast) {
  let n = 0;
  return (cast || []).map((c) => ({ ...c, no: c.tag ? String(c.tag) : String(++n), roles: rolesOf(c) }));
}

// 図ごとの役名の表示（未設定なら、最初の役だけ表示）
export const roleKey = (cid, i) => `${cid}_${i}`;
// 役名を出すか。図で決めていなければ、黒い円で囲んだ人（役・人として扱う人）だけ出す。
// explicit：図の人に役を選んで置いたとき（その役の名前は、決めていなければいつも出す）
export function roleVisible(roleVis, cid, i, ring, explicit = false) {
  if (!ring && !explicit) return false; // 黒い円のない人には役名を出さない
  const v = roleVis && roleVis[roleKey(cid, i)];
  return v === undefined || v === null ? explicit || (i === 0 && !!ring) : !!v;
}

// 役の一覧（ライブラリーの roleList。役者が決まっていなくても図に置ける）
const normName = (v) => String(v || '').replace(/\s/g, '');
export function roleListOf(work) { return (work && Array.isArray(work.roleList) ? work.roleList : []).filter((r) => r && r.id); }
// メンバーの役が、役の一覧のどれか（rid で。古いデータ・手で打った役は名前が同じもの）
export function roleLink(r, roleList) {
  if (!r) return null;
  const list = roleList || [];
  if (r.rid) { const hit = list.find((x) => x.id === r.rid); if (hit) return hit; }
  const n = normName(r.name);
  return n ? list.find((x) => normName(x.name) === n) || null : null;
}

export function castIndex(cast, roleList = []) {
  const list = numberCast(cast);
  const byId = {}, byNo = {}, byRid = {}, roleById = {};
  for (const r of roleList || []) if (r && r.id) roleById[r.id] = r;
  for (const c of list) {
    if (c.id) byId[c.id] = c;
    if (!(c.no in byNo)) byNo[c.no] = c;
    if (c.tag || !c.id) continue;
    // 役の一覧の役で、表記を入れていなければ、一覧の表記を使う（元のデータは書き換えない）
    c.roles = c.roles.map((r, i) => {
      const hit = roleLink(r, roleList);
      if (!hit) return r;
      if (!byRid[hit.id]) byRid[hit.id] = { c, i };
      return !r.label && hit.label ? { ...r, label: hit.label } : r;
    });
  }
  // roles：図に役で置ける役（オーディションで決まった役は、メンバーで置くので除く）。allRoles：すべて
  const allRoles = Object.values(roleById);
  return { list, byId, byNo, byRid, roleById, allRoles, roles: allRoles.filter((r) => !r.aud) };
}
export const workIndex = (work) => castIndex((work && work.cast) || [], roleListOf(work));

// 図の丸がどのメンバーか（古いデータは番号で照合）。役で置いた人は、その役のメンバー（未定なら null）
export function personCast(s, idx) {
  if (!idx) return null;
  if (s.cid) return idx.byId[s.cid] || null;
  if (s.no != null && s.no !== '') return idx.byNo[String(s.no)] || null;
  if (s.rid) { const a = idx.byRid && idx.byRid[s.rid]; return a ? a.c : null; }
  return null;
}
// 役で置いた人の役（{ role, c, i }。c・i はその役のメンバーと、メンバーの何番目の役か）
export function personRole(s, idx) {
  if (!s || !s.rid || s.cid || !idx || !idx.roleById) return null;
  const role = idx.roleById[s.rid];
  if (!role) return null;
  const a = idx.byRid[s.rid];
  return { role, c: a ? a.c : null, i: a ? a.i : -1 };
}
// 役の、図に出す文字（表記があれば表記、なければ役名）
export function roleShort(role, memberRole) {
  return (role && role.label) || (memberRole && memberRole.label) || (role && role.name) || '';
}

export function personNo(s, idx) {
  if (s.cid) { const c = idx && idx.byId[s.cid]; return c ? c.no : ''; }
  if ((s.no == null || s.no === '') && s.rid) { const c = personCast(s, idx); return c ? c.no : ''; }
  return s.no == null ? '' : String(s.no);
}

export function castLabel(c) {
  if (!c) return '';
  const r = roleText(c);
  return `${c.no} ${c.name}${r ? '（' + r + '）' : ''}`;
}

// 同じ人（同じメンバー、役者未定の同じ役）が図に2人以上いるか。[{ text: '3 もえ', n: 2 }]
export function duplicatePersons(shapes, idx) {
  const groups = new Map();
  for (const s of Object.values(shapes || {})) {
    if (!s || s.t !== 'person') continue;
    const c = personCast(s, idx);
    let key = null, text = '';
    if (c && c.id) { key = 'c' + c.id; text = `${c.no} ${c.name || ''}`.trim(); }
    else if (s.rid && idx && idx.roleById && idx.roleById[s.rid]) { const r = idx.roleById[s.rid]; key = 'r' + s.rid; text = r.name || r.label || '役'; }
    if (!key) continue;
    const g = groups.get(key) || { text, n: 0 };
    g.n++;
    groups.set(key, g);
  }
  return [...groups.values()].filter((g) => g.n > 1);
}

// 役の役者を替えたメンバー一覧を返す（前の役者からその役を外し、選んだ人の役に足す。cid が空なら未定に）
const normName2 = (v) => String(v || '').replace(/\s/g, '');
export const roleLinksTo = (role) => (r) => !!r && (r.rid === role.id || (!r.rid && !!normName2(r.name) && normName2(r.name) === normName2(role.name)));
export function castWithActor(cast, role, cid) {
  const hit = roleLinksTo(role);
  const withRoles = (c, roles) => { const n = { ...c, roles: roles.length ? roles : [{ name: '', label: '' }] }; delete n.role; delete n.label; return n; };
  return (cast || []).map((c) => {
    const rs = rolesOf(c);
    const had = rs.some(hit);
    if (c.id !== cid) return had ? withRoles(c, rs.filter((r) => !hit(r))) : c;
    if (had) return c;
    return withRoles(c, [...rs.filter((r) => normName2(r.name) || r.label), { name: role.name, label: role.label || '', rid: role.id }]);
  });
}
