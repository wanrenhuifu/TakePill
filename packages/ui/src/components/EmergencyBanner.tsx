import { useState } from 'react';
import { Copy, PhoneCall, UserRound } from 'lucide-react';
import { buildEmergencyHandoverCard } from '@takepill/core/browser';
import type {
  CabinetItem,
  EmergencyActionAdapter,
  FamilyProfile,
  FsmState,
} from '@takepill/shared';
import { RiskBadge } from './RiskBadge';

export interface EmergencyBannerProps {
  state: Extract<FsmState, { status: 'BLOCKED' }>;
  profile?: FamilyProfile;
  cabinet?: readonly CabinetItem[];
  triggerSummary?: string;
  emergencyAdapter?: EmergencyActionAdapter;
}

export function EmergencyBanner({
  state,
  profile,
  cabinet,
  triggerSummary,
  emergencyAdapter,
}: EmergencyBannerProps) {
  const [copyStatus, setCopyStatus] = useState('');
  const isAcuteEmergency = state.reason === 'ACUTE_SYMPTOMS' || state.reason === 'SUSPECTED_OVERDOSE';
  const handoverCard = isAcuteEmergency && profile
    ? buildEmergencyHandoverCard({
      profile,
      cabinet: cabinet ?? [],
      reason: state.reason,
      triggerSummary: triggerSummary?.trim() || state.guidance,
    })
    : null;

  async function handleDial(phoneNumber: string) {
    if (!emergencyAdapter) return;
    await emergencyAdapter.openDialer(phoneNumber);
  }

  async function handleCopyHandover() {
    if (!handoverCard) return;
    try {
      if (emergencyAdapter) {
        await emergencyAdapter.copyHandoverText(handoverCard.plainTextForWeChat);
      } else if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(handoverCard.plainTextForWeChat);
      } else {
        setCopyStatus('当前环境不支持自动复制，请展开下方全文手动复制。');
        return;
      }
      setCopyStatus('已复制急救交接卡，可直接粘贴发给微信联系人或急诊医生。');
    } catch {
      setCopyStatus('未能自动复制，请展开下方全文手动复制。');
    }
  }

  return (
    <div className="critical-banner" role="alert">
      <div className="emergency-banner-head">
        <RiskBadge level={state.risk} />
        <strong>安全规则已拦截</strong>
        <span>{state.guidance}</span>
      </div>
      {isAcuteEmergency && (
        <div className="emergency-actions">
          <div className="emergency-action-row">
            <a
              className="button button-emergency"
              href="tel:120"
              onClick={(event) => {
                if (!emergencyAdapter) return;
                event.preventDefault();
                void handleDial('120');
              }}
            >
              <PhoneCall size={16} aria-hidden="true" />
              拨打 120（仅唤起拨号盘）
            </a>
            {handoverCard?.emergencyContacts.map((contact, index) => (
              contact.phone ? (
                <a
                  key={`${contact.name}-${index}`}
                  className="button button-secondary"
                  href={`tel:${contact.phone}`}
                  onClick={(event) => {
                    if (!emergencyAdapter) return;
                    event.preventDefault();
                    void handleDial(contact.phone!);
                  }}
                >
                  <UserRound size={16} aria-hidden="true" />
                  联系 {contact.name}（{contact.phone}）
                </a>
              ) : (
                <span key={`${contact.name}-${index}`} className="pill">
                  紧急联系人：{contact.name}{contact.wechatNote ? `（${contact.wechatNote}）` : ''}
                </span>
              )
            ))}
            {handoverCard && (
              <button type="button" className="button button-secondary" onClick={() => void handleCopyHandover()}>
                <Copy size={16} aria-hidden="true" />
                复制急救交接卡（发微信/给医生）
              </button>
            )}
          </div>
          {copyStatus && <p className="emergency-copy-status" role="status">{copyStatus}</p>}
          {handoverCard && (
            <details className="pc-details emergency-card-preview">
              <summary>查看急救交接卡全文</summary>
              <pre>{handoverCard.plainTextForWeChat}</pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
