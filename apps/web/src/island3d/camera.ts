import type { City } from './cities';

// Scene preferences are not part of the itinerary or JSON backup. No writes during a preview.
export type Pose = { angle: number; polar: number; zoom: number };
export const initialPose = (day: number, city: City = 'hangzhou'): Pose => city==='suzhou' ? {
  angle: [.131,-.51,.747,-1.013,1.412,2.86,-.38][day % 7], polar:1.006, zoom:1,
} : city==='chengdu' ? {
  angle: [.13,-.45,.71,-.78,1.14,-1.52,.38][day % 7], polar:1.016, zoom:1,
} : city==='guangzhou' ? {
  angle: [.183,.65,-.62,1.46,-1.28,2.72,-.36][day % 7], polar:.936, zoom:1,
} : city==='chongqing' ? {
  angle: [.09,-.53,.66,-1.2,1.64,2.77,-.23][day % 7], polar:1.01, zoom:1,
} : city==='shanghai' && day%7===0 ? {
  angle: -.105, polar:.90, zoom:1,
} : ({
  angle: [.23, -.84, .97, -1.62, 1.91, 2.66, -.38][day % 7], polar: .94, zoom: 1,
});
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
