import { DomainId, getDomainManifest } from '../../../src/shared/index.ts';
import { createDomainBoundaryModule } from '../boundaryFactory.ts';

export const digitalOperationsModule = createDomainBoundaryModule(
  getDomainManifest(DomainId.DigitalOperations),
);
