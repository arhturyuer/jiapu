const PRODUCTION_ENV_ID = 'cloud1-d5gs5yj4l283d9c6d';
const MIGRATABLE_STATUSES = ['active', 'archived', 'frozen'];

function orderedAdmins(family, rows) {
  function joinedAt(row) {
    const time = row.joinedAt && new Date(row.joinedAt).getTime();
    return Number.isFinite(time) ? time : Infinity;
  }
  return rows.filter(row => row.status === 'active' && row.role === 'admin' && row.userId)
    .sort((left, right) => {
      const creatorOrder = Number(right.userId === family.creatorId) - Number(left.userId === family.creatorId);
      return creatorOrder || joinedAt(left) - joinedAt(right) || left._id.localeCompare(right._id);
    });
}

async function read(scope, name, id) {
  try {
    return (await scope.collection(name).doc(id).get()).data || null;
  } catch (error) {
    if (/document with _id [^\s]+ does not exist/.test(String(error.errMsg || error.message))) return null;
    throw error;
  }
}

function createService(db) {
  async function adminRows(familyId) {
    const rows = [];
    let cursor = '';
    while (true) {
      const where = { familyId, status: 'active' };
      if (cursor) where._id = db.command.gt(cursor);
      const page = (await db.collection('family_memberships').where(where).orderBy('_id', 'asc').limit(50).get()).data || [];
      rows.push(...page.filter(row => row.role === 'admin'));
      if (page.length < 50) return rows;
      cursor = page[page.length - 1]._id;
    }
  }

  async function firstOwner(scope, family, candidates) {
    for (const candidate of orderedAdmins(family, candidates)) {
      const membership = scope === db ? candidate : await read(scope, 'family_memberships', candidate._id);
      if (!membership || membership.familyId !== family._id || membership.status !== 'active' || membership.role !== 'admin') continue;
      const account = await read(scope, 'users', membership.userId);
      if (account && account.status === 'active') return membership.userId;
    }
    return '';
  }

  async function assign(family, dryRun) {
    if (family.ownerUserId) return family.ownerUserId;
    const candidates = await adminRows(family._id);
    const candidateId = await firstOwner(db, family, candidates);
    if (dryRun) return candidateId;
    return db.runTransaction(async tx => {
      const current = await read(tx, 'families', family._id);
      if (!current || !MIGRATABLE_STATUSES.includes(current.status)) return '';
      if (current.ownerUserId) return current.ownerUserId;
      // The compatibility API has already stopped creating additional admins.
      // Recheck the selected record in the transaction without imposing a
      // transaction-size limit on how many admins the old family can have.
      const ownerUserId = await firstOwner(tx, current, candidates.filter(row => row.userId === candidateId));
      if (candidateId && !ownerUserId) throw new Error('管理者账户或家谱身份已变化，请重跑此批');
      if (current.ownerUserId !== ownerUserId || current.adminCount !== Number(Boolean(ownerUserId))) {
        await tx.collection('families').doc(family._id).update({
          data: { ownerUserId, adminCount: Number(Boolean(ownerUserId)), updatedAt: db.serverDate() }
        });
      }
      return ownerUserId;
    });
  }

  async function downgradeOthers(familyId) {
    let cursor = '';
    let count = 0;
    while (true) {
      const where = { familyId, status: 'active' };
      if (cursor) where._id = db.command.gt(cursor);
      const page = (await db.collection('family_memberships').where(where).orderBy('_id', 'asc').limit(50).get()).data || [];
      for (const snapshot of page.filter(row => ['admin', 'member'].includes(row.role))) {
        const changed = await db.runTransaction(async tx => {
          const family = await read(tx, 'families', familyId);
          const membership = await read(tx, 'family_memberships', snapshot._id);
          if (!family || !family.ownerUserId || !membership || membership.status !== 'active' ||
              membership.userId === family.ownerUserId || !['admin', 'member'].includes(membership.role)) return false;
          await tx.collection('family_memberships').doc(snapshot._id).update({
            data: { role: 'viewer', updatedAt: db.serverDate() }
          });
          return true;
        });
        if (changed) count += 1;
      }
      if (page.length < 50) break;
      cursor = page[page.length - 1]._id;
    }
    await db.runTransaction(async tx => {
      const family = await read(tx, 'families', familyId);
      if (family && family.ownerUserId && !family.ownerRolesMigrated) {
        await tx.collection('families').doc(familyId).update({
          data: { ownerRolesMigrated: true, updatedAt: db.serverDate() }
        });
      }
    });
    return count;
  }

  async function run(event, runtimeEnv) {
    const { target, envId, dryRun, cursor } = event;
    if (!runtimeEnv || envId !== runtimeEnv ||
        (target === 'staging' ? envId === PRODUCTION_ENV_ID :
          target !== 'production' || envId !== PRODUCTION_ENV_ID || event.confirmProduction !== true) ||
        typeof dryRun !== 'boolean') throw new Error('家谱管理权迁移目标或模式无效');
    const limit = 10;
    const where = { status: db.command.in(MIGRATABLE_STATUSES) };
    if (typeof cursor === 'string' && cursor) where._id = db.command.gt(cursor);
    const families = (await db.collection('families').where(where).orderBy('_id', 'asc').limit(limit).get()).data || [];
    const result = { dryRun, scanned: families.length, resolved: 0, downgraded: 0, exceptions: [], nextCursor: '' };
    for (const family of families) {
      const owner = await assign(family, dryRun);
      if (!owner) {
        result.exceptions.push(family._id);
        continue;
      }
      result.resolved += 1;
      if (!dryRun && !family.ownerRolesMigrated) result.downgraded += await downgradeOthers(family._id);
    }
    if (families.length === limit) result.nextCursor = families[families.length - 1]._id;
    return result;
  }

  return { run };
}

module.exports = { createService, orderedAdmins };
