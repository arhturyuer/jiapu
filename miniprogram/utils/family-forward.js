const api = require('./api');
const cards = require('./share-card');
const invitations = require('./share-invite');

const pendingInvitations = new Map();

function ownerId(app) {
  return (app.globalData && app.globalData.user || {})._id || '';
}

function slotFor(person) {
  return person ? 'personForward' : 'familyForward';
}

function prepare(page, app, canvasId, person) {
  const family = page.data.currentFamily;
  const accountId = ownerId(app);
  if (!family || !accountId) return;
  const slot = slotFor(person);
  const personId = person ? person._id : '';
  const viewMode = person ? 'perspective' : 'full';
  const options = {
    kind: person ? 'family_perspective' : 'family_full',
    familyName: family.name,
    personCount: family.personCount,
    personName: person && person.name,
    inviterName: (app.globalData.user || {}).nickName || '一位家人',
    role: 'viewer'
  };
  const context = {
    ownerId: accountId, familyId: family._id, role: 'viewer', viewMode, viewPersonId: personId,
    fingerprint: cards.fingerprint(options)
  };
  const key = invitations.cacheKey(context);
  const cached = invitations.get(context);
  const current = page.data[slot];
  if (!cached && current && current.key === key && current.status === 'loading') return;
  const state = { key, accountId, familyId: family._id, personId, status: cached ? 'ready' : 'loading', card: cached || null };
  page.setData({ [slot]: state });
  if (cached) return;

  function currentRequest() {
    return !page._unloaded && ownerId(app) === accountId &&
      page.data.currentFamily && page.data.currentFamily._id === family._id &&
      page.data[slot] && page.data[slot].key === key &&
      (!person || (page.data.selectedPerson && page.data.selectedPerson._id === personId));
  }
  let pending = pendingInvitations.get(key);
  if (!pending) {
    pending = api.call('invite.create', { familyId: family._id, role: 'viewer', viewMode, viewPersonId: personId })
      .then(function (data) {
        app.invalidateInvites(family._id);
        return data;
      }).finally(function () { pendingInvitations.delete(key); });
    pendingInvitations.set(key, pending);
  }
  return pending.then(function (data) {
    const cardOptions = Object.assign({}, options, {
      familyName: data.familyName,
      personName: data.viewPersonName,
      path: '/pages/invite/index?token=' + encodeURIComponent(data.token)
    });
    const fallback = Object.assign(cards.create(cardOptions), { invitationId: data.invitationId });
    if (ownerId(app) === accountId) invitations.set(context, fallback, data.expiresAt);
    function showCard(card) {
      if (currentRequest()) page.setData({ [slot]: Object.assign({}, state, { status: 'ready', card }) });
    }
    showCard(fallback);
    const render = (page._forwardRender || Promise.resolve()).then(function () {
      if (currentRequest()) return cards.createAndRender(page, canvasId, cardOptions);
    });
    page._forwardRender = render.catch(function () {});
    return render.then(function (card) {
      const latest = invitations.get(context);
      if (!card || ownerId(app) !== accountId || !latest || latest.invitationId !== data.invitationId) return;
      card.invitationId = data.invitationId;
      invitations.set(context, card, data.expiresAt);
      showCard(card);
    }).catch(function () { /* The ready fallback card remains usable. */ });
  }).catch(function () {
    if (currentRequest()) page.setData({ [slot]: Object.assign({}, state, { status: 'error' }) });
  });
}

function forward(page, app, event) {
  const dataset = event && event.from === 'button' && event.target && event.target.dataset;
  if (!dataset || !['full', 'perspective'].includes(dataset.forwardView)) return null;
  const person = dataset.forwardView === 'perspective' ? page.data.selectedPerson : null;
  const state = page.data[slotFor(person)];
  const family = page.data.currentFamily;
  if (!family || !state || state.status !== 'ready' || state.familyId !== family._id ||
      (dataset.forwardView === 'perspective' && (!person || state.personId !== person._id))) return null;
  const accountId = ownerId(app);
  if (!accountId || state.accountId !== accountId) return null;
  const card = state.card;
  const isAdmin = page.data.currentRole === 'admin';
  api.call('share.record', { stage: 'prepared', invitationId: card.invitationId }).catch(function () {});
  return {
    title: card.title,
    path: card.path,
    imageUrl: card.imageUrl,
    success: function () {
      if (ownerId(app) !== accountId) return;
      api.call('share.record', { stage: 'sent', invitationId: card.invitationId }).catch(function () {});
      if (isAdmin) api.call('family.markOnboardingShared', { familyId: family._id, invitationId: card.invitationId }).then(function () {
        app.invalidateFamilyData(family._id);
      }).catch(function () {});
    }
  };
}

module.exports = { prepare, forward };
