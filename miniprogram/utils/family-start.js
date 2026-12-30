// Only the separate administrator action may supply a target family.
function startUrl(event) {
  const target = event && event.currentTarget;
  const mode = target && target.dataset && target.dataset.mode;
  if (mode === 'import') return '/pages/family-import/index';
  if (mode === 'manual') return '/pages/create-family/index?mode=manual';
  return '/pages/create-family/index';
}

module.exports = { startUrl: startUrl };
