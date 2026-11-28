import { describe, expect, it } from 'vitest';
import {
  emptyModelSettings,
  getProviderPreset,
  inferProviderIdFromBaseUrl,
  migrateModelSettings,
  OFFICIAL_PROXY_HOSTS,
  PROVIDER_PRESETS,
  ProviderIdSchema,
  ProviderPresetSchema,
  resolveModelSlot,
} from '../src/index';

describe('provider presets and boundaries', () => {
  it('covers all 11 provider ids and validates every preset schema', () => {
    expect(PROVIDER_PRESETS.map((preset) => preset.id)).toEqual(ProviderIdSchema.options);
    for (const preset of PROVIDER_PRESETS) {
      expect(ProviderPresetSchema.parse(preset)).toEqual(preset);
    }
  });

  it('disallows proxy on ollama, lmstudio, and custom while keeping official cloud hosts aligned', () => {
    for (const id of ['ollama', 'lmstudio', 'custom'] as const) {
      const preset = getProviderPreset(id);
      expect(preset.allowProxy).toBe(false);
      expect(preset.suggestProxy).toBe(false);
    }

    const proxyAllowedHosts = PROVIDER_PRESETS
      .filter((preset) => preset.allowProxy)
      .map((preset) => new URL(preset.defaultBaseUrl).hostname);
    expect(proxyAllowedHosts).toEqual([...OFFICIAL_PROXY_HOSTS]);
  });

  it('ships a prefilled model only where one is actively maintained', () => {
    const withDefault = PROVIDER_PRESETS.filter((preset) => preset.defaultTextModel !== '');
    expect(withDefault.map((preset) => [preset.id, preset.defaultTextModel])).toEqual([['deepseek', 'deepseek-flash']]);
  });

  it('treats any configured model as a vision candidate and verifies it by request', () => {
    const deepseek = {
      ...emptyModelSettings, providerId: 'deepseek' as const,
      baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk', reuseMainForVision: true,
    };
    expect(resolveModelSlot({ ...deepseek, model: 'deepseek-flash' }, 'vision')).toMatchObject({ model: 'deepseek-flash' });
    // No static capability list: a text-only model is resolved too, and the real
    // request (or the explicit vision probe) reports whether images are accepted.
    expect(resolveModelSlot({ ...deepseek, model: 'deepseek-v4-pro' }, 'vision')).toMatchObject({ model: 'deepseek-v4-pro' });
    expect(resolveModelSlot({ ...deepseek, model: 'my-finetune' }, 'vision')).toMatchObject({ model: 'my-finetune' });
    expect(resolveModelSlot({ ...deepseek, model: '' }, 'vision')).toBeNull();
  });

  it('uses the main model for vision when reuse is enabled', () => {
    const zhipu = {
      ...emptyModelSettings, providerId: 'zhipu' as const,
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'sk', reuseMainForVision: true,
    };
    expect(resolveModelSlot({ ...zhipu, model: 'glm-5.3' }, 'vision')).toMatchObject({ model: 'glm-5.3' });
  });
});

describe('legacy model settings migration', () => {
  it('handles empty or corrupted storage cleanly', () => {
    expect(migrateModelSettings(undefined)).toEqual(emptyModelSettings);
    expect(migrateModelSettings(null)).toEqual(emptyModelSettings);
    expect(migrateModelSettings('corrupted')).toEqual(emptyModelSettings);
    expect(migrateModelSettings({ providerId: 'bad-provider', proxyEnabled: 'yes' })).toEqual(emptyModelSettings);
  });

  it('migrates legacy DeepSeek settings losslessly and keeps proxy preference', () => {
    const migrated = migrateModelSettings({
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: 'sk-deepseek',
      model: 'deepseek-chat',
      proxyEnabled: true,
    });
    expect(migrated).toEqual({
      providerId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-deepseek',
      model: 'deepseek-chat',
      reuseMainForVision: true,
      visionProviderId: 'deepseek',
      visionBaseUrl: '',
      visionApiKey: '',
      visionModel: '',
      mcpUrl: '',
      proxyEnabled: true,
    });
    expect(resolveModelSlot(migrated, 'text')).toMatchObject({ providerId: 'deepseek', model: 'deepseek-chat' });
    expect(resolveModelSlot(migrated, 'vision')).toMatchObject({ providerId: 'deepseek', model: 'deepseek-chat' });
  });

  it('keeps the proxy switch for a local main model when an official vision slot is configured', () => {
    const mixed = migrateModelSettings({
      providerId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen3:8b',
      reuseMainForVision: false,
      visionProviderId: 'deepseek',
      visionBaseUrl: 'https://api.deepseek.com/v1',
      visionModel: 'deepseek-flash',
      proxyEnabled: true,
    });
    expect(mixed.proxyEnabled).toBe(true);

    const localOnly = migrateModelSettings({
      providerId: 'ollama',
      baseUrl: 'http://localhost:11434/v1',
      model: 'qwen3:8b',
      proxyEnabled: true,
    });
    expect(localOnly.proxyEnabled).toBe(false);
  });

  it('migrates legacy Ollama and LM Studio configs and forces proxy off', () => {
    const ollama = migrateModelSettings({
      baseURL: 'http://localhost:11434/v1',
      model: 'qwen2.5:7b',
      proxyEnabled: true,
    });
    expect(ollama.providerId).toBe('ollama');
    expect(ollama.proxyEnabled).toBe(false);

    const lmStudio = migrateModelSettings({
      baseURL: 'http://localhost:1234/v1',
      model: 'local-text',
      visionModel: 'llava-v1.6',
    });
    expect(lmStudio).toMatchObject({
      providerId: 'lmstudio',
      baseUrl: 'http://localhost:1234/v1',
      model: 'local-text',
      reuseMainForVision: false,
      visionProviderId: 'lmstudio',
      visionBaseUrl: 'http://localhost:1234/v1',
      visionModel: 'llava-v1.6',
      proxyEnabled: false,
    });
    expect(resolveModelSlot(lmStudio, 'vision')).toMatchObject({
      providerId: 'lmstudio',
      baseUrl: 'http://localhost:1234/v1',
      model: 'llava-v1.6',
    });
  });

  it('infers all known official providers from legacy baseURLs', () => {
    expect(inferProviderIdFromBaseUrl('https://api.openai.com/v1')).toBe('openai');
    expect(inferProviderIdFromBaseUrl('https://api.anthropic.com/v1')).toBe('anthropic');
    expect(inferProviderIdFromBaseUrl('https://generativelanguage.googleapis.com/v1beta')).toBe('google');
    expect(inferProviderIdFromBaseUrl('https://dashscope.aliyuncs.com/compatible-mode/v1')).toBe('qwen');
    expect(inferProviderIdFromBaseUrl('https://open.bigmodel.cn/api/paas/v4')).toBe('zhipu');
    expect(inferProviderIdFromBaseUrl('https://api.moonshot.cn/v1')).toBe('moonshot');
    expect(inferProviderIdFromBaseUrl('https://api.siliconflow.cn/v1')).toBe('siliconflow');
    expect(inferProviderIdFromBaseUrl('https://gateway.example.com/v1')).toBe('custom');
  });
});
