import { TripDocumentSchema, applyChanges, reviewWithExceptions, restoreDocument, setStopProtection } from '@morrow/web-core';
import type { TripDocument, PlanChange, PlanProposal, SetStopProtectionCommand } from '@morrow/web-core';

export type SaveOptions = { expectedRevision: number | null; opId: string; actorId?: string };
export type Receipt = { tripId: string; opId: string; revision: number; committedAt: string };
type Operation = Receipt & { fingerprint: string; before: TripDocument | null; after: TripDocument; kind: string; undone: boolean };
// Receipts include full before/after document snapshots. Keep a bounded replay window per trip.
export const OPERATION_LIMIT = 50;
export interface TripStore {
  list(): Promise<TripDocument[]>;
  get(id: string): Promise<TripDocument | undefined>;
  delete(id: string, expectedRevision: number): Promise<void>;
  save(document: TripDocument, options: SaveOptions): Promise<TripDocument>;
  apply(id: string, changes: PlanChange[], options: SaveOptions): Promise<TripDocument>;
  applyProposal(id: string, proposal: PlanProposal, options: { opId: string; unlockOnce?: string[] }): Promise<TripDocument>;
  /** Commits one SET_STOP_PROTECTION decision; the advanced revision retires every older preview. */
  setProtection(id: string, command: SetStopProtectionCommand, options: { opId: string; expectedRevision?: number }): Promise<TripDocument>;
  lastUndoableOp(id: string, expectedRevision?: number): Promise<string | null>;
  undo(id: string, opId: string, options?: { actorId?: string; expectedRevision?: number; targetOpId?: string }): Promise<TripDocument>;
  queryReceipt(id: string, opId: string): Promise<Receipt | undefined>;
  close(): void;
}
function error(code: string): Error { return new Error(code); }
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}
function parsed(value: unknown): TripDocument { return TripDocumentSchema.parse(value) as TripDocument; }
const newestFirst = (a: Operation, b: Operation) => b.revision - a.revision;
// Neither a sync/adopt save nor an undo is a local edit. Do not cross either boundary on reload.
function undoTarget(latest: Operation | undefined, revision?: number): Operation | undefined {
  if (!latest?.before || latest.undone || (revision !== undefined && latest.revision !== revision)) return;
  if (['apply', 'proposal', 'protection'].includes(latest.kind)) return latest;
}

