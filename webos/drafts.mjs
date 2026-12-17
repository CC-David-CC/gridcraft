/** GridCraft's versioned native workbook recovery schema, separate from account saves. */
import {createRecoveryStore, createRecoveryJournal} from '@webos/runtime/local-recovery';

export function captureDraft(value) {
  const path = value?.path, revision = value?.revision, acceptedRevision = value?.acceptedRevision, snapshot = value?.snapshot;
  if (!(path === null || typeof path === 'string' && path.length > 0 && path.length <= 2048 &&
      !path.startsWith('/') && !path.endsWith('/') && !path.split('/').some(p => !p || p === '.' || p === '..' || /[\0\\]/.test(p))) ||
      !(revision === null || typeof revision === 'string' && /^[0-9a-f]{64}$/.test(revision)) ||
      (acceptedRevision !== undefined && (!path || typeof acceptedRevision !== 'string' ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[1-9][0-9]{0,18}$/.test(acceptedRevision))) ||
      (path === null) !== (revision === null) || snapshot?.version !== 1 ||
      typeof snapshot.data !== 'string' || !snapshot.data.startsWith('eyJ') || !/^[A-Za-z0-9+/]*={0,2}$/.test(snapshot.data) || snapshot.data.length > Math.ceil(128 * 1024 * 1024 / 3) * 4 ||
      typeof snapshot.revision !== 'string' || snapshot.revision.length>20 || !/^[0-9]+$/.test(snapshot.revision)) {
    throw Error('Invalid GridCraft recovery snapshot.');
  }
  // Only these explicit fields enter storage. No capability, password, token,
  // key, native UI preference or caller-supplied extra metadata is retained.
  return {path, revision, ...(acceptedRevision ? {acceptedRevision} : {}), snapshot:{version:1,data:snapshot.data,revision:snapshot.revision}};
}

export function createDraftStore(options) {
  return createRecoveryStore({...options,database:'webos-gridcraft-recovery-v1',capture:captureDraft});
}
export function createDraftJournal(options) {
  return createRecoveryJournal({...options,capture:captureDraft});
}
