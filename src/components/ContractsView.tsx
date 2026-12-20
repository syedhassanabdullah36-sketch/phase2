import { useState } from 'react';
import { Play } from 'lucide-react';

type ContractTab = 'rest' | 'events' | 'sync' | 'rbac';

const SAMPLE_ENDPOINTS = [
  { path: '/api/health', label: 'GET /api/health', note: 'Live server and DB status' },
  { path: '/api/v1/foundation', label: 'GET /api/v1/foundation', note: 'Manifests and rules' },
  {
    path: '/api/v1/core-distribution/manifest',
    label: 'GET /api/v1/core-distribution/manifest',
    note: 'Domain boundary descriptor',
  },
  {
    path: '/api/v1/core-distribution/orders',
    label: 'GET /api/v1/core-distribution/orders',
    note: 'Expected 501 placeholder',
  },
] as const;

const CONTRACT_SNIPPETS: Record<ContractTab, { title: string; summary: string; code: string }> = {
  rest: {
    title: 'REST response envelope',
    summary: 'All API endpoints return a consistent discriminated union carrying correlation metadata.',
    code: `interface ApiSuccess<TData> {
  readonly ok: true;
  readonly data: TData;
  readonly meta: {
    readonly requestId: string;
    readonly timestamp: string;
    readonly apiVersion: 'v1';
    readonly tenantId?: string;
  };
}

interface ApiError {
  readonly ok: false;
  readonly error: {
    readonly code: ApiErrorCode;
    readonly message: string;
    readonly details?: Record<string, string | number | boolean | null>;
  };
  readonly meta: ApiMeta;
}`,
  },
  events: {
    title: 'Domain event envelope',
    summary: 'Cross-domain messages include tenant scope, idempotency key, schema version, and causation links.',
    code: `interface DomainEventEnvelope<TType extends string, TPayload> {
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
}`,
  },
  sync: {
    title: 'Offline SQLite to PostgreSQL sync envelope',
    summary: 'Offline mutations are buffered with checksums, base versions, and explicit conflict policy.',
    code: `interface SyncEnvelope<TPayload> {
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
  readonly conflictPolicy:
    | 'SERVER_AUTHORITATIVE_REJECT'
    | 'MANUAL_REVIEW'
    | 'IDEMPOTENT_REPLAY';
  readonly state: SyncOperationState;
  readonly payload: TPayload;
}`,
  },
  rbac: {
    title: 'RBAC, tenant isolation, and AI guard',
    summary: 'Fail-closed evaluation rejects cross-tenant requests and any state-mutating AI actor request.',
    code: `export function evaluateGovernanceGuard(req: RbacEvaluationRequest) {
  if (req.principal.tenantId !== req.targetTenantId) {
    return { allowed: false, reason: 'Cross-tenant access denied.' };
  }
  if (req.principal.actorKind === 'ai_agent' && req.isStateMutating) {
    return {
      allowed: false,
      reason: 'AI actors operate under advisory_only authority.',
    };
  }
  if (!req.principal.permissions.includes(req.requiredPermission)) {
    return { allowed: false, reason: 'Missing required permission.' };
  }
  return { allowed: true, reason: 'Authorized within scope.' };
}`,
  },
};

export function ContractsView() {
  const [activeTab, setActiveTab] = useState<ContractTab>('rest');
  const [probePath, setProbePath] = useState<string>('/api/health');
  const [probeLoading, setProbeLoading] = useState(false);
  const [probeResult, setProbeResult] = useState<{
    status: number;
    requestId: string;
    body: string;
  } | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  async function runProbe(path: string) {
    setProbePath(path);
    setProbeLoading(true);
    setProbeError(null);
    try {
      const response = await fetch(path);
      const requestId = response.headers.get('x-request-id') ?? 'not-present';
      const json: unknown = await response.json();
      setProbeResult({
        status: response.status,
        requestId,
        body: JSON.stringify(json, null, 2),
      });
    } catch (err) {
      setProbeError(err instanceof Error ? err.message : 'Request failed.');
      setProbeResult(null);
    } finally {
      setProbeLoading(false);
    }
  }

  const activeContract = CONTRACT_SNIPPETS[activeTab];

  return (
    <div className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          API and event contracts
        </h1>
        <p className="text-sm text-slate-600 max-w-2xl">
          Shared TypeScript interfaces enforce consistent envelopes across Express routes,
          event-driven domain communication, and offline synchronization.
        </p>
      </header>

      <section className="space-y-4">
        <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-md">
          {(
            [
              { id: 'rest', label: 'REST Envelope' },
              { id: 'events', label: 'Domain Events' },
              { id: 'sync', label: 'Sync & Idempotency' },
              { id: 'rbac', label: 'RBAC & Tenant' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                activeTab === tab.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="border border-slate-200 bg-white rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-slate-900">{activeContract.title}</h2>
            <p className="mt-1 text-xs text-slate-600">{activeContract.summary}</p>
          </div>
          <pre className="p-5 text-xs font-mono leading-relaxed text-slate-800 bg-slate-50/60 overflow-x-auto m-0">
            <code>{activeContract.code}</code>
          </pre>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Live endpoint check</h2>
        <p className="text-xs text-slate-600">
          Issue a real request against the running Express backend to inspect status codes,
          request ID headers, and JSON envelopes.
        </p>

        <div className="border border-slate-200 bg-white rounded-lg divide-y divide-slate-200">
          {SAMPLE_ENDPOINTS.map((endpoint) => (
            <div
              key={endpoint.path}
              className="px-4 py-3 flex flex-wrap items-center justify-between gap-3"
            >
              <div>
                <div className="text-xs font-mono font-medium text-slate-900">
                  {endpoint.label}
                </div>
                <div className="text-xs text-slate-500 mt-0.5">{endpoint.note}</div>
              </div>
              <button
                type="button"
                onClick={() => void runProbe(endpoint.path)}
                disabled={probeLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                Send Request
              </button>
            </div>
          ))}
        </div>

        {probeError && (
          <div className="border border-red-200 bg-red-50/60 rounded-lg p-4 text-xs text-red-800">
            {probeError}
          </div>
        )}

        {probeResult && (
          <div className="border border-slate-200 bg-white rounded-lg overflow-hidden">
            <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-600">
              <span>
                {probePath} · HTTP {probeResult.status}
              </span>
              <span>X-Request-Id: {probeResult.requestId}</span>
            </div>
            <pre className="p-4 text-xs font-mono leading-relaxed text-slate-800 overflow-x-auto max-h-80 m-0">
              <code>{probeResult.body}</code>
            </pre>
          </div>
        )}
      </section>
    </div>
  );
}