export async function openTripStore(options: { databaseName?: string; timeoutMs?: number } = {}): Promise<TripStore> {
  const databaseName=options.databaseName ?? 'morrow-web-v1';
  if(!/^morrow-web-[a-z0-9-]{1,80}$/.test(databaseName))throw error('INVALID_DATABASE_NAME');
  if(!globalThis.indexedDB)throw error('STORAGE_UNAVAILABLE');
  const timeoutMs=options.timeoutMs??10000;
  if(!Number.isFinite(timeoutMs)||timeoutMs<100||timeoutMs>60000)throw error('INVALID_TIMEOUT');
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open(databaseName,1); let settled=false;
    const timer=setTimeout(()=>{settled=true;try{request.transaction?.abort();}catch{}reject(error('STORE_OPEN_TIMEOUT'));},timeoutMs);
    request.onupgradeneeded=()=>{
      if(settled){request.transaction?.abort();return;}
      const database=request.result;
      database.createObjectStore('trips',{keyPath:'id'});
      const operations=database.createObjectStore('operations',{keyPath:['tripId','opId']});
      operations.createIndex('trip','tripId');
    };
    request.onerror=()=>{if(settled)return;settled=true;clearTimeout(timer);reject(error('STORAGE_UNAVAILABLE'));};
    request.onsuccess=()=>{
      if(settled){request.result.close();return;}
      settled=true;clearTimeout(timer);
      if(request.result.objectStoreNames.length!==2||!request.result.objectStoreNames.contains('trips')||!request.result.objectStoreNames.contains('operations')){
        request.result.close();reject(error('STORE_SCHEMA_MISMATCH'));return;
      }
      resolve(request.result);
    };
  });
  let closed=false;
  db.onversionchange=()=>{closed=true;db.close();};
  function transaction<T>(mode: IDBTransactionMode, work:(tx:IDBTransaction,set:(value:T)=>void,fail:(reason:Error)=>void)=>void):Promise<T>{
    if(closed)return Promise.reject(error('STORE_CLOSED'));
    return new Promise((resolve,reject)=>{
      let tx:IDBTransaction;let settled=false;let result:T;let failure:Error|undefined;
      try{tx=db.transaction(['trips','operations'],mode,mode==='readwrite'?{durability:'strict'}:undefined);}catch{reject(error('STORAGE_UNAVAILABLE'));return;}
      const timer=setTimeout(()=>{
        failure=error('STORE_TIMEOUT');
        try{tx.abort();}catch{settled=true;reject(error('COMMIT_UNKNOWN'));}
      },timeoutMs);
      const fail=(reason:Error)=>{failure=reason;try{tx.abort();}catch{if(!settled){settled=true;clearTimeout(timer);reject(error('COMMIT_UNKNOWN'));}}};
      tx.oncomplete=()=>{if(settled)return;settled=true;clearTimeout(timer);resolve(result);};
      tx.onabort=()=>{if(settled)return;settled=true;clearTimeout(timer);reject(failure??error(tx.error?.name==='QuotaExceededError'?'STORE_QUOTA_EXCEEDED':'STORE_IO_ERROR'));};
      tx.onerror=()=>{failure??=error(tx.error?.name==='QuotaExceededError'?'STORE_QUOTA_EXCEEDED':'STORE_IO_ERROR');};
      try{work(tx,value=>{result=value;},fail);}catch(reason){fail(reason instanceof Error?reason:error('INVALID_INPUT'));}
    });
  }
  async function mutate(id:string,opId:string,kind:string,payload:unknown, transform:(current:TripDocument|undefined,ops:Operation[],mark:(op:Operation)=>void)=>TripDocument):Promise<TripDocument>{
    if(!id||!opId||opId.length>200)throw error('INVALID_OPERATION');
    const fingerprint=canonical({kind,payload});
    return transaction('readwrite',(tx,set,fail)=>{
      const trips=tx.objectStore('trips'),log=tx.objectStore('operations');
      const read=trips.get(id),receipt=log.get([id,opId]),history=log.index('trip').getAll(id);
      let ready=0;
      const run=()=>{
        if(++ready!==3)return;
        try{
          const current=read.result?parsed(read.result):undefined;
          const existing=receipt.result as Operation|undefined;
          if(existing){if(existing.fingerprint!==fingerprint)throw error('OP_ID_CONFLICT');set(structuredClone(current??existing.after));return;}
          const operations=(history.result as Operation[]).sort(newestFirst);
          const next=parsed(transform(current,operations,op=>{log.put(op);}));
          if(next.id!==id)throw error('TRIP_ID_MISMATCH');
          next.revision=current?current.revision+1:0;
          next.updatedAt=new Date().toISOString();
          const entry:Operation={tripId:id,opId,revision:next.revision,committedAt:next.updatedAt,fingerprint,before:current??null,after:next,kind,undone:false};
          for (const old of operations.slice(OPERATION_LIMIT - 1)) log.delete([id, old.opId]);
          trips.put(next);log.add(entry);set(structuredClone(next));
        }catch(reason){fail(reason instanceof Error?reason:error('INVALID_INPUT'));}
      };
      read.onsuccess=run;receipt.onsuccess=run;history.onsuccess=run;
    });
  }
  return {
    list: () => transaction('readonly', (tx, set, fail) => {
      const req = tx.objectStore('trips').getAll();
      req.onsuccess = () => {
        try { set(req.result.map(parsed)); } catch { fail(error('STORE_DATA_INVALID')); }
      };
    }),
    delete: (id, expectedRevision) => transaction<void>('readwrite', (tx, set, fail) => {
      const trips = tx.objectStore('trips'), log = tx.objectStore('operations');
      const read = trips.get(id);
      read.onsuccess = () => {
        if (!read.result) return fail(error('NOT_FOUND'));
        if (read.result.revision !== expectedRevision) return fail(error('CONFLICT'));
        // Remove all snapshots in the same commit. Do not deserialize private data just to erase it.
        const keys = log.index('trip').getAllKeys(id);
        keys.onsuccess = () => {
          for (const key of keys.result) log.delete(key);
          trips.delete(id);
          set(undefined);
        };
      };
    }),
    get:(id)=>transaction('readonly',(tx,set,fail)=>{const req=tx.objectStore('trips').get(id);req.onsuccess=()=>{try{set(req.result?parsed(req.result):undefined);}catch{fail(error('STORE_DATA_INVALID'));}};}),
    save:(document,opts)=>mutate(document.id,opts.opId,'save',{document,expectedRevision:opts.expectedRevision},current=>{
      if(current?current.revision!==opts.expectedRevision:opts.expectedRevision!==null)throw error('CONFLICT');
      return parsed(structuredClone(document));
    }),
    apply:(id,changes,opts)=>mutate(id,opts.opId,'apply',opts.actorId?{changes,expectedRevision:opts.expectedRevision,actorId:opts.actorId}:{changes,expectedRevision:opts.expectedRevision},current=>{
      if(!current)throw error('NOT_FOUND');if(current.revision!==opts.expectedRevision)throw error('CONFLICT');
      const evaluated=applyChanges(current,changes,undefined,undefined,opts.actorId);if(!evaluated.ok)throw error(evaluated.code);return evaluated.document;
    }),
    applyProposal:(id,proposal,opts)=>mutate(id,opts.opId,'proposal',opts.unlockOnce?.length ? { proposal, unlockOnce: opts.unlockOnce } : proposal,current=>{
      if(!current)throw error('NOT_FOUND');const evaluated=reviewWithExceptions(current,proposal,opts.unlockOnce ?? []);
      if(!evaluated.ok)throw error(evaluated.code);return evaluated.document;
    }),
    setProtection:(id,command,opts)=>mutate(id,opts.opId,'protection',command,current=>{
      if(!current)throw error('NOT_FOUND');
      const evaluated=setStopProtection(current,command,new Date().toISOString(),opts.expectedRevision);
      if(!evaluated.ok)throw error(evaluated.code);return evaluated.document;
    }),
    lastUndoableOp: (id, revision) => transaction('readonly', (tx, set, fail) => {
      const history = tx.objectStore('operations').index('trip').getAll(id);
      history.onsuccess = () => {
        try { set(undoTarget((history.result as Operation[]).sort(newestFirst)[0], revision)?.opId ?? null); }
        catch { fail(error('STORE_DATA_INVALID')); }
      };
    }),
    undo: (id, opId, options) => mutate(id, opId, 'undo',
      options?.targetOpId !== undefined || options?.expectedRevision !== undefined ? options : options?.actorId ? { actorId: options.actorId } : null,
      (current, operations, mark) => {
        if (!current) throw error('NOT_FOUND');
        if (options?.expectedRevision !== undefined && current.revision !== options.expectedRevision) throw error('CONFLICT');
        const target = undoTarget(operations[0], current.revision);
        if (!target?.before) throw error('UNDO_NOT_AVAILABLE');
        if (options?.targetOpId !== undefined && options.targetOpId !== target.opId) throw error('CONFLICT');
        // Updated together with the undo document; no partial stack changes escape an abort.
        const restored = restoreDocument(current, target.before, undefined, options?.actorId);
        mark({ ...target, undone: true });
        return restored;
      }),
    queryReceipt:(id,opId)=>transaction('readonly',(tx,set)=>{const req=tx.objectStore('operations').get([id,opId]);req.onsuccess=()=>{const op=req.result as Operation|undefined;set(op?{tripId:id,opId,revision:op.revision,committedAt:op.committedAt}:undefined);};}),
    close:()=>{closed=true;db.close();},
  };
}
