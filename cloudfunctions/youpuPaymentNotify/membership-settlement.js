const crypto = require('crypto');
const commerce = require('./commerce');

async function read(scope, collection, id) {
  if (!id) throw new Error('membership owner missing');
  try {
    return (await scope.collection(collection).doc(id).get()).data || null;
  } catch (error) {
    if (/document.*(?:does not exist|not found)/i.test(String(error.errMsg || error.message))) return null;
    throw error;
  }
}

function targetFor(order) {
  if (commerce.membershipScope(order) === 'family') {
    return { collection: 'families', id: order.familyId, personal: false };
  }
  const id = order.payerAnonymizedAt ? order.payerAnalyticsId : order.payerUserId;
  return { collection: 'users', id, personal: true };
}

function grantOwner(userId) {
  return crypto.createHash('sha256').update('personal-membership:' + userId).digest('hex');
}

function grantScope(target) {
  return target.personal ? { scope: 'personal', accountKey: grantOwner(target.id) } : { scope: 'family', familyId: target.id };
}

function writable(target, record) {
  if (!record && !target.personal) throw new Error('family unavailable');
  if (record && record.status === 'deleted' && !target.personal) throw new Error('family unavailable');
  return Boolean(record && record.status !== 'deleted');
}

function revision(target, record) {
  return Number(record && record[target.personal ? 'personalProRevision' : 'proRevision'] || 0);
}

function entitlement(target, record) {
  return target.personal ? commerce.entitlementFromUser(record) : commerce.entitlementFromFamily(record);
}

async function writeEntitlement(db, transaction, target, value) {
  const [lifetime, expires, version, updated] = target.personal
    ? ['personalProLifetime', 'personalProExpiresAt', 'personalProRevision', 'personalProUpdatedAt']
    : ['proLifetime', 'proExpiresAt', 'proRevision', 'proUpdatedAt'];
  await transaction.collection(target.collection).doc(target.id).update({ data: {
    [lifetime]: value.lifetime,
    [expires]: value.lifetime || !value.expiresAt ? db.command.remove() : value.expiresAt,
    [version]: db.command.inc(1),
    [updated]: db.serverDate(),
    ...(!target.personal ? { updatedAt: db.serverDate() } : {})
  } });
}

async function deliver(db, transaction, order, wxOrderId, paidAt) {
  const target = targetFor(order);
  const record = await read(transaction, target.collection, target.id);
  const canWrite = writable(target, record);
  const current = entitlement(target, record);
  const period = commerce.grantPeriod(current, order, paidAt);
  await transaction.collection('membership_grants').doc('grant_' + order._id).set({ data: {
    ...grantScope(target), orderId: order._id, productId: order.productId, recordType: 'payment',
    durationDays: Number(order.durationDays) || 0, lifetime: Boolean(order.lifetime),
    ...period, paidAt, status: 'active', createdAt: db.serverDate(), updatedAt: db.serverDate()
  } });
  if (canWrite) await writeEntitlement(db, transaction, target, {
    lifetime: current.lifetime || Boolean(order.lifetime), expiresAt: period.endsAt
  });
  await transaction.collection('payment_orders').doc(order._id).update({ data: {
    status: 'fulfilled', wxOrderId, paidAt, closeReason: db.command.remove(), closedAt: db.command.remove(),
    fulfilledAt: db.serverDate(), updatedAt: db.serverDate()
  } });
}

async function previewRefund(db, order) {
  const target = targetFor(order);
  const record = await read(db, target.collection, target.id);
  const { scope, ...owner } = grantScope(target);
  if (target.personal) owner.scope = scope;
  const grants = [];
  for (;;) {
    const result = await db.collection('membership_grants').where({ ...owner, status: 'active' })
      .orderBy('_id', 'asc').skip(grants.length).limit(100).get();
    const rows = result.data || [];
    grants.push(...rows);
    if (grants.length > 50000) throw new Error('membership grant limit exceeded');
    if (rows.length < 100) return { target, version: revision(target, record), grants };
  }
}

async function refund(db, transaction, order, preview, extra, requireUnchanged) {
  const target = targetFor(order);
  const record = await read(transaction, target.collection, target.id);
  const canWrite = writable(target, record);
  requireUnchanged(target.id === preview.target.id && revision(target, record) === preview.version);
  const grantId = 'grant_' + order._id;
  const value = commerce.recomputeEntitlement(preview.grants.filter(item => item._id !== grantId));
  await transaction.collection('membership_grants').doc(grantId).update({ data: {
    status: 'refunded', refundedAt: db.serverDate(), updatedAt: db.serverDate()
  } });
  if (canWrite) await writeEntitlement(db, transaction, target, value);
  await transaction.collection('payment_orders').doc(order._id).update({ data: {
    status: 'refunded', ...extra, refundedAt: db.serverDate(), updatedAt: db.serverDate()
  } });
  return value;
}

module.exports = { deliver, previewRefund, refund, grantOwner, writeEntitlement };
