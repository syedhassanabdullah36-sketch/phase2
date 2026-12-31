/**
 * DISTROVA F2.04 — Deterministic Runtime Dependency Graph & Analysis.
 *
 * Single authoritative graph builder & validator reused by F2.02 bootstrap
 * and F2.03 Composition Root (zero duplicate topological sorting logic).
 *
 * Guarantees:
 *   - Pure, immutable, deterministic graph construction (zero global state,
 *     zero import-time side effects, zero non-deterministic ordering).
 *   - Represents nodes, edges, ownership, process-role eligibility, optional
 *     DI lifetime / disposal ownership metadata, and parallelizable layers.
 *   - Validates missing dependencies, circular dependencies (with exact
 *     deterministic cycle path), duplicate/conflicting ownership, invalid
 *     roles, invalid edges, and captive-dependency mismatches before init.
 *   - Computes deterministic topological order (Kahn's algorithm with
 *     lexicographical tie-breaking) and explicit execution waves so independent
 *     components carry zero unnecessary ordering constraints.
 *   - Produces structured dependency-path and transitive-dependent queries
 *     for failure diagnostics.
 */

import {
  SUPPORTED_PROCESS_ROLES,
  type F1FailureClassification,
  type ProcessRole,
} from './types.ts';
import type {
  ComponentLifetime,
  DiRegistrationSummary,
  DisposalOwnership,
} from './container.ts';

export type DependencyGraphErrorCode =
  | 'GRAPH_INVALID_ROLE'
  | 'GRAPH_INVALID_NODE'
  | 'GRAPH_DUPLICATE_COMPONENT'
  | 'GRAPH_OWNERSHIP_CONFLICT'
  | 'GRAPH_MISSING_DEPENDENCY'
  | 'GRAPH_CIRCULAR_DEPENDENCY'
  | 'GRAPH_INVALID_EDGE'
  | 'GRAPH_LIFETIME_MISMATCH';

export interface DependencyGraphNodeInput {
  readonly id: string;
  readonly ownerId: string;
  readonly allowedRoles: readonly ProcessRole[];
  readonly dependencies: readonly string[];
  readonly initRequired?: boolean;
}

export interface DependencyGraphNode {
  readonly id: string;
  readonly ownerId: string;
  readonly allowedRoles: readonly ProcessRole[];
  readonly dependencies: readonly string[];
  readonly dependents: readonly string[];
  readonly inDegree: number;
  readonly layer: number;
  readonly initRequired: boolean;
  readonly lifetime?: ComponentLifetime;
  readonly disposalOwnership?: DisposalOwnership;
}

export interface DependencyGraphEdge {
  readonly from: string;
  readonly to: string;
}

export interface DependencyGraphDiagnostics {
  readonly failedComponentId: string;
  readonly failedPhase: string;
  readonly dependencyPath: readonly string[];
  readonly blockedDependents: readonly string[];
  readonly cleanupAttemptedOrder: readonly string[];
  readonly cleanupFailureCount: number;
}

export interface RuntimeDependencyGraph {
  readonly role: ProcessRole;
  readonly nodes: readonly DependencyGraphNode[];
  readonly edges: readonly DependencyGraphEdge[];
  readonly roots: readonly string[];
  readonly leaves: readonly string[];
  readonly executionOrder: readonly string[];
  readonly executionLayers: readonly (readonly string[])[];
}

export interface BuildDependencyGraphInput {
  readonly role: ProcessRole;
  readonly components: readonly DependencyGraphNodeInput[];
  readonly diSummaries?: readonly DiRegistrationSummary[];
  readonly allowedOwners?: ReadonlySet<string>;
}

export class DependencyGraphError extends Error {
  readonly code: DependencyGraphErrorCode;
  readonly classification: F1FailureClassification;
  readonly componentId?: string;
  readonly ownerId?: string;
  readonly dependencyPath?: readonly string[];

  constructor(
    code: DependencyGraphErrorCode,
    classification: F1FailureClassification,
    message: string,
    options: {
      readonly componentId?: string;
      readonly ownerId?: string;
      readonly dependencyPath?: readonly string[];
    } = {},
  ) {
    super(message);
    this.name = 'DependencyGraphError';
    this.code = code;
    this.classification = classification;
    this.componentId = options.componentId;
    this.ownerId = options.ownerId;
    this.dependencyPath = options.dependencyPath;
  }
}

