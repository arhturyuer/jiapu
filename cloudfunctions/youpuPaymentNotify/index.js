const cloud = require('wx-server-sdk');
const crypto = require('crypto');
const protocol = require('./protocol');
const settlement = require('./membership-settlement');
const commerce = require('./commerce');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

function timingSafeEqual(left, right) {
  const a = Buffer.from(protocol.text(left)); const b = Buffer.from(protocol.text(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function applyDelivery(payload) {
  const eventId = 'deliver_' + crypto.createHash('sha256').update(payload.wxOrderId).digest('hex').slice(0, 40);
  return db.runTransaction(async function (transaction) {
    let seen = null;
    try { seen = (await transaction.collection('payment_events').doc(eventId).get()).data; } catch (error) { /* new event */ }
    if (seen && seen.status === 'applied') return { duplicate: true, orderId: payload.outTradeNo };
    const orderResult = await transaction.collection('payment_orders').doc(payload.outTradeNo).get();
    const order = orderResult.data;
    const deliveryState = protocol.assertDeliveryMatchesOrder(order, payload);
    if (deliveryState.duplicate) return { duplicate: true, orderId: payload.outTradeNo };
    await settlement.deliver(db, transaction, order, payload.wxOrderId, new Date());
    await transaction.collection('payment_events').doc(eventId).set({ data: {
      type: 'xpay_goods_deliver_notify', wxOrderId: payload.wxOrderId, orderId: order._id,
      scope: commerce.membershipScope(order), ...(order.familyId ? { familyId: order.familyId } : {}), status: 'applied', createdAt: db.serverDate()
    } });
    return { duplicate: false, orderId: order._id };
  });
}

async function applyRefund(payload) {
  const eventKey = payload.refundId || payload.wxOrderId;
  const eventId = 'refund_' + crypto.createHash('sha256').update(eventKey).digest('hex').slice(0, 40);
  let previewOrder = null;
  if (payload.outTradeNo) {
    try { previewOrder = (await db.collection('payment_orders').doc(payload.outTradeNo).get()).data; } catch (error) { /* fallback below */ }
  }
  if (!previewOrder) {
    const previewResult = await db.collection('payment_orders').where({ wxOrderId: payload.wxOrderId }).limit(1).get();
    previewOrder = previewResult.data && previewResult.data[0];
  }
  if (!previewOrder) throw new Error('order not found');
  const preview = await settlement.previewRefund(db, previewOrder);
  return db.runTransaction(async function (transaction) {
    let seen = null;
    try { seen = (await transaction.collection('payment_events').doc(eventId).get()).data; } catch (error) { /* new event */ }
    if (seen && seen.status === 'applied') return { duplicate: true, orderId: seen.orderId };
    const result = await transaction.collection('payment_orders').doc(previewOrder._id).get();
    const order = result.data;
    const refundState = protocol.assertRefundMatchesOrder(order, payload);
    if (refundState.duplicate) return { duplicate: true, orderId: order._id };
    await settlement.refund(db, transaction, order, preview, { refundId: payload.refundId }, unchanged => {
      if (!unchanged) throw new Error('membership changed; retry refund');
    });
    await transaction.collection('payment_events').doc(eventId).set({ data: {
      type: 'xpay_refund_notify', wxOrderId: payload.wxOrderId, refundId: payload.refundId,
      orderId: order._id, scope: commerce.membershipScope(order),
      ...(order.familyId ? { familyId: order.familyId } : {}), status: 'applied', createdAt: db.serverDate()
    } });
    return { duplicate: false, orderId: order._id };
  });
}

function isTrustedInternalInvocation(event) {
  const secret = protocol.text(process.env.VP_INTERNAL_NOTIFY_SECRET);
  return Boolean(secret && timingSafeEqual(protocol.text(event && event.internalSecret), secret));
}

exports.main = async function (event) {
  const request = event || {};
  try {
    const platformPush = protocol.isSupportedPaymentEvent(request);
    if (!platformPush && !isTrustedInternalInvocation(request)) throw new Error('untrusted payment notification');
    const payload = protocol.normalizePayload(request);
    if (payload.event === 'xpay_goods_deliver_notify') await applyDelivery(payload);
    else if (payload.event === 'xpay_refund_notify') await applyRefund(payload);
    else throw new Error('unsupported event');
    return protocol.successResponse();
  } catch (error) {
    console.error(JSON.stringify({ action: 'payment.notify', success: false, resultCode: error.code || 'NOTIFY_FAILED' }));
    return protocol.failureResponse();
  }
};
