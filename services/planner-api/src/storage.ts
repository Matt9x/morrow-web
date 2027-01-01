import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { StoredOperation } from '@morrow/domain';
import type { PlaceCandidate, RouteFact, TripDocument } from '@morrow/web-core';
import type { ConversationMessage } from '@morrow/planner-engine';

export type StoredSession = {
  id: string; csrf: string; ownerScope: string; actorId: string; createdAt: number; expiresAt: number;
  places: PlaceCandidate[]; routes: RouteFact[]; mapCalls: number;
};
export type StoredTrip = {
  tripId: string; ownerScope: string; actorId: string; document: TripDocument; ledger: StoredOperation[];
  revision: number; planningVersion: number; updatedAt: number;
};
export type StoredConversation = {
  ownerScope: string; conversationId: string; version: number; messages: ConversationMessage[]; updatedAt: number;
  actorId?: string | null;
};
export type StoredAgentRun = {
  runId: string; ownerScope: string; tripId: string | null; startedAt: string; durationMs: number; outcome: string; trace: unknown;
  actorId?: string | null;
};

export const RUN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

/** Local SQLite persistence using Node 24's built-in node:sqlite (no native addon). */
export class PlannerStorage {
  private db: DatabaseSync;
  private closed = false;
  private readonly cleanupTimer: ReturnType<typeof setInterval>;
  readonly location: string;