const VALID_ROLES = new Set<string>(SUPPORTED_PROCESS_ROLES);
const LIFETIME_RANK: Readonly<Record<ComponentLifetime, number>> = Object.freeze({
  transient: 1,
  scoped: 2,
  singleton: 3,
});

const isValidRole = (role: string): role is ProcessRole => VALID_ROLES.has(role);

function fail(
  code: DependencyGraphErrorCode,
  classification: F1FailureClassification,
  message: string,
  options?: {
    readonly componentId?: string;
    readonly ownerId?: string;
    readonly dependencyPath?: readonly string[];
  },
): never {
  throw new DependencyGraphError(code, classification, message, options);
}

/**
 * Builds, validates, and topologically orders an immutable runtime dependency
 * graph for the specified process role.
 */
export function buildRuntimeDependencyGraph(
  input: BuildDependencyGraphInput,
): RuntimeDependencyGraph {
  const { role, components, diSummaries = [], allowedOwners } = input;
  if (!isValidRole(role)) {
    fail('GRAPH_INVALID_ROLE', 'VALIDATION', `Unsupported process role: "${String(role)}".`);
  }
  if (!Array.isArray(components)) {
    fail('GRAPH_INVALID_NODE', 'VALIDATION', 'Graph components input must be an array.');
  }

  // Index optional DI registration summaries for cross-check enrichment
  const diById = new Map<string, DiRegistrationSummary>();
  for (const summary of diSummaries) {
    if (!summary || typeof summary.id !== 'string' || !summary.id.trim()) {
      fail('GRAPH_INVALID_NODE', 'VALIDATION', 'DI summary requires a non-empty string id.');
    }
    if (diById.has(summary.id)) {
      fail('GRAPH_DUPLICATE_COMPONENT', 'CONFLICT', `Duplicate DI summary id: "${summary.id}".`, {
        componentId: summary.id,
      });
    }
    diById.set(summary.id, summary);
  }

  // Validate all component declarations and reject duplicates / ownership conflicts
  const allById = new Map<string, DependencyGraphNodeInput>();
  for (const comp of components) {
    if (!comp || typeof comp.id !== 'string' || !comp.id.trim()) {
      fail('GRAPH_INVALID_NODE', 'VALIDATION', 'Graph node requires a non-empty string id.');
    }
    if (typeof comp.ownerId !== 'string' || !comp.ownerId.trim()) {
      fail('GRAPH_INVALID_NODE', 'VALIDATION', `Graph node "${comp.id}" requires a non-empty ownerId.`, {
        componentId: comp.id,
      });
    }
    if (allowedOwners && !allowedOwners.has(comp.ownerId)) {
      fail(
        'GRAPH_OWNERSHIP_CONFLICT',
        'VALIDATION',
        `Graph node "${comp.id}" declares unknown ownerId "${comp.ownerId}".`,
        { componentId: comp.id, ownerId: comp.ownerId },
      );
    }
    if (!Array.isArray(comp.allowedRoles) || comp.allowedRoles.length === 0) {
      fail('GRAPH_INVALID_ROLE', 'VALIDATION', `Graph node "${comp.id}" requires allowedRoles.`, {
        componentId: comp.id,
        ownerId: comp.ownerId,
      });
    }
    for (const r of comp.allowedRoles) {
      if (!isValidRole(r)) {
        fail('GRAPH_INVALID_ROLE', 'VALIDATION', `Node "${comp.id}" declares invalid role "${String(r)}".`, {
          componentId: comp.id,
          ownerId: comp.ownerId,
        });
      }
    }
    if (!Array.isArray(comp.dependencies)) {
      fail('GRAPH_INVALID_EDGE', 'VALIDATION', `Node "${comp.id}" requires a dependencies array.`, {
        componentId: comp.id,
        ownerId: comp.ownerId,
      });
    }

    const existing = allById.get(comp.id);
    if (existing) {
      if (existing.ownerId !== comp.ownerId) {
        fail(
          'GRAPH_OWNERSHIP_CONFLICT',
          'CONFLICT',
          `Ownership conflict for "${comp.id}": "${existing.ownerId}" vs "${comp.ownerId}".`,
          { componentId: comp.id, ownerId: comp.ownerId },
        );
      }
      fail('GRAPH_DUPLICATE_COMPONENT', 'CONFLICT', `Duplicate graph node rejected: "${comp.id}".`, {
        componentId: comp.id,
        ownerId: comp.ownerId,
      });
    }

    const diMeta = diById.get(comp.id);
    if (diMeta && diMeta.ownerId !== comp.ownerId) {
      fail(
        'GRAPH_OWNERSHIP_CONFLICT',
        'CONFLICT',
        `Ownership conflict between component and DI registration for "${comp.id}": "${comp.ownerId}" vs "${diMeta.ownerId}".`,
        { componentId: comp.id, ownerId: comp.ownerId },
      );
    }

    allById.set(comp.id, comp);
  }

  // Filter strictly to components eligible for this process role
  const roleIds = [...allById.values()]
    .filter((c) => c.allowedRoles.includes(role))
    .map((c) => c.id)
    .sort();
  const roleSet = new Set<string>(roleIds);

  // Build normalized adjacency maps & validate edges
  const depsById = new Map<string, string[]>();
  const dependentsById = new Map<string, string[]>();
  for (const id of roleIds) {
    depsById.set(id, []);
    dependentsById.set(id, []);
  }

  for (const id of roleIds) {
    const comp = allById.get(id)!;
    const uniqueDeps = new Set<string>();
    for (const depId of comp.dependencies) {
      if (typeof depId !== 'string' || !depId.trim()) {
        fail('GRAPH_INVALID_EDGE', 'VALIDATION', `Node "${id}" declares an empty dependency id.`, {
          componentId: id,
          ownerId: comp.ownerId,
        });
      }
      if (depId === id) {
        fail('GRAPH_CIRCULAR_DEPENDENCY', 'VALIDATION', `Component "${id}" cannot depend on itself.`, {
          componentId: id,
          ownerId: comp.ownerId,
          dependencyPath: [id, id],
        });
      }
      if (!roleSet.has(depId)) {
        const existsElsewhere = allById.has(depId);
        fail(
          existsElsewhere ? 'GRAPH_INVALID_EDGE' : 'GRAPH_MISSING_DEPENDENCY',
          'VALIDATION',
          existsElsewhere
            ? `Node "${id}" (role "${role}") depends on "${depId}", which is not eligible for role "${role}".`
            : `Node "${id}" depends on missing component "${depId}".`,
          {
            componentId: id,
            ownerId: comp.ownerId,
            dependencyPath: [id, depId],
          },
        );
      }
      uniqueDeps.add(depId);
    }

    const consumerDi = diById.get(id);
    const sortedDeps = [...uniqueDeps].sort();
    depsById.set(id, sortedDeps);
    for (const depId of sortedDeps) {
      dependentsById.get(depId)!.push(id);
      const depDi = diById.get(depId);
      if (consumerDi && depDi && LIFETIME_RANK[depDi.lifetime] < LIFETIME_RANK[consumerDi.lifetime]) {
        fail(
          'GRAPH_LIFETIME_MISMATCH',
          'VALIDATION',
          `Lifetime mismatch: "${id}" (${consumerDi.lifetime}) cannot depend on shorter-lived "${depId}" (${depDi.lifetime}).`,
          {
            componentId: id,
            ownerId: comp.ownerId,
            dependencyPath: [id, depId],
          },
        );
      }
    }
  }

  for (const id of roleIds) {
    dependentsById.get(id)!.sort();
  }

  // Deterministic DFS cycle detection so cycle paths are reproducible across runs
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const detectCycle = (id: string, trail: string[]): void => {
    if (visited.has(id)) return;
    if (visiting.has(id)) {
      const cycleStart = trail.indexOf(id);
      const cyclePath = [...trail.slice(cycleStart), id];
      fail(
        'GRAPH_CIRCULAR_DEPENDENCY',
        'VALIDATION',
        `Circular dependency detected for role "${role}": ${cyclePath.join(' -> ')}.`,
        { componentId: id, dependencyPath: cyclePath },
      );
    }
    visiting.add(id);
    trail.push(id);
    for (const depId of depsById.get(id)!) {
      detectCycle(depId, trail);
    }
    trail.pop();
    visiting.delete(id);
    visited.add(id);
  };
  for (const id of roleIds) {
    detectCycle(id, []);
  }

  // Deterministic Kahn's topological sort (lexicographical tie-breaking)
  const inDegree = new Map<string, number>();
  for (const id of roleIds) {
    inDegree.set(id, depsById.get(id)!.length);
  }
  const queue = roleIds.filter((id) => inDegree.get(id) === 0).sort();
  const executionOrder: string[] = [];
  const layerById = new Map<string, number>();

  while (queue.length > 0) {
    const currentId = queue.shift()!;
    executionOrder.push(currentId);
    const deps = depsById.get(currentId)!;
    const layer = deps.length === 0 ? 0 : Math.max(...deps.map((d) => layerById.get(d)!)) + 1;
    layerById.set(currentId, layer);
    for (const consumerId of dependentsById.get(currentId)!) {
      const nextDeg = inDegree.get(consumerId)! - 1;
      inDegree.set(consumerId, nextDeg);
      if (nextDeg === 0) {
        queue.push(consumerId);
        queue.sort();
      }
    }
  }

  // Group nodes into parallelizable execution waves (independent components share a layer)
  const maxLayer = executionOrder.length === 0 ? -1 : Math.max(...layerById.values());
  const executionLayers: readonly (readonly string[])[] = Object.freeze(
    Array.from({ length: maxLayer + 1 }, (_, wave) =>
      Object.freeze(roleIds.filter((id) => layerById.get(id) === wave).sort()),
    ),
  );

  // Build frozen edges and nodes in deterministic sorted order
  const edges: DependencyGraphEdge[] = [];
  for (const fromId of roleIds) {
    for (const toId of dependentsById.get(fromId)!) {
      edges.push(Object.freeze({ from: fromId, to: toId }));
    }
  }

  const nodes: DependencyGraphNode[] = roleIds.map((id) => {
    const comp = allById.get(id)!;
    const deps = depsById.get(id)!;
    const dependents = dependentsById.get(id)!;
    const diMeta = diById.get(id);
    return Object.freeze({
      id,
      ownerId: comp.ownerId,
      allowedRoles: Object.freeze([...comp.allowedRoles]),
      dependencies: Object.freeze(deps),
      dependents: Object.freeze(dependents),
      inDegree: deps.length,
      layer: layerById.get(id)!,
      initRequired: comp.initRequired ?? true,
      ...(diMeta ? { lifetime: diMeta.lifetime, disposalOwnership: diMeta.disposalOwnership } : {}),
    });
  });

  const roots = Object.freeze(nodes.filter((n) => n.inDegree === 0).map((n) => n.id));
  const leaves = Object.freeze(nodes.filter((n) => n.dependents.length === 0).map((n) => n.id));

  return Object.freeze({
    role,
    nodes: Object.freeze(nodes),
    edges: Object.freeze(edges),
    roots,
    leaves,
    executionOrder: Object.freeze(executionOrder),
    executionLayers,
  });
}

