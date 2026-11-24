import { HumanConfirmationCardSchema, type ExtractionDraft, type HumanConfirmationCard } from '@pillclear/shared';

export function createConfirmationCard(id: string, source: 'IMAGE' | 'MANUAL', draft: ExtractionDraft): HumanConfirmationCard {
  return HumanConfirmationCardSchema.parse({ id, source, draft });
}
