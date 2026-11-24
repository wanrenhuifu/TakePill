import type { UiAnalysis } from '../state/useAppStore';

/** The caller must verify that this linked evidence explicitly gives a spacing instruction. */
export interface SourcedSpacingNote {
  findingId: string;
  evidenceId: string;
}

interface SpacingScheduleProps {
  analysis: UiAnalysis | null;
  spacingNotes?: readonly SourcedSpacingNote[];
}

export function SpacingSchedule({ analysis, spacingNotes = [] }: SpacingScheduleProps) {
  const notesByFinding = new Map<string, Set<string>>();
  for (const { findingId, evidenceId } of spacingNotes) {
    const ids = notesByFinding.get(findingId) ?? new Set<string>();
    ids.add(evidenceId);
    notesByFinding.set(findingId, ids);
  }
  const evidenceById = new Map(analysis?.evidence.items.map((item) => [item.id, item]));
  const notes = analysis?.report.findings.flatMap((finding) => {
    const selected = new Set(notesByFinding.get(finding.id));
    if (finding.spacing) selected.add(finding.spacing.evidenceId);
    if (finding.assessment.level !== 'MODERATE') return [];
    return [...selected].flatMap((id) => {
      const evidence = evidenceById.get(id);
      return evidence && finding.assessment.evidenceIds.includes(id) ? [{ finding, evidence }] : [];
    });
  }) ?? [];

  return (
    <section className="panel stack">
      <div className="panel-heading">
        <div>
          <h2>错峰服药时间表</h2>
          <p>只展示有明确出处的餐时和间隔提示，不替你更改处方时间。</p>
        </div>
      </div>
      {notes.length === 0 ? (
        <div className="empty-state compact">
          <h3>{analysis ? '本次结果没有可展示的错峰依据' : '尚未生成药箱体检结果'}</h3>
          <p>{analysis ? '黄灯不一定需要错峰；缺少明确依据时，请按处方或说明书用药，有疑问请咨询药师。' : '请先完成一次药箱体检；体检结果不一定包含明确的错峰依据。'}</p>
        </div>
      ) : (
        <>
          <ul className="handoff-risks">
            {notes.map(({ finding, evidence }) => (
              <li key={JSON.stringify([finding.id, evidence.id])}>
                <div>
                  <strong>{finding.subject}</strong>
                  {finding.spacing && finding.spacing.evidenceId === evidence.id ? (
                    <ul className="timeline" aria-label="一天的错峰核对提示">
                      <li><strong>早上：</strong>{finding.spacing.morningNote}</li>
                      <li><strong>中午：</strong>如计划在午餐时服用碳酸钙，先核对是否已满足间隔。</li>
                      <li><strong>晚上：</strong>如果处方另有服用时段，仍按间隔核对，不自动调到晚餐。</li>
                      <li><strong>睡前：</strong>不新增睡前剂次；如处方安排在睡前，同样核对间隔。</li>
                      <li><strong>间隔要求：</strong>{finding.spacing.otherMedicationNote}</li>
                    </ul>
                  ) : <p>{evidence.excerpt}</p>}
                  <p>[{evidence.id}] {evidence.title} · {evidence.source} · {evidence.sourceReference}</p>
                  {evidence.source === 'OPENFDA_FAERS' && <p>{evidence.limitation}</p>}
                </div>
              </li>
            ))}
          </ul>
          <p className="disclaimer">请与医生或药师核对具体用药时间，不要自行调整处方。</p>
        </>
      )}
    </section>
  );
}