  constructor(location = ':memory:', now: () => number = Date.now) {
    this.location = location;
    if (location !== ':memory:') {
      mkdirSync(dirname(location), { recursive: true });
    }
    this.db = new DatabaseSync(location);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, csrf TEXT NOT NULL, owner_scope TEXT NOT NULL, actor_id TEXT NOT NULL,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        places_json TEXT NOT NULL, routes_json TEXT NOT NULL, map_calls INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS conversations (
        owner_scope TEXT NOT NULL, conversation_id TEXT NOT NULL, version INTEGER NOT NULL,
        messages_json TEXT NOT NULL, updated_at INTEGER NOT NULL, actor_id TEXT,
        PRIMARY KEY (owner_scope, conversation_id)
      );
      CREATE TABLE IF NOT EXISTS trips (
        trip_id TEXT NOT NULL, owner_scope TEXT NOT NULL, actor_id TEXT NOT NULL,
        document_json TEXT NOT NULL, ledger_json TEXT NOT NULL,
        revision INTEGER NOT NULL, planning_version INTEGER NOT NULL, updated_at INTEGER NOT NULL,
        PRIMARY KEY (trip_id, owner_scope)
      );
      CREATE TABLE IF NOT EXISTS deleted_trips (
        owner_scope TEXT NOT NULL, trip_id TEXT NOT NULL,
        PRIMARY KEY (owner_scope, trip_id)
      );
      CREATE TABLE IF NOT EXISTS agent_runs (
        run_id TEXT PRIMARY KEY, owner_scope TEXT NOT NULL, trip_id TEXT,
        started_at TEXT NOT NULL, duration_ms INTEGER NOT NULL, outcome TEXT NOT NULL, trace_json TEXT NOT NULL,
        actor_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_agent_runs_owner ON agent_runs(owner_scope, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_agent_runs_started ON agent_runs(started_at);
      CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
    `);
    // Lightweight additive migrations for SQLite files created before actor-level resource ownership.
    const ensureColumn = (table: string, column: string) => {
      const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<Record<string, unknown>>;
      if (!columns.some(entry => entry.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    };
    ensureColumn('conversations', 'actor_id');
    ensureColumn('agent_runs', 'actor_id');
    if (location !== ':memory:') {
      try { chmodSync(location, 0o600); } catch { /* Windows ACLs apply instead. */ }
    }
    this.cleanup(now());
    this.cleanupTimer = setInterval(() => {
      try { this.cleanup(now()); }
      catch { console.warn('SQLite retention cleanup failed; will retry next hour.'); }
    }, CLEANUP_INTERVAL_MS);
    this.cleanupTimer.unref?.();
  }

  private cleanup(timestamp: number): void {
    this.tx(() => {
      this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(timestamp);
      // started_at is stored as canonical UTC ISO-8601, so time order is also index order.
      this.db.prepare('DELETE FROM agent_runs WHERE started_at < ?').run(new Date(timestamp - RUN_RETENTION_MS).toISOString());
    });
  }

  private tx<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const out = action(); this.db.exec('COMMIT'); return out; }
    catch (error) { try { this.db.exec('ROLLBACK'); } catch { /* ignore */ } throw error; }
  }

  saveSession(session: StoredSession): void {
    this.db.prepare(`INSERT OR REPLACE INTO sessions
      (id, csrf, owner_scope, actor_id, created_at, expires_at, places_json, routes_json, map_calls)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      session.id, session.csrf, session.ownerScope, session.actorId, session.createdAt, session.expiresAt,
      JSON.stringify(session.places), JSON.stringify(session.routes), session.mapCalls,
    );
  }

  loadSession(id: string): StoredSession | undefined {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id), csrf: String(row.csrf), ownerScope: String(row.owner_scope), actorId: String(row.actor_id),
      createdAt: Number(row.created_at), expiresAt: Number(row.expires_at),
      places: JSON.parse(String(row.places_json)) as PlaceCandidate[],
      routes: JSON.parse(String(row.routes_json)) as RouteFact[], mapCalls: Number(row.map_calls),
    };
  }

  deleteSession(id: string): void { this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id); }

  getConversation(ownerScope: string, conversationId: string): StoredConversation | undefined {
    const row = this.db.prepare('SELECT * FROM conversations WHERE owner_scope = ? AND conversation_id = ?').get(ownerScope, conversationId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return { ownerScope: String(row.owner_scope), conversationId: String(row.conversation_id), version: Number(row.version),
      messages: JSON.parse(String(row.messages_json)) as ConversationMessage[], updatedAt: Number(row.updated_at),
      actorId: row.actor_id === null || row.actor_id === undefined ? null : String(row.actor_id) };
  }

  putConversation(ownerScope: string, conversationId: string, messages: ConversationMessage[], now: number, expectedVersion?: number, actorId?: string | null): StoredConversation | null {
    return this.tx(() => {
      if (this.isTripDeleted(ownerScope, conversationId)) return null;
      const current = this.getConversation(ownerScope, conversationId);
      const currentVersion = current?.version ?? 0;
      if (expectedVersion !== undefined && expectedVersion !== currentVersion) return null;
      const nextVersion = currentVersion + 1;
      const ownerActorId = current?.actorId ?? actorId ?? null;
      this.db.prepare(`INSERT OR REPLACE INTO conversations (owner_scope, conversation_id, version, messages_json, updated_at, actor_id)
        VALUES (?, ?, ?, ?, ?, ?)`).run(ownerScope, conversationId, nextVersion, JSON.stringify(messages), now, ownerActorId);
      return { ownerScope, conversationId, version: nextVersion, messages, updatedAt: now, actorId: ownerActorId };
    });
  }

  listTrips(ownerScope: string): StoredTrip[] {
    const rows = this.db.prepare('SELECT * FROM trips WHERE owner_scope = ? ORDER BY updated_at DESC LIMIT 200').all(ownerScope) as Array<Record<string, unknown>>;
    return rows.map(row => this.tripFromRow(row));
  }

  getTrip(ownerScope: string, tripId: string): StoredTrip | undefined {
    const row = this.db.prepare('SELECT * FROM trips WHERE owner_scope = ? AND trip_id = ?').get(ownerScope, tripId) as Record<string, unknown> | undefined;
    return row ? this.tripFromRow(row) : undefined;
  }

  private tripFromRow(row: Record<string, unknown>): StoredTrip {
    const document = JSON.parse(String(row.document_json)) as TripDocument;
    return { tripId: String(row.trip_id), ownerScope: String(row.owner_scope), actorId: String(row.actor_id),
      document, ledger: JSON.parse(String(row.ledger_json)) as StoredOperation[], revision: Number(row.revision),
      planningVersion: Number(row.planning_version), updatedAt: Number(row.updated_at) };
  }

  isTripDeleted(ownerScope: string, tripId: string): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM deleted_trips WHERE owner_scope = ? AND trip_id = ?').get(ownerScope, tripId));
  }

  /** Keep only the scoped IDs: a stale device must not re-create a deleted trip as a new upload. */
  deleteTrip(ownerScope: string, tripId: string, expectedRevision: number): { ok: true } | { ok: false; currentRevision: number | null } {
    return this.tx(() => {
      const current = this.getTrip(ownerScope, tripId);
      if (!current || current.revision !== expectedRevision) return { ok: false as const, currentRevision: current?.revision ?? null };
      this.db.prepare('DELETE FROM trips WHERE owner_scope = ? AND trip_id = ?').run(ownerScope, tripId);
      // Both document and domain trip IDs can be used to identify a trip conversation.
      for (const id of new Set([tripId, current.document.core.trip.id])) {
        if (id !== tripId && this.db.prepare(`SELECT 1 FROM trips WHERE owner_scope = ? AND
          (trip_id = ? OR json_extract(document_json, '$.core.trip.id') = ?) LIMIT 1`).get(ownerScope, id, id)) continue;
        this.db.prepare('INSERT OR IGNORE INTO deleted_trips (owner_scope, trip_id) VALUES (?, ?)').run(ownerScope, id);
        this.db.prepare('DELETE FROM conversations WHERE owner_scope = ? AND conversation_id = ?').run(ownerScope, id);
        this.db.prepare('DELETE FROM agent_runs WHERE owner_scope = ? AND trip_id = ?').run(ownerScope, id);
      }
      return { ok: true as const };
    });
  }

  saveTrip(trip: StoredTrip, expectedRevision: number | null, expectedPlanningVersion?: number): { ok: true; trip: StoredTrip } | { ok: false; currentRevision: number | null } {
    return this.tx(() => {
      const current = this.getTrip(trip.ownerScope, trip.tripId);
      if (current) {
        if (expectedRevision !== current.revision || (expectedPlanningVersion !== undefined && expectedPlanningVersion !== current.planningVersion))
          return { ok: false as const, currentRevision: current.revision };
      } else if ((expectedRevision !== null && expectedRevision !== 0) ||
          this.isTripDeleted(trip.ownerScope, trip.tripId) || this.isTripDeleted(trip.ownerScope, trip.document.core.trip.id)) {
        return { ok: false as const, currentRevision: null };
      }
      const next: StoredTrip = { ...trip, revision: (current?.revision ?? 0) + (current ? 1 : 0) || 1, planningVersion: trip.planningVersion };
      this.db.prepare(`INSERT OR REPLACE INTO trips
        (trip_id, owner_scope, actor_id, document_json, ledger_json, revision, planning_version, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
        next.tripId, next.ownerScope, next.actorId, JSON.stringify(next.document), JSON.stringify(next.ledger),
        next.revision, next.planningVersion, next.updatedAt,
      );
      return { ok: true as const, trip: next };
    });
  }

  saveAgentRun(run: StoredAgentRun): void {
    // A run started before a deletion may finish later; never reinsert its trace.
    this.db.prepare(`INSERT OR REPLACE INTO agent_runs (run_id, owner_scope, trip_id, started_at, duration_ms, outcome, trace_json, actor_id)
      SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM deleted_trips WHERE owner_scope = ? AND trip_id = ?)`)
      .run(run.runId, run.ownerScope, run.tripId, run.startedAt, run.durationMs, run.outcome, JSON.stringify(run.trace), run.actorId ?? null, run.ownerScope, run.tripId);
  }

  getAgentRun(ownerScope: string, runId: string): StoredAgentRun | undefined {
    const row = this.db.prepare('SELECT * FROM agent_runs WHERE owner_scope = ? AND run_id = ?').get(ownerScope, runId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return { runId: String(row.run_id), ownerScope: String(row.owner_scope), tripId: row.trip_id === null ? null : String(row.trip_id),
      startedAt: String(row.started_at), durationMs: Number(row.duration_ms), outcome: String(row.outcome), trace: JSON.parse(String(row.trace_json)),
      actorId: row.actor_id === null || row.actor_id === undefined ? null : String(row.actor_id) };
  }

  listAgentRuns(ownerScope: string, limit = 20, offset = 0): Array<Omit<StoredAgentRun, 'trace'>> {
    const rows = this.db.prepare('SELECT run_id, owner_scope, trip_id, started_at, duration_ms, outcome, actor_id FROM agent_runs WHERE owner_scope = ? ORDER BY started_at DESC LIMIT ? OFFSET ?').all(ownerScope, limit, offset) as Array<Record<string, unknown>>;
    return rows.map(row => ({ runId: String(row.run_id), ownerScope: String(row.owner_scope), tripId: row.trip_id === null ? null : String(row.trip_id),
      startedAt: String(row.started_at), durationMs: Number(row.duration_ms), outcome: String(row.outcome),
      actorId: row.actor_id === null || row.actor_id === undefined ? null : String(row.actor_id) }));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.cleanupTimer);
    try { this.db.close(); } catch { /* already closed */ }
  }
}
