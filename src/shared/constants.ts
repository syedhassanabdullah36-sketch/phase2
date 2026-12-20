/**
 * Shared foundation constants for DISTROVA Phase 2.
 * Isomorphic: safe for both browser (React/Vite) and Node.js (Express).
 */

export const PLATFORM_NAME = 'DISTROVA';
export const PHASE_LABEL = 'Phase 2';
export const API_VERSION = 'v1' as const;
export const API_BASE_PATH = `/api/${API_VERSION}` as const;

/**
 * Mandatory fixed-point scaling factor for inventory/order quantities.
 * 1.000 unit is stored as integer 1000 (bigint: 1000n).
 */
export const QUANTITY_SCALE = 1000 as const;
export const QUANTITY_SCALE_BIGINT = 1000n;
export const QUANTITY_DECIMALS = 3 as const;

/**
 * Mandatory minor-unit scaling factor for monetary values in paisa.
 * 1.00 major currency unit is stored as integer 100 paisa (bigint: 100n).
 */
export const PAISA_PER_UNIT = 100 as const;
export const PAISA_PER_UNIT_BIGINT = 100n;
export const MONEY_DECIMALS = 2 as const;

/**
 * Canonical identifiers for the five Phase 2 bounded domains.
 */
export enum DomainId {
  CoreDistribution = 'core-distribution',
  CommercialIntelligence = 'commercial-intelligence',
  OperationalIntelligence = 'operational-intelligence',
  DigitalOperations = 'digital-operations',
  ControlReliability = 'control-reliability',
}

/**
 * Authority boundary for AI-assisted components.
 * AI modules may never execute unrestricted business transactions.
 */
export enum AiAuthorityLevel {
  None = 'none',
  AdvisoryOnly = 'advisory_only',
}

/**
 * Database authority roles in the dual-database architecture.
 */
export enum DatabaseRole {
  Authoritative = 'authoritative',
  Offline = 'offline',
}

/**
 * Standard HTTP header names shared between client and server.
 */
export const HTTP_HEADERS = {
  REQUEST_ID: 'x-request-id',
  TENANT_ID: 'x-tenant-id',
  IDEMPOTENCY_KEY: 'idempotency-key',
  CORRELATION_ID: 'x-correlation-id',
} as const;
