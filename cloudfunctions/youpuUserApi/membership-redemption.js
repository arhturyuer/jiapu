const records = require('./membership-records');
const settlement = require('./membership-settlement');

function createService(deps) {
  const { db, assert, commerce, getOpenid, requireActiveUser, requireMembership, ACTIVE_ROLES, mutate, maybeGet } = deps;
  async function list(event) {
    const openid = getOpenid(); const user = await requireActiveUser(openid);
    if (commerce.membershipScope(event) === 'personal') {
      return records.listRecords(db, assert, { ...event, familyId: '' }, { actorId: user._id, paidOnly: true });
    }
    assert(typeof event.familyId === 'string' && event.familyId.length <= 80, 'INVALID_INPUT', '请选择家谱');
    await requireMembership(event.familyId, ACTIVE_ROLES, db, openid, { allowArchived: true });
    return records.listRecords(db, assert, event, { actorId: user._id, paidOnly: true });
  }
  async function redeem(event) {
    const openid = getOpenid(); const user = await requireActiveUser(openid);
    const normalized = records.normalizeCode(event.code);
    assert(typeof event.code === 'string' && event.code.length <= 100 && records.validCode(normalized), 'REDEMPTION_CODE_INVALID', '兑换码无效，请检查后重试');
    const scope = commerce.membershipScope(event);
    assert(event.scope === undefined || event.scope === scope, 'INVALID_INPUT', '会员类型无效');
    const personal = scope === 'personal';
    if (personal) {
      assert(!event.familyId, 'INVALID_INPUT', '个人会员无需选择家谱');
    } else {
      assert(typeof event.familyId === 'string' && event.familyId && event.familyId.length <= 80, 'INVALID_INPUT', '请选择家谱');
      await requireMembership(event.familyId, ACTIVE_ROLES, db, openid);
    }
    const id = records.codeId(normalized);
    const fingerprint = records.digest((personal ? 'personal:' + user._id : event.familyId) + ':' + id);
    const result = await mutate('membership.redeem', event, openid, async function (transaction) {
      const family = personal ? null : (await requireMembership(event.familyId, ACTIVE_ROLES, transaction, openid)).family;
      const code = await maybeGet(transaction, 'membership_codes', id);
      assert(code, 'REDEMPTION_CODE_INVALID', '兑换码无效，请检查后重试');
      const recordId = 'redeem_' + id;
      if (code.status === 'redeemed' && code.redeemedBy === user._id
          && (personal ? code.redeemedScope === 'personal' : code.redeemedFamilyId === event.familyId)) {
        const prior = await maybeGet(transaction, 'membership_redemptions', recordId);
        assert(prior, 'REDEMPTION_RECORD_UNAVAILABLE', '兑换记录暂不可读取，请联系客服');
        return { record: records.publicRecord(prior, 'redemption'), fingerprint, alreadyRedeemed: true };
      }
      commerce.assertCheckout(scope, commerce.checkoutMode(process.env, deps.sharedTest), assert);
      assert(personal || code.scope !== 'personal', 'MEMBERSHIP_UPDATE_REQUIRED', '请更新小程序后兑换家谱会员');
      const now = new Date(); const state = records.codeStatus(code, now);
      assert(state !== 'redeemed', 'REDEMPTION_CODE_USED', '兑换码已被使用');
      assert(state !== 'revoked', 'REDEMPTION_CODE_REVOKED', '兑换码已作废');
      assert(state !== 'expired', 'REDEMPTION_CODE_EXPIRED', '兑换码已过期');
      assert(state === 'unused', 'REDEMPTION_CODE_INVALID', '兑换码不可使用');
      const actor = personal ? await maybeGet(transaction, 'users', user._id) : null;
      if (personal) assert(actor && actor.status === 'active', 'ACCOUNT_UNAVAILABLE', '账户当前不可用');
      const membership = personal ? commerce.entitlementFromUser(actor, now) : commerce.entitlementFromFamily(family, now);
      assert(!membership.active, 'REDEMPTION_MEMBERSHIP_ACTIVE', personal ? '个人会员到期后才可兑换' : '仅免费或会员已到期的家谱可以兑换');
      const { startsAt, endsAt } = commerce.grantPeriod(membership, code, now);
      const row = {
        scope, ...(family ? { familyId: event.familyId, familyName: family.name || '' } : {}),
        redeemedBy: user._id, codeId: id, batchId: code.batchId, maskedCode: '****-****-****-' + code.codeSuffix,
        productId: code.productId, productName: commerce.scopedProduct({ name: code.productName || '' }, scope).name,
        durationDays: code.durationDays, lifetime: code.lifetime, redeemedAt: now, createdAt: now, startsAt, endsAt
      };
      await transaction.collection('membership_codes').doc(id).update({ data: {
        status: 'redeemed', redeemedBy: user._id, redeemedScope: scope,
        ...(family ? { redeemedFamilyId: event.familyId } : {}),
        redeemedAt: now, updatedAt: db.serverDate()
      } });
      await transaction.collection('membership_redemptions').doc(recordId).set({ data: row });
      await transaction.collection('membership_grants').doc('grant_' + recordId).set({ data: {
        scope, ...(family ? { familyId: event.familyId } : { accountKey: settlement.grantOwner(user._id) }),
        orderId: recordId, recordType: 'redemption', redemptionId: recordId,
        productId: code.productId, durationDays: code.durationDays, lifetime: code.lifetime,
        startsAt, endsAt, paidAt: now, status: 'active', createdAt: now, updatedAt: now
      } });
      await settlement.writeEntitlement(db, transaction, {
        personal, collection: personal ? 'users' : 'families', id: personal ? user._id : event.familyId
      }, { lifetime: code.lifetime, expiresAt: endsAt });
      return { record: records.publicRecord(Object.assign({ _id: recordId }, row), 'redemption'), fingerprint, alreadyRedeemed: false };
    });
    assert(result.fingerprint === fingerprint, 'REQUEST_MISMATCH', '原兑换请求与当前输入不一致，请重新提交');
    return { record: result.record, alreadyRedeemed: result.alreadyRedeemed };
  }
  return { redeem, list };
}
module.exports = { createService };
