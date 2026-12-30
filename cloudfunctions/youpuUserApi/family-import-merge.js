const { fields } = require('./family-import-parser');
const { cleanFields, sanitizeDate, blank } = require('./family-import-graph');

function checkedFields(row, assert) {
  try {
    return sanitizeDate(cleanFields(row.fields));
  } catch (error) {
    assert(false, 'INVALID_PERSON_DATE', '请检查出生日期', { rowId: row.id });
  }
}

// Only rows explicitly chosen for this batch may contribute new values.
// Older rows supply evidence for a conflict, never a silent re-import.
function groupPeople(draft, selected, existing, personId, assert) {
  const planned = [];
  const linked = new Map();
  for (const row of draft.people) {
    if (row.personId && existing.has(row.personId)) linked.set(row.id, row.personId);
  }
  for (const row of selected.filter(item => !item.aliasId)) {
    assert(!row.matchId || existing.has(row.matchId), 'IMPORT_PERSON_NOT_FOUND', '对应人物已不可用', { rowId: row.id });
    const id = row.matchId || personId();
    linked.set(row.id, id);
    planned.push({ id: row.id, personId: id, isNew: !row.matchId, values: checkedFields(row, assert) });
  }
  for (const row of selected.filter(item => item.aliasId)) {
    const id = linked.get(row.aliasId);
    assert(id && !row.matchId, 'IMPORT_ALIAS_UNCONFIRMED', '请一并确认对应的人物', { rowId: row.id });
    planned.push({ id: row.id, personId: id, isNew: false, values: checkedFields(row, assert) });
  }
  const groups = new Map();
  const pendingFields = (draft.pendingFields || []).slice();
  const conflicts = [];
  for (const row of planned) {
    if (!groups.has(row.personId)) groups.set(row.personId, []);
    groups.get(row.personId).push(row);
  }
  const writes = [];
  for (const [id, rows] of groups) {
    const current = existing.get(id);
    const input = cleanFields();
    const changed = [];
    const previous = draft.people.filter(row => row.personId === id);
    for (const field of fields) {
      const sources = rows.filter(row => row.values[field]);
      if (!sources.length) continue;
      const values = new Set(sources.map(row => row.values[field]));
      const value = sources[0].values[field];
      const index = pendingFields.findIndex(item => item.personId === id && item.field === field);
      if (index < 0 && values.size === 1 && (!current || blank(current, field) || current[field] === value)) {
        input[field] = value;
        continue;
      }
      assert(current || !['name', 'gender'].includes(field), 'IMPORT_IDENTITY_CONFLICT',
        '新成员的姓名或性别不一致，请先校对', { rowId: sources[0].id });
      const rowIds = [...previous.filter(row => row.fields[field]), ...sources].map(row => row.id);
      const item = { id: id + ':' + field, personId: id, field, rowIds };
      if (index < 0) pendingFields.push(item);
      else pendingFields[index] = item;
      changed.push(field);
    }
    if (current) input.name = current.name;
    else {
      assert(input.name, 'PERSON_NAME_REQUIRED', '请填写姓名', { rowId: rows[0].id });
      assert(['male', 'female'].includes(input.gender), 'IMPORT_PERSON_GENDER', '请补齐性别', { rowId: rows[0].id });
    }
    if (changed.length) conflicts.push({ id: rows[0].id, fields: changed });
    writes.push({ personId: id, isNew: !current, input });
  }
  return { planned, writes, pendingFields, conflicts };
}

module.exports = { groupPeople, checkedFields };
