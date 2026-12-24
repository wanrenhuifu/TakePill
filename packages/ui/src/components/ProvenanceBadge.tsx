import type { IngredientProvenance } from '@takepill/shared';

export const PROVENANCE_LABELS: Record<IngredientProvenance, string> = {
  PACKAGE_INSERT_PHOTO: '拍说明书核实',
  COMMERCIAL_DB: '商业库核实',
  MODEL_MEMORY: '模型记忆（未核实）',
  USER_VERBAL: '用户口述（未核实）',
  UNKNOWN: '来源待核实',
};

export function ProvenanceBadge({ provenance }: { provenance?: IngredientProvenance }) {
  if (!provenance) return null;
  return (
    <span className="provenance-badge" data-provenance={provenance}>
      {PROVENANCE_LABELS[provenance]}
    </span>
  );
}
