import type { DomainModuleBoundary } from './boundaryFactory.ts';
import { coreDistributionModule } from './core-distribution/index.ts';
import { commercialIntelligenceModule } from './commercial-intelligence/index.ts';
import { operationalIntelligenceModule } from './operational-intelligence/index.ts';
import { digitalOperationsModule } from './digital-operations/index.ts';
import { controlReliabilityModule } from './control-reliability/index.ts';

export const DOMAIN_MODULES: readonly DomainModuleBoundary[] = [
  coreDistributionModule,
  commercialIntelligenceModule,
  operationalIntelligenceModule,
  digitalOperationsModule,
  controlReliabilityModule,
] as const;
