import type { RiskLevel } from '@pillclear/shared';
import { riskLabel } from '../state/useAppStore';

const styles: Record<RiskLevel, string> = { HIGH: 'risk-high', MODERATE: 'risk-moderate', LOW_SAFE: 'risk-safe', UNKNOWN: 'risk-unknown' };
export function RiskBadge({ level }: { level: RiskLevel }) { return <span className={`risk-badge ${styles[level]}`} aria-label={`风险等级：${riskLabel[level]}`}>{riskLabel[level]}</span>; }
