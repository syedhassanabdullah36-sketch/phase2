import { DomainId, getDomainManifest } from '../../../src/shared/index.ts';
import { createDomainBoundaryModule } from '../boundaryFactory.ts';

export const commercialIntelligenceModule = createDomainBoundaryModule(
  getDomainManifest(DomainId.CommercialIntelligence),
);
