const COLLECTION = 'family_import_drafts';

function createCleaner({ db, deleteFiles, maybeGet }) {
  async function claim(draftId, now) {
    return db.runTransaction(async tx => {
      const result = await tx.collection(COLLECTION).doc(draftId).get();
      const draft = result.data;
      if (!draft) return null;
      const expired = draft.status === 'draft' && new Date(draft.expiresAt) <= now;
      if (expired) {
        const files = draft.files.map(file => ({ ...file, status: 'discarded' }));
        await tx.collection(COLLECTION).doc(draftId).update({
          data: { status: 'cleanup', files, people: [], links: [], version: draft.version + 1 }
        });
        return { ...draft, status: 'cleanup', files };
      }
      if (draft.status === 'cleanup' || draft.needsCleanup) return draft;
      return null;
    });
  }

  async function cleanup(now = new Date()) {
    const filters = [
      { status: 'draft', expiresAt: db.command.lte(now) }, { status: 'cleanup' }, { needsCleanup: true }
    ];
    const selected = await Promise.all(filters.map(filter => db.collection(COLLECTION).where(filter).limit(20).get()));
    const ids = new Set(selected.flatMap(result => (result.data || []).map(row => row._id)));
    let cleaned = 0;
    for (const id of ids) {
      const claimed = await claim(id, now);
      if (!claimed) continue;
      const files = claimed.files.filter(file => claimed.status === 'cleanup' || file.status === 'discarded');
      await deleteFiles(files.map(file => file.fileId || file.expectedFileId).filter(Boolean));
      if (claimed.status === 'cleanup') {
        await db.collection(COLLECTION).doc(id).remove();
      } else {
        const removed = new Set(files.map(file => file.id));
        await db.runTransaction(async tx => {
          const next = (await tx.collection(COLLECTION).doc(id).get()).data;
          if (!next) return;
          const rest = next.files.filter(file => !removed.has(file.id));
          await tx.collection(COLLECTION).doc(id).update({
            data: {
              files: rest, needsCleanup: rest.some(file => file.status === 'discarded'),
              version: next.version + 1, updatedAt: db.serverDate()
            }
          });
        });
      }
      cleaned++;
    }
    return cleaned;
  }

  async function purgeFamily(familyId) {
    let count = 0;
    for (;;) {
      const result = await db.collection(COLLECTION).where({ familyId }).limit(20).get();
      if (!result.data?.length) return count;
      for (const draft of result.data) {
        const family = await maybeGet('families', familyId);
        if (!family || family.status !== 'deleting') throw new Error('家谱原件清理范围已改变');
        await deleteFiles(draft.files.map(file => file.fileId || file.expectedFileId).filter(Boolean));
        await db.collection(COLLECTION).doc(draft._id).remove();
        count++;
      }
    }
  }

  return { cleanup, purgeFamily };
}

module.exports = { createCleaner };
