import type { z } from 'zod';
import type {
  ActiveIngredientSchema, CabinetItemSchema, ConflictReportSchema,
  DatabaseDrug, DatabaseInteraction, DatabaseMetadata, DatabaseReader, DatabaseSeverity,
  DoseSchema, EvidencePackSchema, FamilyProfileSchema,
  SourceEvidenceAdapter, SourceEvidenceRequest, SourceEvidenceResult,
} from '@takepill/shared';

export type {
  DatabaseDrug, DatabaseInteraction, DatabaseMetadata, DatabaseReader, DatabaseSeverity,
  SourceEvidenceAdapter, SourceEvidenceRequest, SourceEvidenceResult,
};

export type ActiveIngredient = z.infer<typeof ActiveIngredientSchema>;
export type CabinetItem = z.infer<typeof CabinetItemSchema>;
export type ConflictReport = z.infer<typeof ConflictReportSchema>;
export type Dose = z.infer<typeof DoseSchema>;
export type EvidencePack = z.infer<typeof EvidencePackSchema>;
export type FamilyProfile = z.infer<typeof FamilyProfileSchema>;
