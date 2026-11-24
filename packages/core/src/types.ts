import type { z } from 'zod';
import type { ActiveIngredientSchema, CabinetItemSchema, ConflictReportSchema, DoseSchema, EvidencePackSchema, FamilyProfileSchema } from '@pillclear/shared';

export type ActiveIngredient = z.infer<typeof ActiveIngredientSchema>;
export type CabinetItem = z.infer<typeof CabinetItemSchema>;
export type ConflictReport = z.infer<typeof ConflictReportSchema>;
export type Dose = z.infer<typeof DoseSchema>;
export type EvidencePack = z.infer<typeof EvidencePackSchema>;
export type FamilyProfile = z.infer<typeof FamilyProfileSchema>;

export type DatabaseSeverity = 'MAJOR' | 'MODERATE' | 'MINOR' | 'UNKNOWN';
export interface DatabaseDrug { id: number; source: string; sourceId: string; name: string; normalizedName: string; }
export interface DatabaseInteraction { drugAId: number; drugBId: number; severity: DatabaseSeverity; source: string; relation: string; sourceRecord: string; evidenceText: string | null; }
export interface DatabaseReader {
  findDrugsByName(name: string): readonly DatabaseDrug[];
  findInteractions(drugAId: number, drugBId: number): readonly DatabaseInteraction[];
  close(): void;
}
