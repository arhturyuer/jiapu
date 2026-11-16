function desiredIndex(item) {
  return {
    IndexName: item.name,
    MgoKeySchema: {
      MgoIndexKeys: item.fields.map(function (field) {
        return { Name: field.field, Direction: field.order === 'desc' ? '-1' : '1' };
      }),
      MgoIsUnique: Boolean(item.unique),
      MgoIsSparse: Boolean(item.sparse)
    }
  };
}

function sameIndex(actual, expected) {
  const expectedKeys = expected.fields.map(function (field) {
    return field.field + ':' + (field.order === 'desc' ? '-1' : '1');
  });
  const actualKeys = (actual.Keys || []).map(function (field) {
    return field.Name + ':' + field.Direction;
  });
  return JSON.stringify(actualKeys) === JSON.stringify(expectedKeys) && Boolean(actual.Unique) === Boolean(expected.unique);
}

export function syncIndexes({ envId, instanceId, entries, callApi, verifyOnly = false }) {
  let created = 0;
  let existing = 0;
  for (const [collectionName, indexes] of entries) {
    const base = { EnvId: envId, Tag: instanceId, TableName: collectionName };
    const before = callApi('DescribeTable', base);
    const byName = new Map((before.Indexes || []).map(function (item) { return [item.Name, item]; }));
    const missing = [];
    for (const item of indexes) {
      const current = byName.get(item.name);
      if (!current) {
        missing.push(item);
        continue;
      }
      if (!sameIndex(current, item)) throw new Error(collectionName + '.' + item.name + ' 与清单定义不一致');
      existing += 1;
    }
    if (missing.length) {
      if (verifyOnly) throw new Error(collectionName + ' 缺少索引');
      callApi('UpdateTable', Object.assign({}, base, { CreateIndexes: missing.map(desiredIndex) }));
      created += missing.length;
    }
    const after = missing.length ? callApi('DescribeTable', base) : before;
    const afterByName = new Map((after.Indexes || []).map(function (item) { return [item.Name, item]; }));
    for (const item of indexes) {
      const current = afterByName.get(item.name);
      if (!current || !sameIndex(current, item)) throw new Error(collectionName + '.' + item.name + ' 创建后校验失败');
    }
    console.log('已校验 ' + collectionName + '：' + indexes.length + ' 个索引');
  }

  return { created, existing };
}
