/**
 * Typed domain event and offline synchronization contracts.
 * Supports event-driven modular-monolith communication, deterministic replay,
 * and idempotent synchronization between offline SQLite and authoritative PostgreSQL.
 */

import { DatabaseRole, DomainId } from './constants.ts';
import type { ActorId, TenantId } from './security.ts';

export interface DomainEventEnvelope<TType extends string = string, TPayload = unknown> {
  readonly eventId: string;
  readonly eventType: TType;
  readonly schemaVersion: number;
  readonly sourceDomain: DomainId;
  readonly tenantId: TenantId;
  readonly actorId: ActorId;
  readonly occurredAt: string;
  readonly correlationId: string;
  readonly causationId?: string;
  readonly idempotencyKey: string;
  readonly payload: TPayload;
}

export enum SyncOperationState {
  PendingLocal = 'pending_local',
  QueuedForUpload = 'queued_for_upload',
  InFlight = 'in_flight',
  AppliedAuthoritative = 'applied_authoritative',
  ConflictManualReview = 'conflict_manual_review',
  Rejected = 'rejected',
}

export enum SyncConflictPolicy {
  ServerAuthoritativeReject = 'SERVER_AUTHORITATIVE_REJECT',
  ManualReview = 'MANUAL_REVIEW',
  IdempotentReplay = 'IDEMPOTENT_REPLAY',
}

export interface SyncEnvelope<TPayload = unknown> {
  readonly operationId: string;
  readonly idempotencyKey: string;
  readonly tenantId: TenantId;
  readonly originDatabase: DatabaseRole.Offline;
  readonly targetDatabase: DatabaseRole.Authoritative;
  readonly domain: DomainId;
  readonly actionType: string;
  readonly baseVersion: number;
  readonly clientOccurredAt: string;
  readonly payloadChecksum: string;
  readonly conflictPolicy: SyncConflictPolicy;
  readonly state: SyncOperationState;
  readonly payload: TPayload;
}

export interface EventHandlerRegistration<TPayload = unknown> {
  readonly consumerDomain: DomainId;
  readonly eventType: string;
  readonly handle: (event: DomainEventEnvelope<string, TPayload>) => Promise<void> | void;
}
