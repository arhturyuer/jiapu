const { createHash } = require('node:crypto');
const { sanitizeDate } = require('./family-import-graph');

// Suggestions never associate two people. A decision applies only to the evidence reviewed.
function reviewDraft(draft, members = [], relations = []) {
  const blocked = {};
  const notes = {};
  const decisions = {};
  const people = draft.people.filter(row => !row.discarded);
  const rows = new Map(people.map(row => [row.id, row]));
  const existing = new Map(members.map(person => [person._id, person]));
  const local = id => 'draft:' + id;
  const origins = new Map(people.filter(row => row.personId && !row.aliasId && !row.matchId).map(row => [row.personId, local(row.id)]));
  const peers = new Map();
  const neighbors = new Map();
  const direct = new Map();
  const names = new Map();
  function add(id, fields) {
    const name = fields?.name?.trim();
    if (!name) return;
    names.set(id, name);
    if (!peers.has(name)) peers.set(name, []);
    peers.get(name).push({ id, year: fields.birthDate?.match(/^\d{4}/)?.[0] });
  }
  // Use one identity for already imported people, even after a new batch has been written.
  const identity = row => row?.personId || row?.matchId || (row && local(row.id));
  const root = row => identity(row?.aliasId ? rows.get(row.aliasId) : row);
  for (const person of members) add(person._id, person);
  for (const row of people) if (!row.aliasId && !row.matchId && !row.personId) add(local(row.id), row.fields);
  function edge(a, b, type) {
    if (!names.has(a) || !names.has(b)) return;
    for (const [id, other, role] of [[a, b, '子女'], [b, a, '父母']]) {
      if (!neighbors.has(id)) neighbors.set(id, new Set());
      neighbors.get(id).add((type === 'spouse' ? '配偶' : role) + ':' + names.get(other));
      if (names.get(id) === names.get(other)) direct.set(id, type === 'spouse' ? '夫妻同名' : '父母与子女同名');
    }
  }
  for (const link of relations) edge(link.fromPersonId, link.toPersonId, link.type);
  const links = draft.links.filter(row => !row.discarded && !row.submitted);
  for (const link of links) edge(root(rows.get(link.from)), root(rows.get(link.to)), link.type);
  for (const row of people) {
    if (row.personId) continue;
    const { id, fields } = row;
    const target = rows.get(row.aliasId);
    if (row.aliasId && (!target || target.aliasId || target === row)) blocked[id] = '请重新选择同一人';
    else if (row.matchId && !existing.has(row.matchId)) blocked[id] = '关联成员已不可用';
    else if (!row.aliasId && !row.matchId) {
      if (!fields.name?.trim()) blocked[id] = '缺少姓名';
      else if (!['male', 'female'].includes(fields.gender)) blocked[id] = '待补性别';
      const keyId = local(id);
      const others = (peers.get(names.get(keyId)) || []).filter(other => other.id !== keyId);
      const year = fields.birthDate?.match(/^\d{4}/)?.[0];
      let reason = direct.get(keyId);
      if (!reason && year && others.some(other => other.year === year)) reason = '姓名和出生年份相同';
      if (!reason && others.some(other => Array.from(neighbors.get(other.id) || []).some(key => neighbors.get(keyId)?.has(key)))) {
        reason = '姓名和亲属信息相同';
      }
      if (reason) {
        const key = createHash('sha256').update(JSON.stringify([fields.name, year, reason,
          others.map(other => origins.get(other.id) || other.id).sort(), Array.from(neighbors.get(keyId) || []).sort()])).digest('hex').slice(0, 20);
        decisions[id] = key;
        if (row.reviewKey !== key) {
          notes[id] = reason + '，请对照原件';
          blocked[id] = blocked[id] || reason;
        }
      } else if (others.length) notes[id] = '有同名成员，请留意';
    }
    try { sanitizeDate({ birthDate: fields.birthDate }); }
    catch { blocked[id] = '出生日期有误'; }
  }
  for (const row of people) {
    if (!row.personId && row.aliasId && blocked[row.aliasId]) blocked[row.id] = '请先核对对应人物';
  }
  for (const link of links) {
    const from = rows.get(link.from);
    const to = rows.get(link.to);
    if (!from || !to) blocked[link.id] = '请补齐关系两端';
    else if (root(from) === root(to)) blocked[link.id] = '两端为同一人，请检查关联';
    else if (blocked[from.id] || blocked[to.id]) blocked[link.id] = '请先核对关联人物';
  }
  return { blocked, notes, decisions };
}

// Row order is fixed during an uninterrupted run. Any other mutation changes version.
function runProgress(draft, event, selected, review, personsAdded, relationsAdded, assert) {
  const rows = [...draft.people, ...draft.links];
  const { id, ids } = event.run;
  assert(typeof id === 'string' && /^[a-z0-9]{8,50}$/.test(id), 'IMPORT_CHANGED', '请重新确认保存范围');
  let run = draft.run;
  if (Array.isArray(ids)) {
    const scope = new Set(ids);
    const indices = [];
    rows.forEach((row, i) => {
      if (scope.has(row.id) && row.confirmed && !row.discarded && !row.personId && !row.submitted && !review.blocked[row.id]) indices.push(i);
    });
    assert(indices.length === ids.length && ids.length, 'IMPORT_CHANGED', '请重新核对本次保存范围');
    run = { id, indices, total: ids.length, persons: 0, relations: 0, version: draft.version };
  }
  assert(run?.id === id && run.version === draft.version, 'IMPORT_CHANGED', '请重新核对本次保存范围');
  const batch = new Set([...selected.people, ...selected.links].map(row => row.id));
  const indices = run.indices.filter(i => !batch.has(rows[i].id));
  assert(run.indices.length - indices.length === batch.size && !Array.from(batch).some(key => review.blocked[key]),
    'IMPORT_CHANGED', '选择范围或待核资料发生变化');
  return { ...run, version: draft.version + 1, indices, persons: run.persons + personsAdded, relations: run.relations + relationsAdded };
}

module.exports = { reviewDraft, runProgress };
