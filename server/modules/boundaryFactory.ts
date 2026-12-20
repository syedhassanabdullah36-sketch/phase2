/**
 * Helper to scaffold explicit Phase 2 domain boundary Express routers.
 * Domain business endpoints intentionally return 501 until schemas and
 * original DISTROVA integration contracts are reconciled.
 */

import { Router } from 'express';
import { ApiErrorCode } from '../../src/shared/api.ts';
import type { DomainManifest } from '../../src/shared/domains.ts';
import { sendError, sendSuccess } from '../middleware/requestContext.ts';

export interface DomainModuleBoundary {
  readonly manifest: DomainManifest;
  readonly router: Router;
}

export function createDomainBoundaryModule(manifest: DomainManifest): DomainModuleBoundary {
  const router = Router();

  router.get('/manifest', (req, res) => {
    sendSuccess(req, res, manifest);
  });

  router.all('*', (req, res) => {
    sendError(
      req,
      res,
      501,
      ApiErrorCode.NotImplemented,
      `${manifest.name} endpoints are intentionally not implemented in P1 Foundation.`,
      {
        domainId: manifest.id,
        eventNamespace: manifest.eventNamespace,
        aiAuthorityLevel: manifest.aiGovernance.level,
      },
    );
  });

  return { manifest, router };
}
