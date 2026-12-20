/**
 * Server-side typed environment configuration loader.
 * Contains no embedded secrets and rejects invalid runtime authority modes.
 */

import { AiAuthorityLevel } from '../../src/shared/constants.ts';

export interface PostgresEnvConfig {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly passwordConfigured: boolean;
  readonly ssl: boolean;
  readonly isConfigured: boolean;
}

export interface SqliteOfflineEnvConfig {
  readonly filePath: string;
}

export interface ServerEnvConfig {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly port: number;
  readonly allowedOrigins: readonly string[];
  readonly aiAuthorityMode: AiAuthorityLevel.AdvisoryOnly;
  readonly postgres: PostgresEnvConfig;
  readonly sqliteOffline: SqliteOfflineEnvConfig;
}

const STRICT_UINT_PATTERN = /^\d+$/;

function parsePort(raw: string | undefined, fallback: number, varName: string): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!STRICT_UINT_PATTERN.test(trimmed)) {
    throw new Error(`Invalid ${varName} port value: "${raw}"`);
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(`Invalid ${varName} port value: "${raw}"`);
  }
  return parsed;
}

function parseBoolean(raw: string | undefined, fallback: boolean, varName: string): boolean {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1') {
    return true;
  }
  if (normalized === 'false' || normalized === '0') {
    return false;
  }
  throw new Error(`Invalid ${varName} boolean value: "${raw}"`);
}

function parseNodeEnv(raw: string | undefined): 'development' | 'test' | 'production' {
  if (raw === undefined || raw.trim() === '') {
    return 'development';
  }
  const normalized = raw.trim();
  if (normalized === 'production' || normalized === 'test' || normalized === 'development') {
    return normalized;
  }
  throw new Error(
    `Invalid NODE_ENV value: "${raw}". Expected "development", "test", or "production".`,
  );
}

function parseAllowedOrigins(raw: string | undefined): readonly string[] {
  if (!raw || raw.trim() === '') {
    return [];
  }

  const origins: string[] = [];
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (trimmed.length === 0 || trimmed === '*') {
      continue;
    }

    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid ALLOWED_ORIGINS entry: "${trimmed}"`);
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Unsupported ALLOWED_ORIGINS protocol in: "${trimmed}"`);
    }

    if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '') {
      throw new Error(`ALLOWED_ORIGINS entry must be an origin without path/query/hash: "${trimmed}"`);
    }

    origins.push(parsed.origin);
  }

  return origins;
}

function parseSqlitePath(raw: string | undefined): string {
  if (raw === undefined) {
    return './data/distrova-offline.sqlite';
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error('SQLITE_OFFLINE_PATH cannot be empty when explicitly provided.');
  }
  if (trimmed.includes('\0')) {
    throw new Error('SQLITE_OFFLINE_PATH cannot contain null bytes.');
  }
  return trimmed;
}

export function loadServerEnv(env: NodeJS.ProcessEnv = process.env): ServerEnvConfig {
  const rawAiMode = (env.AI_AUTHORITY_MODE ?? AiAuthorityLevel.AdvisoryOnly).trim();
  if (rawAiMode !== AiAuthorityLevel.AdvisoryOnly) {
    throw new Error(
      `Unsupported AI_AUTHORITY_MODE "${rawAiMode}". Foundation requires "${AiAuthorityLevel.AdvisoryOnly}".`,
    );
  }

  const allowedOrigins = parseAllowedOrigins(env.ALLOWED_ORIGINS);

  const pgHost = (env.POSTGRES_HOST ?? 'localhost').trim();
  const pgPort = parsePort(env.POSTGRES_PORT, 5432, 'POSTGRES_PORT');
  const pgDb = (env.POSTGRES_DB ?? 'distrova_phase2_dev').trim();
  const pgUser = (env.POSTGRES_USER ?? '').trim();
  const pgPassword = env.POSTGRES_PASSWORD ?? '';
  const pgSsl = parseBoolean(env.POSTGRES_SSL, false, 'POSTGRES_SSL');

  return {
    nodeEnv: parseNodeEnv(env.NODE_ENV),
    port: parsePort(env.PORT, 3000, 'PORT'),
    allowedOrigins,
    aiAuthorityMode: AiAuthorityLevel.AdvisoryOnly,
    postgres: {
      host: pgHost,
      port: pgPort,
      database: pgDb,
      user: pgUser,
      passwordConfigured: pgPassword.length > 0,
      ssl: pgSsl,
      isConfigured: pgUser.length > 0 && pgPassword.length > 0 && pgDb.length > 0,
    },
    sqliteOffline: {
      filePath: parseSqlitePath(env.SQLITE_OFFLINE_PATH),
    },
  };
}
