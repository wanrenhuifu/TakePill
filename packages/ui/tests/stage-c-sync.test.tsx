import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrowserEmergencyActionAdapter, createBrowserPlatformAdapters } from '../src/adapters/browser';
import { ProfilesWorkspace } from '../src/components/MemberSwitcher';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('阶段 C 浏览器跨端适配器与加密同步界面', () => {
  it('BrowserEmergencyActionAdapter 校验号码、唤起拨号盘、复制与分享交接卡', async () => {
    const adapter = new BrowserEmergencyActionAdapter();
    await expect(adapter.openDialer('javascript:alert(1)')).rejects.toThrow('无效的拨号号码');

    const link = { href: '', rel: '', click: vi.fn(), remove: vi.fn() };
    vi.stubGlobal('document', {
      createElement: vi.fn(() => link),
      body: { append: vi.fn() },
    });
    await adapter.openDialer('120');
    expect(link.href).toBe('tel:120');
    expect(link.click).toHaveBeenCalledOnce();
    expect(link.remove).toHaveBeenCalledOnce();

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await adapter.copyHandoverText('急救内容');
    expect(writeText).toHaveBeenCalledWith('急救内容');

    const card = {
      generatedAt: '2026-12-24T12:00:00Z',
      profileDisplayName: '爸爸',
      reason: 'ACUTE_SYMPTOMS' as const,
      triggerSummary: '呼吸困难',
      activeMedications: [],
      allergiesSummary: '青霉素',
      chronicConditionsSummary: '无已知记录',
      emergencyContacts: [],
      plainTextForWeChat: '【紧急用药交接卡】请立即拨打 120',
    };
    // 无 navigator.share 时回退到剪贴板
    await adapter.shareHandoverCard(card);
    expect(writeText).toHaveBeenCalledWith(card.plainTextForWeChat);

    // 有 navigator.share 时优先调用系统分享
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { share, clipboard: { writeText } });
    await adapter.shareHandoverCard(card);
    expect(share).toHaveBeenCalledWith({
      title: '紧急用药交接卡',
      text: card.plainTextForWeChat,
    });
  });

  it('createBrowserPlatformAdapters 组装完整 5 槽跨端适配器束', () => {
    const bundle = createBrowserPlatformAdapters({
      loadSqlJs: async () => { throw new Error('unused'); },
    });
    expect(bundle.drugDb.kind).toBe('SQL_JS');
    expect(bundle.storage).toBeDefined();
    expect(bundle.workspaceStorage).toBeDefined();
    expect(bundle.media).toBeDefined();
    expect(bundle.http).toBeDefined();
    expect(bundle.emergency).toBeDefined();
  });

  it('ProfilesWorkspace 保留原有本机备份操作并新增端到端加密备份与 WebDAV 同步入口', () => {
    const html = renderToStaticMarkup(<ProfilesWorkspace demo={false} onExitDemo={vi.fn()} />);
    expect(html).toContain('本机数据备份、恢复与清空');
    expect(html).toContain('导出本机备份 JSON');
    expect(html).toContain('从备份 JSON 恢复');
    expect(html).toContain('清空本机所有档案与药箱');
    expect(html).toContain('端到端加密备份（.enc.json）');
    expect(html).toContain('导出加密备份（.enc.json）');
    expect(html).toContain('从加密备份恢复（.enc.json）');
    expect(html).toContain('自带网盘端到端加密同步（WebDAV，可选）');
    expect(html).toContain('加密上传到 WebDAV');
    expect(html).toContain('从 WebDAV 拉取并解密恢复');
  });
});
