// Shared optional person fields. birthPlace remains the legacy native place.
const DEFINITIONS = [
  ['courtesyName', '字', 40], ['artNames', '号', 40, true],
  ['genealogyName', '谱名', 40], ['aliases', '曾用名／别名', 40, true],
  ['generationCharacter', '个人字辈', 20], ['ancestralPlace', '祖籍地', 100],
  ['birthLocation', '出生地', 100], ['deathLocation', '离世地点', 100],
  ['burialPlace', '安葬地', 200], ['sourceNote', '资料来源说明', 500],
  ['sourceCitation', '来源出处', 500], ['currentResidence', '现居住地', 200],
  ['sourceDescription', '资料来源说明', 1200]
];
const KEYS = DEFINITIONS.map(item => item[0]);
const LABELS = Object.fromEntries(DEFINITIONS.map(item => [item[0], item[1]]));
function fail(field, message) {
  throw Object.assign(new Error(message), { code: 'INVALID_PERSON_PROFILE', field });
}
function clean(value, field, label, limit) {
  if (typeof value !== 'string') fail(field, label + '请填写文字');
  const text = value.trim();
  if (text.length > limit) fail(field, label + '最多' + limit + '字');
  return text;
}
function normalize(source, partial) {
  const result = {};
  for (const [key, label, limit, multiple] of DEFINITIONS) {
    if (source[key] === undefined && partial) continue;
    const value = source[key] === undefined ? (multiple ? [] : '') : source[key];
    if (multiple) {
      if (!Array.isArray(value) || value.length > 10) fail(key, label + '最多填写10项');
      const items = value.map(item => clean(item, key, label, limit)).filter(Boolean);
      if (new Set(items).size !== items.length) fail(key, label + '有重复内容，请合并');
      result[key] = items;
    } else result[key] = clean(value, key, label, limit);
  }
  return result;
}
function project(source) {
  const result = {};
  for (const [key, , , multiple] of DEFINITIONS) {
    result[key] = multiple ? (Array.isArray(source[key]) ? source[key].slice() : []) : (typeof source[key] === 'string' ? source[key] : '');
  }
  return result;
}
function assertState(source) {
  if (source.lifeStatus !== 'deceased' && (source.deathLocation || source.burialPlace)) fail('deathLocation', '仅已故人物可填写离世和安葬地点');
}
function sourceText(source) {
  return source.sourceDescription || [source.sourceNote, source.sourceCitation].filter(Boolean).join('\n\n');
}
function addressText(value) {
  const parts = String(value || '').split(' / ');
  return parts.length >= 4 ? parts.filter(part => part && part !== '—').join(' ') : value || '';
}
function texts(source) {
  return DEFINITIONS.flatMap(([key, , , multiple]) => multiple ? source[key] || [] : [source[key] || '']);
}
function rows(source, keys) {
  return keys.filter(key => Array.isArray(source[key]) ? source[key].length : source[key]).map(key => ({ key, label: LABELS[key], value: Array.isArray(source[key]) ? source[key].join('\n') : source[key] }));
}
module.exports = { DEFINITIONS, KEYS, LABELS, normalize, project, texts, rows, assertState, sourceText, addressText };
