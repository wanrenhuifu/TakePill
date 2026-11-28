import { HumanConfirmationCardSchema, type ExtractionDraft, type HumanConfirmationCard } from '@takepill/shared';

export function createConfirmationCard(id: string, source: 'IMAGE' | 'MANUAL', draft: ExtractionDraft): HumanConfirmationCard {
  return HumanConfirmationCardSchema.parse({ id, source, draft });
}
