import { beforeEach, describe, expect, it } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { openTripStore } from '../src/index.ts';
import { createTripDocument, applyChanges, exportBackup, importBackup } from '@morrow/web-core';

const doc = () => createTripDocument({city:'杭州',startDate:'2026-11-14',dayCount:1,people:2,hotel:'凤起路',hotelCostMinor:10000,totalBudgetMinor:50000,dailyStart:'09:00',dailyEnd:'18:00',maxWalkMeters:5000,maxTransfers:2,mustVisit:[],preferences:[],naturalLanguage:''});

beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });
function withVisit(){
  const empty=createTripDocument(doc().request);
  const result=applyChanges(empty,[{kind:'addVisit',dayId:empty.core.days[0].id,place:{id:'user-place',name:'西湖',coordinate:null,address:null,adcode:null,provenance:'USER',retrievedAt:null,expiresAt:null,applicableDate:null,estimated:true},title:'西湖',timing:null,minimumStayMinutes:null,costMinor:null}]);
  if(!result.ok)throw new Error(result.code);return result.document;
}
describe('product IndexedDB transaction receipts',()=>{
  it('reads pre-locale rows, keeps stored bytes until a write, and preserves opId fingerprints on undo', async () => {
    const store = await openTripStore();
    const original = withVisit();
    const visitId = original.core.visits[0]!.id;
    original.visitDetails[visitId]!.protection = { locked: true, reason: 'booking' };
    const raw = JSON.parse(JSON.stringify(original));
    delete raw.core.trip.currency;
    delete raw.core.trip.timeZone;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('morrow-web-v1');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const trips = () => db.transaction('trips', 'readwrite').objectStore('trips');
    const read = () => new Promise<unknown>((resolve, reject) => {
      const request = trips().get(original.id);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    trips().put(raw);
    expect(await store.get(original.id)).toEqual(original);
    expect((await store.list())[0]!.core.trip).toMatchObject({ currency: 'CNY', timeZone: 'Asia/Shanghai' });
    expect(await read()).toEqual(raw);
    const options = { expectedRevision: original.revision, opId: 'update-after-upgrade' };
    const changes = [{ kind: 'setConstraints' as const, request: { people: 3 } }];
    const updated = await store.apply(original.id, changes, options);
    expect(await store.apply(original.id, changes, options)).toEqual(updated);
    await expect(store.apply(original.id, [{ kind: 'setConstraints', request: { people: 4 } }], options)).rejects.toThrow('OP_ID_CONFLICT');
    const restored = await store.undo(original.id, 'undo-after-upgrade');
    expect(restored.request).toEqual(original.request);
    expect(restored.visitDetails[visitId]).toEqual(original.visitDetails[visitId]);
    expect(restored.core.trip.currency).toBe('CNY');
    db.close();
    store.close();
  });
  it('returns a saved document only after it can be reopened',async()=>{
    const store=await openTripStore();const original=doc();
    const saved=await store.save(original,{expectedRevision:null,opId:'create-1'});
    expect(saved?.id).toBe(original.id);
    store.close(); const reopened=await openTripStore();
    expect((await reopened.get(original.id))?.request.city).toBe('杭州');reopened.close();
  });
  it('refuses a stale overwrite without changing the committed trip',async()=>{
    const store=await openTripStore();const original=doc();
    await store.save(original,{expectedRevision:null,opId:'create'});
    const changed=structuredClone(original);changed.request.city='上海';
    await store.save(changed,{expectedRevision:0,opId:'change'});
    await expect(store.save(original,{expectedRevision:0,opId:'stale'})).rejects.toThrow('CONFLICT');
    expect((await store.get(original.id))?.request.city).toBe('上海');store.close();
  });
  it('replays the same operation but rejects an opId reused for a different command',async()=>{
    const store=await openTripStore();const original=doc();
    await store.save(original,{expectedRevision:null,opId:'same'});
    await store.save(original,{expectedRevision:null,opId:'same'});
    expect((await store.list()).length).toBe(1);
    const other=structuredClone(original);other.request.city='成都';
    await expect(store.save(other,{expectedRevision:null,opId:'same'})).rejects.toThrow('OP_ID_CONFLICT');store.close();
  });
  it('does not open a legacy qualification database',async()=>{
    await expect(openTripStore({databaseName:'morrow-next-public-synthetic-fixture'})).rejects.toThrow('INVALID_DATABASE_NAME');
  });
  it('applies and undoes a batch as one change with monotonic versions',async()=>{
    const store=await openTripStore();const original=withVisit();
    await store.save(original,{expectedRevision:null,opId:'create'});
    const visit=original.core.visits[0];
    const next=await store.apply(original.id,[{kind:'updateVisit',visitId:visit.id,title:'新的标题',costMinor:12300}],{expectedRevision:0,opId:'batch'});
    expect(next.core.visits.find(v=>v.id===visit.id)?.title).toBe('新的标题');
    const restored=await store.undo(original.id,'undo');
    expect(restored.core.visits.find(v=>v.id===visit.id)?.title).toBe(visit.title);
    expect(restored.revision).toBeGreaterThan(next.revision);
    expect(restored.core.trip.planningVersion).toBeGreaterThan(next.core.trip.planningVersion);
    expect((await store.queryReceipt(original.id,'batch'))?.revision).toBe(1);store.close();
  });
  it('stores booking metadata in one revision, preserves it in backup, and restores it on undo',async()=>{
    const store=await openTripStore();const original=withVisit();
    const saved=await store.save(original,{expectedRevision:null,opId:'booking-create'});
    const visit=original.core.visits[0]!;
    const next=await store.apply(original.id,[{kind:'updateVisit',visitId:visit.id,costMinor:28750,protection:{locked:true,reason:'transit'},
      booking:{category:'transit',confirmedAt:'2026-11-14T10:30',trainCode:'G123',remark:'站内换乘预留 20 分钟'}}],
      {expectedRevision:saved.revision,opId:'booking-backfill'});
    expect(next.revision).toBe(saved.revision+1);
    expect(next.visitDetails[visit.id]?.protection).toEqual({locked:true,reason:'transit'});
    expect(next.visitDetails[visit.id]?.costMinor).toBe(28750);
    expect(next.visitDetails[visit.id]?.booking?.trainCode).toBe('G123');
    expect(next.visitDetails[visit.id]?.booking?.confirmedAt).toBe('2026-11-14T10:30');
    expect(next.core.visits.find(({id})=>id===visit.id)?.timing).toEqual(visit.timing);
    const backup=importBackup(exportBackup(next));
    const importedId=backup.core.days[0]!.visitIds[0]!;
    expect(backup.visitDetails[importedId]?.protection?.locked).toBe(true);
    expect(backup.visitDetails[importedId]?.booking?.remark).toBe('站内换乘预留 20 分钟');
    const undone=await store.undo(original.id,'booking-undo');
    expect(undone.visitDetails[visit.id]?.booking).toBeUndefined();
    expect(undone.visitDetails[visit.id]?.costMinor).toBe(original.visitDetails[visit.id]?.costMinor);
    expect(undone.revision).toBeGreaterThan(next.revision);
    store.close();
  });
  it('rolls back every member when the second command fails',async()=>{
    const store=await openTripStore();const original=withVisit();
    await store.save(original,{expectedRevision:null,opId:'create'});
    await expect(store.apply(original.id,[{kind:'updateVisit',visitId:original.core.visits[0].id,title:'不得保留'},{kind:'removeVisit',visitId:'not-present'}],{expectedRevision:0,opId:'bad-batch'})).rejects.toThrow();
    expect((await store.get(original.id))?.core.visits[0].title).toBe(original.core.visits[0].title);
    expect(await store.queryReceipt(original.id,'bad-batch')).toBeUndefined();store.close();
  });
  it('serializes competing tabs so exactly one expected revision wins',async()=>{
    const one=await openTripStore(),two=await openTripStore();const original=withVisit();
    await one.save(original,{expectedRevision:null,opId:'create'});
    const results=await Promise.allSettled([
      one.apply(original.id,[{kind:'updateVisit',visitId:original.core.visits[0].id,title:'one'}],{expectedRevision:0,opId:'one'}),
      two.apply(original.id,[{kind:'updateVisit',visitId:original.core.visits[0].id,title:'two'}],{expectedRevision:0,opId:'two'}),
    ]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect((await one.get(original.id))?.revision).toBe(1);one.close();two.close();
  });
});
