const format = require('./format');

function fromFamily(family, effectiveMembership) {
  const membership = effectiveMembership || family && family.membership || {};
  if (!membership.active) {
    return {
      active: false,
      tierText: '免费版',
      detailText: '开通家谱会员'
    };
  }
  if (membership.lifetime) {
    return {
      active: true,
      tierText: '家谱会员',
      detailText: '永久有效'
    };
  }
  const expiresText = format.dateText(membership.expiresAt);
  return {
    active: true,
    tierText: '家谱会员',
    detailText: expiresText ? ('有效至 ' + expiresText) : '会员有效'
  };
}

module.exports = { fromFamily: fromFamily };