/**
 * Computes all transitive dependents of a component in deterministic sorted order.
 * Used to identify components blocked when a dependency fails initialization.
 */
export function getTransitiveDependents(
  graph: RuntimeDependencyGraph,
  componentId: string,
): readonly string[] {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const start = nodeMap.get(componentId);
  if (!start) return [];
  const blocked = new Set<string>();
  const stack = [...start.dependents];
  while (stack.length > 0) {
    const nextId = stack.pop()!;
    if (blocked.has(nextId)) continue;
    blocked.add(nextId);
    const nextNode = nodeMap.get(nextId);
    if (nextNode) {
      for (const d of nextNode.dependents) stack.push(d);
    }
  }
  return Object.freeze([...blocked].sort());
}

/**
 * Computes the deterministic dependency chain from a root node down to componentId.
 */
export function getDependencyPath(
  graph: RuntimeDependencyGraph,
  componentId: string,
): readonly string[] {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  if (!nodeMap.has(componentId)) return [];
  const path: string[] = [componentId];
  let current = nodeMap.get(componentId)!;
  const seen = new Set<string>([componentId]);
  while (current.dependencies.length > 0) {
    const nextDep = current.dependencies[0];
    if (seen.has(nextDep)) break;
    seen.add(nextDep);
    path.unshift(nextDep);
    const depNode = nodeMap.get(nextDep);
    if (!depNode) break;
    current = depNode;
  }
  return Object.freeze(path);
}

/**
 * Returns true iff neither component transitively depends on the other
 * (i.e., they are independent and impose no ordering requirement on each other).
 */
export function areComponentsIndependent(
  graph: RuntimeDependencyGraph,
  componentA: string,
  componentB: string,
): boolean {
  if (componentA === componentB) return false;
  const depsOfA = new Set(getTransitiveDependents(graph, componentA));
  const depsOfB = new Set(getTransitiveDependents(graph, componentB));
  return !depsOfA.has(componentB) && !depsOfB.has(componentA);
}
