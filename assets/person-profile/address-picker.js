const countries = require('../../utils/person-countries');
function unpack(value) {
  const parts = (value || '').split(' / ');
  const selected = parts.length >= 4 && countries.includes(parts[0]);
  const region = selected ? parts.slice(1, 4).map(value => value === '—' ? '' : value) : ['', '', ''];
  return { country: selected ? parts[0] : countries[0], countryIndex: selected ? countries.indexOf(parts[0]) : 0, region, detail: selected ? parts.slice(4).join(' / ') : '', legacy: selected ? '' : value || '' };
}
Component({
  properties: {
    label: String, value: { type: String, value: '', observer: function (value) { this.setData(unpack(value)); } },
    limit: { type: Number, value: 100 }, disabled: Boolean, elder: Boolean
  },
  data: { countries, country: countries[0], countryIndex: 0, region: ['', '', ''], detail: '', legacy: '' },
  methods: {
    commit: function (patch) {
      if (this.data.disabled) return;
      const next = Object.assign({}, this.data, patch);
      this.setData(Object.assign({ legacy: '' }, patch));
      const value = [next.country].concat(next.region.map(value => value || '—'), next.detail || []).join(' / ');
      this.triggerEvent('change', { value });
    },
    countryChanged: function (event) { const country = countries[Number(event.detail.value)]; if (country) this.commit({ country, countryIndex: countries.indexOf(country), region: ['', '', ''], detail: '' }); },
    regionChanged: function (event) { this.commit({ region: event.detail.value.map(value => value === '暂不选择' ? '' : value) }); },
    inputRegion: function (event) { const region = this.data.region.slice(); region[Number(event.currentTarget.dataset.index)] = event.detail.value; this.commit({ region }); },
    inputDetail: function (event) { this.commit({ detail: event.detail.value }); },
    clear: function () { if (this.data.disabled) return; this.setData(unpack('')); this.triggerEvent('change', { value: '' }); }
  }
});
