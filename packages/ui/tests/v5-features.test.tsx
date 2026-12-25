import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { getExpiryStatus } from '../src/components/FamilyCabinet';
import { InlineCheckCard } from '../src/components/InlineCheckCard';
import { Settings } from '../src/components/Settings';
import { Shell } from '../src/components/Shell';

describe('v5 zero-friction UI features', () => {
  it('computes cabinet expiry traffic-light states accurately', () => {
    expect(getExpiryStatus(undefined, '2026-12-26')).toBeNull();
    expect(getExpiryStatus('2026-12-20', '2026-12-26')).toEqual({
      state: 'EXPIRED',
      daysOver: 6,
      label: '已过期 6 天',
    });
    expect(getExpiryStatus('2026-12-26', '2026-12-26')).toEqual({
      state: 'SOON',
      daysLeft: 0,
      label: '今天到期',
    });
    expect(getExpiryStatus('2027-01-10', '2026-12-26')).toEqual({
      state: 'SOON',
      daysLeft: 15,
      label: '剩 15 天到期',
    });
    expect(getExpiryStatus('2028-06-30', '2026-12-26')).toEqual({
      state: 'OK',
      daysLeft: 552,
      label: '有效期至 2028-06-30',
    });
  });

  it('renders InlineCheckCard with missing warnings, compound hint, and guest notice', () => {
    const html = renderToStaticMarkup(
      <InlineCheckCard
        drafts={[{
          productName: '999感冒灵（请核对药盒成分）',
          chineseGenericName: '999感冒灵',
          category: 'MEDICATION',
          frequency: { kind: 'UNKNOWN' },
          expiryDate: '2027-05-01',
          contraindicationExcerpts: ['常见版本含对乙酰氨基酚与氯苯那敏'],
          ingredients: [{
            labelName: '对乙酰氨基酚（常见含）',
            inn: 'acetaminophen',
            rxcui: null,
            dosePerIntake: null,
            provenance: 'MODEL_MEMORY',
          }],
        }]}
        notes={['离线识别草稿']}
        hasProfile={false}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(html).toContain('999感冒灵');
    expect(html).toContain('待补剂量/频次');
    expect(html).toContain('常见成分参考');
    expect(html).toContain('核对无误，开始查冲突');
    expect(html).toContain('2027-05-01');
    expect(html).toContain('当前未建档');
  });

  it('shows DeepSeek flash onboarding copy in Settings', () => {
    const html = renderToStaticMarkup(<Settings />);
    expect(html).toContain('DeepSeek');
    expect(html).toContain('deepseek-flash');
  });

  it('hides Demo Mode toggle and nudge when host sets allowDemoMode: false (Desktop)', () => {
    const html = renderToStaticMarkup(<Shell db={null} host={{ allowDemoMode: false }} />);
    expect(html).not.toContain('免 Key Demo');
    expect(html).not.toContain('进入免 Key 模拟体验');
  });
});
