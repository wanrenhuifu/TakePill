import { useState } from 'react';
import type { UiAnalysis } from '../state/useAppStore';
import { RiskBadge } from './RiskBadge';

export function QuickCheck({ canCheck, canUseImage, visionHint, onOpenSettings, onStart, onImage, result, candidateId, onInvalidate, onAdd, onDiscuss }: {
  canCheck: boolean; canUseImage: boolean; visionHint?: string; onOpenSettings?: () => void;
  onStart: (name: string) => void; onImage: (blob: Blob) => void; result: UiAnalysis | null; candidateId?: string;
  onInvalidate: () => void; onAdd: () => void; onDiscuss: (text: string) => void;
}) {
  const [name, setName] = useState('');
  const findings = result?.report.findings.filter(finding => candidateId && finding.itemIds.includes(candidateId)) ?? [];
  const other = (result?.report.findings.length ?? 0) - findings.length;
  return <section className="pc-quick" onPaste={event => {
    const file = Array.from(event.clipboardData.files).find(item => item.type.startsWith('image/'));
    if (file && canCheck) { event.preventDefault(); onImage(file); }
  }}>
    <div className="drop-zone">
      <strong>把药盒或商品详情页带来核对</strong>
      {canUseImage
        ? <><span>可上传图片，也可在此按 Ctrl+V 粘贴截图。</span><label className="button button-secondary file-button">选择图片<input type="file" accept="image/*" disabled={!canCheck} onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) onImage(file); }} /></label></>
        : <>
            <span>{visionHint ?? '识图未启用。可以先手动填写药名和活性成分。'}</span>
            {onOpenSettings && <button type="button" className="button button-secondary" onClick={onOpenSettings}>前往模型设置</button>}
          </>}
    </div>
    <form className="quick-actions" onSubmit={event => { event.preventDefault(); if (canCheck && name.trim()) onStart(name.trim()); }}>
      <label>药名或商品名<input value={name} onChange={event => { setName(event.target.value); onInvalidate(); }} placeholder="例如：复方感冒片" /></label>
      <button className="button button-primary" disabled={!canCheck || !name.trim()}>核对药品信息</button>
    </form>
    <p className="muted">这次检查不会写入正式药箱。</p>
    {result && <section className="quick-result" aria-label="买前检查结果"><div className="panel-heading"><h2>假设加入后的整箱风险</h2><RiskBadge level={result.report.overallRisk} /></div>
      <p className="muted">核对时间：{new Date(result.report.calculatedAt).toLocaleString()} · 规则 {result.report.versions?.ruleVersion ?? '未知'} · 药库 {result.report.versions?.databaseVersion ?? '未知'}</p>
      {result.warnings.map((message, index) => <p className="warning-card" key={index}>{message}</p>)}
      <h3>与候选药品有关的发现</h3>{findings.length === 0 && <p className="muted">未生成候选药品的单独发现，不代表已排除风险。</p>}
      <div className="finding-list">
        {findings.map(finding => <article className="finding-row" key={finding.id}><RiskBadge level={finding.assessment.level} /><div><strong>{finding.subject}</strong><p>{finding.assessment.reason}</p><small>{finding.assessment.evidenceIds.map(id => `[${id}]`).join(' ')}</small></div></article>)}
      </div>
      {result.report.dailyDoses.filter(dose => dose.contributions.some(item => item.itemId === candidateId)).map(dose => <p className="muted" key={dose.ingredient}>{dose.ingredient} 日累计：{dose.status === 'UNKNOWN' ? dose.reason : `${dose.total.amount} ${dose.total.unit} / 参考上限 ${dose.limit.amount} ${dose.limit.unit}`}</p>)}
      {other > 0 && <p className="muted">另有 {other} 条原药箱发现计入整箱风险，并非候选药品单独引起。</p>}
      <details className="pc-details"><summary>查看核对依据</summary>{result.evidence.items.map(e => <p key={e.id}>[{e.id}] {e.title} · {e.sourceReference}：{e.excerpt}</p>)}</details>
      <div className="pc-actions"><button type="button" className="button button-secondary" onClick={() => { setName(''); onInvalidate(); }}>取消并清除候选</button><button type="button" className="button button-primary" onClick={onAdd}>加入当前药箱</button><button type="button" className="button button-secondary" onClick={() => onDiscuss(name ? `请帮我核对 ${name} 与当前药箱的组合风险。` : '请帮我核对这次买前检查的组合风险。')}>带入新对话追问</button></div>
    </section>}
  </section>;
}
