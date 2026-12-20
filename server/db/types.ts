/**
 * Database adapter and Drizzle configuration contracts.
 *
 * No live PostgreSQL or SQLite driver is imported or initialized in P1
 * Foundation, and no database tables are invented here.
 */

import type { DatabaseRole } from '../../src/shared/constants.ts';
import type { SyncEnvelope } from '../../src/shared/events.ts';

/**
 * Shape-compatible Drizzle Kit configuration interface so exact pinned
 * `drizzle-kit` types can be applied once original DISTROVA versions are
 * reconciled.
 */
export interface DrizzleKitConfigSkeleton {
  readonly schema: string;
  readonly out: string;
  readonly dialect: 'postgresql' | 'sqlite';
  readonly dbCredentials: Record<string, string | number | boolean>;
  readonly strict: boolean;
  readonly verbose: boolean;
}

export interface DatabaseConnectionStatus {
  readonly role: DatabaseRole;
  readonly engine: 'postgresql' | 'sqlite';
  readonly connected: false;
  readonly verified: false;
  readonly reason: string;
}

export interface AuthoritativeDbAdapter {
  readonly role: DatabaseRole.Authoritative;
  readonly engine: 'postgresql';
  getStatus(): DatabaseConnectionStatus;
}

export interface OfflineDbAdapter {
  readonly role: DatabaseRole.Offline;
  readonly engine: 'sqlite';
  getStatus(): DatabaseConnectionStatus;
  enqueueSyncOperation?<TPayload>(envelope: SyncEnvelope<TPayload>): Promise<void>;
}

export interface IdempotencyRecordContract {
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly statusCode: number;
  readonly responsePayloadJson: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}
