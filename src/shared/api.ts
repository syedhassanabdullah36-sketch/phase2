/**
 * Shared REST API contract types used across Express routes and React client.
 */

import type { AiAuthorityLevel, API_VERSION, DatabaseRole } from './constants.ts';
import type { DomainManifest } from './domains.ts';

export enum ApiErrorCode {
  BadRequest = 'BAD_REQUEST',
  Unauthorized = 'UNAUTHORIZED',
  Forbidden = 'FORBIDDEN',
  NotFound = 'NOT_FOUND',
  Conflict = 'CONFLICT',
  IdempotencyRequired = 'IDEMPOTENCY_REQUIRED',
  TenantRequired = 'TENANT_REQUIRED',
  NotImplemented = 'NOT_IMPLEMENTED',
  InternalError = 'INTERNAL_ERROR',
}

export interface ApiMeta {
  readonly requestId: string;
  readonly timestamp: string;
  readonly apiVersion: typeof API_VERSION;
  readonly tenantId?: string;
}

export interface ApiSuccess<TData> {
  readonly ok: true;
  readonly data: TData;
  readonly meta: ApiMeta;
}

export interface ApiErrorBody {
  readonly code: ApiErrorCode;
  readonly message: string;
  readonly details?: Record<string, string | number | boolean | null>;
}

export interface ApiError {
  readonly ok: false;
  readonly error: ApiErrorBody;
  readonly meta: ApiMeta;
}

export type ApiResponse<TData> = ApiSuccess<TData> | ApiError;

export interface PaginationParams {
  readonly limit: number;
  readonly cursor?: string;
}

export interface PaginatedResult<TItem> {
  readonly items: readonly TItem[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}

export interface DatabaseReadinessReport {
  readonly role: DatabaseRole;
  readonly engine: 'postgresql' | 'sqlite';
  readonly configStatus: 'skeleton_prepared';
  readonly connectionStatus: 'not_connected_unverified';
  readonly drizzleConfigPath: string;
  readonly schemaBoundaryPath: string;
  readonly note: string;
}

export interface HealthCheckResponse {
  readonly status: 'ok';
  readonly service: string;
  readonly phase: string;
  readonly runtime: {
    readonly nodeVersion: string;
    readonly environment: string;
    readonly uptimeSeconds: number;
  };
  readonly precision: {
    readonly monetaryUnit: 'paisa';
    readonly monetaryRepresentation: 'bigint';
    readonly quantityScale: number;
  };
  readonly aiAuthorityMode: AiAuthorityLevel;
  readonly databases: readonly DatabaseReadinessReport[];
}

export interface DependencyVersionEntry {
  readonly name: string;
  readonly group: 'runtime' | 'dev';
  readonly declaredRange: string;
  readonly installedVersion: string | null;
}

export interface FoundationOverviewResponse {
  readonly architectureStyle: 'modular_monolith_event_driven';
  readonly apiBasePath: string;
  readonly domains: readonly DomainManifest[];
  readonly rules: readonly string[];
  readonly pendingReconciliations: readonly string[];
  readonly dependencies: readonly DependencyVersionEntry[];
  readonly uninstalledDatabasePackages: readonly string[];
}
