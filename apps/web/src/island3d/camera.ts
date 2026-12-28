// Scene preferences are not part of the itinerary or JSON backup. No writes during a preview.
export type Pose = { angle: number; polar: number; zoom: number };
const store = 'cameras';
const open = () => new Promise<IDBDatabase>((resolve, reject) => {
  const req = indexedDB.open('morrow-island-v1', 1);
  req.onupgradeneeded = () => req.result.createObjectStore(store);
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
  req.onblocked = () => reject(new Error('视角存储被占用'));
});
export async function loadPose(key: string): Promise<Pose | null> {
  const db = await open();
  try {
    return await new Promise<Pose | null>((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).get(key);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const p = request.result;
        resolve(p && Number.isFinite(p.angle) && Math.abs(p.angle) <= 4 && p.polar >= .25 && p.polar <= 1.42 &&
          typeof p.polar === 'number' && typeof p.zoom === 'number' && p.zoom >= .72 && p.zoom <= 2.32 ? p : null);
      };
    });
  } finally { db.close(); }
}
export async function savePose(key: string, pose: Pose) {
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      const {angle,polar,zoom}=pose;
      tx.objectStore(store).put({angle,polar,zoom}, key);
    });
  } finally { db.close(); }
}
