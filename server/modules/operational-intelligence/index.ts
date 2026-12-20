import { DomainId, getDomainManifest } from '../../../src/shared/index.ts';
import { createDomainBoundaryModule } from '../boundaryFactory.ts';

export const operationalIntelligenceModule = createDomainBoundaryModule(
  getDomainManifest(DomainId.OperationalIntelligence),
);
