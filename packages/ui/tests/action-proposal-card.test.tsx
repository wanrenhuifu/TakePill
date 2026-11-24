import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ActionProposalBatchSchema } from '@pillclear/shared';
import { ActionProposalCard } from '../src/components/ActionProposalCard';
import { actionExamples, buildActionExample, demoProposalCabinet } from '../src/demo/action-examples';

const props = () => ({ onConfirm: vi.fn(async () => {}), onCancel: vi.fn(async () => {}), onDownload: vi.fn() });

describe('ActionProposalCard', () => {
  it('renders one form containing the checks and editable fields without invoking callbacks', () => {
    const callbacks = props();
    const batch = buildActionExample(actionExamples[0], 'test-batch', '2026-11-24');
    const html = renderToStaticMarkup(<ActionProposalCard batch={batch} status="pending" {...callbacks} />);
    expect(html.match(/<form\b/g)).toHaveLength(1);
    expect(html).toContain('成员名称');
    expect(html).toContain('慢性病条目');
    expect(html).toContain('单次剂量');
    expect(html).toContain('剂量单位');
    expect(html).toContain('开始日期');
    expect(html).toContain('value="08:00"');
    expect(html).toContain('持续天数');
    expect(html).toContain('提醒备注');
    expect(html).toContain('确认执行（3 项）');
    expect(callbacks.onConfirm).not.toHaveBeenCalled();
    expect(callbacks.onCancel).not.toHaveBeenCalled();
    expect(callbacks.onDownload).not.toHaveBeenCalled();
  });

  it('identifies pinned local removal records without rendering target editors', () => {
    const [item] = demoProposalCabinet;
    if (!item) throw new Error('缺少演示药箱记录');
    const batch = ActionProposalBatchSchema.parse({ batchId: 'remove', summary: '移除记录', warnings: [], actions: [
      { actionId: 'remove-first', type: 'remove_cabinet_item', member: { scope: 'current' }, target: { itemId: item.id } },
    ] });
    const html = renderToStaticMarkup(<ActionProposalCard batch={batch} status="pending" targetItems={[item]} {...props()} />);
    expect(html).toContain(`记录编号：${item.id}`);
    expect(html).toContain('只移除此成员的本地药箱记录，不代表停药');
    expect(html).not.toContain('<select');
    expect(html.match(/<input\b/g)).toHaveLength(1);
  });

  it('shows ambiguities instead of picking a same-name target', () => {
    const [item] = demoProposalCabinet;
    if (!item) throw new Error('缺少演示药箱记录');
    const batch = buildActionExample(actionExamples[1], 'test-batch', '2026-11-24');
    const html = renderToStaticMarkup(<ActionProposalCard batch={batch} status="pending" targetItems={[item, { ...item, id: 'same-name' }]} {...props()} />);
    expect(html).toContain('有多条同名记录');
    expect(html).toContain('请取消并重新提交');
  });

  it.each(['executed', 'cancelled'] as const)('renders the %s archive as read only', status => {
    const batch = buildActionExample(actionExamples[0], 'test-batch', '2026-11-24');
    const html = renderToStaticMarkup(<ActionProposalCard batch={batch} status={status} ownerLabel="测试成员" {...props()} />);
    expect(html).not.toMatch(/<(form|input|textarea|select)\b/);
    expect(html).toContain('2026-11-24 开始');
    expect(html.includes('下载日历文件')).toBe(status === 'executed');
  });
});
