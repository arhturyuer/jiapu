const test = require('node:test');
const assert = require('node:assert/strict');
const countries = require('../miniprogram/utils/person-countries');
function fixture(value = '') {
  let definition; const previous = global.Component;
  global.Component = value => definition = value;
  const filename = require.resolve('../miniprogram/components/person-address-picker/index'); delete require.cache[filename]; require(filename); global.Component = previous;
  const events = [], component = { ...definition.methods, data: { ...structuredClone(definition.data), value, disabled: false },
    setData(patch) { Object.assign(this.data, patch); }, triggerEvent(type, event) { events.push(event.value); } };
  definition.properties.value.observer.call(component, value);
  return { component, events, reload(value) { definition.properties.value.observer.call(component, value); } };
}
test('旧地点不猜测行政区，国内省市区及详细地址可保存并重新编辑', () => {
  const { component, events, reload } = fixture('湖广旧地原文');
  assert.equal(component.data.legacy, '湖广旧地原文'); assert.equal(events.length, 0);
  component.regionChanged({ detail: { value: ['浙江省', '杭州市', '西湖区'] } });
  component.inputDetail({ detail: { value: '虚构村 / 第三组' } });
  const encoded = events.at(-1); reload(encoded);
  assert.deepEqual(component.data.region, ['浙江省', '杭州市', '西湖区']); assert.equal(component.data.detail, '虚构村 / 第三组'); assert.equal(component.data.legacy, '');
});
test('选择国家清理原地区，海外地区可逐项填写，不伪造联动', () => {
  assert.equal(countries.length, 249);
  const { component, events, reload } = fixture('中国 / 浙江省 / 杭州市 / 西湖区 / 旧地址');
  component.countryChanged({ detail: { value: countries.indexOf('加拿大') } });
  assert.equal(component.data.country, '加拿大'); assert.deepEqual(component.data.region, ['', '', '']);
  component.inputRegion({ currentTarget: { dataset: { index: 0 } }, detail: { value: 'Ontario' } });
  component.inputRegion({ currentTarget: { dataset: { index: 1 } }, detail: { value: 'Toronto' } });
  reload(events.at(-1)); assert.deepEqual(component.data.region, ['Ontario', 'Toronto', '']);
});
test('无地区、清空和禁用时不意外修改旧记录', () => {
  const { component, events } = fixture('原文');
  component.data.disabled = true; component.inputDetail({ detail: { value: '不得写入' } }); assert.equal(events.length, 0);
  component.data.disabled = false; component.regionChanged({ detail: { value: ['浙江省', '暂不选择', '暂不选择'] } });
  assert.ok(events.at(-1).includes(' / — / —')); component.clear(); assert.equal(events.at(-1), '');
});
