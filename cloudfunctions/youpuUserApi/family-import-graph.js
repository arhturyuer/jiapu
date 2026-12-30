const { reachesTarget, canonicalPair } = require('./domain');
const { fields, text, importError } = require('./family-import-parser');

function cleanFields(input = {}) {
  const limits = { name: 30, gender: 6, birthDate: 10, genealogyName: 40, generationCharacter: 20, bio: 500 };
  return Object.fromEntries(fields.map(field => [field, text(input[field], limits[field])]));
}

function blank(person, field) {
  if (field === 'birthDate') return !person.birthDate && !person.birthDateInfo;
  if (field === 'gender') return !person.gender || person.gender === 'unknown';
  return !person[field];
}

function fillBlanks(current, input, normalize, assert) {
  const patch = {};
  const conflicts = [];
  const normalized = normalize(input);
  for (const field of fields) {
    if (!input[field]) continue;
    const value = normalized[field];
    assert(value && value !== 'unknown', 'IMPORT_INVALID_PERSON', '请检查待提交的成员资料');
    if (blank(current, field)) patch[field] = value;
    else if (String(current[field] || '') !== value) conflicts.push(field);
  }
  if (patch.birthDate) Object.assign(patch, normalize({ birthDate: patch.birthDate }));
  return { patch, conflicts };
}

function connected(starts, ids, links) {
  if (!ids.size) return true;
  const neighbors = new Map();
  for (const { fromPersonId: from, toPersonId: to } of links) {
    if (!neighbors.has(from)) neighbors.set(from, []);
    if (!neighbors.has(to)) neighbors.set(to, []);
    neighbors.get(from).push(to);
    neighbors.get(to).push(from);
  }
  const visited = new Set(starts);
  const queue = [...visited];
  for (let i = 0; i < queue.length; i++) {
    for (const next of neighbors.get(queue[i]) || []) if (!visited.has(next)) {
      visited.add(next);
      queue.push(next);
    }
  }
  return [...ids].every(id => visited.has(id));
}

function planRelations(personRows, linkRows, existing, existingPersonIds, assert) {
  const selected = new Map(personRows.map(person => [person.id, person.personId]));
  const pending = [];
  const relations = existing.slice();
  const keys = new Set();
  for (const relation of relations) {
    const [from, to] = canonicalPair(relation.type, relation.fromPersonId, relation.toPersonId);
    keys.add([relation.type, from, to].join(':'));
  }
  const endpoint = id => selected.get(id) || (existingPersonIds.has(id) ? id : '');
  for (const link of linkRows) {
    const [from, to] = canonicalPair(link.type, endpoint(link.from), endpoint(link.to));
    assert(from && to, 'IMPORT_RELATION_UNRESOLVED', '有关系的成员尚未确认，请一并提交或留在草稿', { rowId: link.id });
    assert(from !== to, 'INVALID_RELATION', '成员不能和自己建立关系', { rowId: link.id });
    const key = [link.type, from, to].join(':');
    if (keys.has(key)) continue;
    assert(link.type !== 'parent_child' || !reachesTarget(to, from, relations), 'RELATION_CYCLE', '亲子关系出现循环，请校对后重试', { rowId: link.id });
    const edge = { type: link.type, fromPersonId: from, toPersonId: to, status: 'active' };
    keys.add(key);
    relations.push(edge);
    pending.push(edge);
  }
  const newIds = new Set(personRows.filter(person => person.isNew).map(person => person.personId));
  if (newIds.size) {
    const starts = existingPersonIds.size ? [...existingPersonIds] : [newIds.values().next().value];
    assert(connected(starts, newIds, relations), 'IMPORT_DISCONNECTED', '请先为待提交的成员接上亲属关系，其余分支可留在草稿');
  }
  return pending;
}

function sanitizeDate(fields) {
  if (!fields.birthDate) return fields;
  const value = fields.birthDate.replace(/[/.]/g, '-').replace(/年$/, '');
  const match = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(value);
  if (!match) throw importError('INVALID_PERSON_DATE', '出生日期请填写年份、年月或年月日');
  const [, year, month, day] = match;
  const y = Number(year);
  const m = Number(month || 1);
  const d = Number(day || 1);
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  if (y < 1 || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    throw importError('INVALID_PERSON_DATE', '出生日期不正确');
  }
  fields.birthDate = [year, month && month.padStart(2, '0'), day && day.padStart(2, '0')].filter(Boolean).join('-');
  return fields;
}

module.exports = { blank, cleanFields, fillBlanks, planRelations, sanitizeDate };
