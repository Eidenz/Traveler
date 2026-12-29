// client/src/utils/offlineSync.js
import { documentAPI } from '../services/api';
import {
  getTripDocumentsOffline,
  saveDocumentOffline,
  removeDocumentOffline,
} from './offlineStorage';

/**
 * Bring the documents stored on this device for a trip in line with the
 * server: download the ones that are missing, refresh the details of the ones
 * already here, drop the ones that no longer exist.
 *
 * A document's file never changes after upload, so a stored file is kept and
 * only its details (name, which item it belongs to) are updated — an
 * unchanged trip costs one list request and no downloads.
 *
 * @param {string} tripId
 * @returns {Promise<{total: number, stored: number, failed: number, removed: number}>}
 *   `failed` counts documents that should be on the device but could not be
 *   fetched; while it is above zero the offline copy is incomplete.
 */
export const syncTripDocumentsOffline = async (tripId) => {
  const documents = (await documentAPI.getAllTripDocuments(tripId)).data.documents || [];
  const existing = await getTripDocumentsOffline(tripId).catch(() => []);
  const leftover = new Map(existing.map((doc) => [String(doc.id), doc]));

  let stored = 0;
  let failed = 0;

  for (const doc of documents) {
    const have = leftover.get(String(doc.id));
    leftover.delete(String(doc.id));
    try {
      if (doc.file_type === 'link') {
        // Link documents have no file — store the details only
        await saveDocumentOffline({ ...doc, trip_id: tripId }, null);
      } else if (have?.blob) {
        await saveDocumentOffline({ ...doc, trip_id: tripId }, have.blob);
      } else {
        const response = await documentAPI.viewDocumentAsBlob(doc.id);
        await saveDocumentOffline({ ...doc, trip_id: tripId }, response.data);
      }
      stored++;
    } catch (error) {
      failed++;
      console.error(`Error saving document ${doc.id} offline:`, error);
    }
  }

  // Whatever is left was deleted on the server or is no longer visible to
  // this user
  let removed = 0;
  for (const stale of leftover.values()) {
    try {
      await removeDocumentOffline(stale.id);
      removed++;
    } catch (error) {
      console.error(`Error removing stale offline document ${stale.id}:`, error);
    }
  }

  return { total: documents.length, stored, failed, removed };
};
