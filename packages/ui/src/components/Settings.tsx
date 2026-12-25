import { useEffect, useState, type FormEvent } from 'react';
import {
  DEFAULT_SAFETY_PREFERENCES,
  getProviderPreset,
  isProxyEligibleUrl,
  lookupModelEvalStatus,
  PROVIDER_PRESETS,
  type ModelEvalManifest,
  type PersonaMode,
  type ProviderId,
  type SafetyPreferences,
} from '@takepill/shared';
import {
  emptyModelSettings,
  readModelSettings,
  saveModelSettings,
  testMcpConnection,
  testProviderConnection,
  testVisionCapability,
  type ConnectionTestResult,
  type ModelSettings,
  type ModelSettingsStore,
} from '../model';
import { readSafetyPreferences, saveSafetyPreferences, type SafetyPreferencesStore } from '../preferences';

function formatConnectionFeedback(result: ConnectionTestResult, config: ModelSettings): { text: string; error?: boolean } {
  const preset = getProviderPreset(result.providerId);
  if (result.ok) {
    return {
      text: `连通性正常（${preset.label} · ${result.model} · ${result.latencyMs} ms · ${result.viaProxy ? '无状态 CORS 代理' : '浏览器直连'}），未发送成员数据。`,
    };
  }
  switch (result.errorCode) {
    case 'AUTH_ERROR':
      return {
        text: `鉴权失败（HTTP ${result.statusCode ?? '401/403'}）：请检查 API Key 是否填写正确、是否已过期或缺少该模型调用权限。`,
        error: true,
      };
    case 'RATE_LIMIT_OR_QUOTA':
      return {
        text: '请求触发限流或账户配额不足（HTTP 429）：请稍后再试，或检查账户余额与并发限制。',
        error: true,
      };
    case 'MODEL_NOT_FOUND':
      return {
        text: '未找到指定模型或接口路径有误（HTTP 404）：请核对「模型名称」与「模型服务地址」。',
        error: true,
      };
    case 'CORS_OR_NETWORK':
      if (preset.allowProxy && !config.proxyEnabled) {
        return {
          text: '浏览器直连失败（可能被跨域 CORS 拦截或网络不可达）。当前厂商支持无状态转发，建议勾选下方「通过 TakePill 本站转发模型请求」后重试。',
          error: true,
        };
      }
      if (!preset.allowProxy) {
        return {
          text: '无法连接到本地或自定义端点（服务未启动、网络不可达或未允许当前页面跨域访问）。如用 Ollama，请确认已开启本机服务并允许浏览器来源跨域。',
          error: true,
        };
      }
      return {
        text: '网络请求超时或无法连接到上游服务，请检查服务地址或当前网络连通性。',
        error: true,
      };
    case 'PROXY_BLOCKED':
      return {
        text: '云端无状态代理已拦截该请求（仅白名单内的官方 HTTPS 接口可走代理；本地或自定义端点请关闭代理开关并改用直连）。',
        error: true,
      };
    default:
      return { text: `连通性探测失败：${result.message}`, error: true };
  }
}

export interface SettingsProps {
  onSaved?: (config: ModelSettings) => void;
  settingsStore?: ModelSettingsStore;
  allowProxy?: boolean;
  safetyPrefsStore?: SafetyPreferencesStore;
  onSafetyPrefsSaved?: (prefs: SafetyPreferences) => void;
  evalManifest?: ModelEvalManifest;
}

export function Settings({
  onSaved,
  settingsStore,
  allowProxy = true,
  safetyPrefsStore,
  onSafetyPrefsSaved,
  evalManifest,
}: SettingsProps = {}) {
  const [config, setConfig] = useState(emptyModelSettings);
  const [safetyPrefs, setSafetyPrefs] = useState<SafetyPreferences>(DEFAULT_SAFETY_PREFERENCES);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [visionTesting, setVisionTesting] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const [probeFeedback, setProbeFeedback] = useState<{ text: string; error?: boolean }>();
  const [visionFeedback, setVisionFeedback] = useState<{ text: string; error?: boolean }>();
  const [testFeedback, setTestFeedback] = useState<{ text: string; error?: boolean }>();

  const preset = getProviderPreset(config.providerId);
  const visionPreset = getProviderPreset(config.visionProviderId);

  useEffect(() => {
    let active = true;
    void Promise.all([
      readModelSettings(settingsStore),
      readSafetyPreferences(safetyPrefsStore).catch(() => DEFAULT_SAFETY_PREFERENCES),
    ]).then(([value, prefs]) => {
      if (active) {
        const isBlank = !value.baseUrl && !value.model && !value.apiKey;
        if (isBlank) {
          const ds = getProviderPreset('deepseek');
          setConfig({
            ...value,
            providerId: 'deepseek',
            baseUrl: ds.defaultBaseUrl,
            model: ds.defaultTextModel,
            reuseMainForVision: true,
            visionProviderId: 'deepseek',
          });
        } else {
          setConfig(value);
        }
        setSafetyPrefs(prefs);
      }
    }).catch(() => {
      if (active) {
        setFeedback({
          text: settingsStore?.storageLabel
            ? `无法读取${settingsStore.storageLabel}中的本机设置。`
            : '无法读取本机设置，请检查浏览器的 IndexedDB 权限。',
          error: true,
        });
      }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [settingsStore, safetyPrefsStore]);

  function update<K extends keyof ModelSettings>(key: K, value: ModelSettings[K]) {
    setConfig((current) => ({ ...current, [key]: value }));
    setFeedback(undefined);
    setProbeFeedback(undefined);
    setVisionFeedback(undefined);
    if (key === 'mcpUrl') setTestFeedback(undefined);
  }

  function selectProvider(providerId: ProviderId) {
    const nextPreset = getProviderPreset(providerId);
    setConfig((current) => ({
      ...current,
      providerId,
      baseUrl: nextPreset.defaultBaseUrl,
      model: nextPreset.defaultTextModel,
      proxyEnabled: isProxyEligibleUrl(nextPreset.defaultBaseUrl, nextPreset.allowProxy) ? current.proxyEnabled : false,
      reuseMainForVision: true,
      visionProviderId: providerId,
      visionBaseUrl: '',
      visionModel: '',
      visionApiKey: '',
    }));
    setFeedback(undefined);
    setProbeFeedback(undefined);
    setVisionFeedback(undefined);
  }

  function selectVisionProvider(visionProviderId: ProviderId) {
    const nextVision = getProviderPreset(visionProviderId);
    setConfig((current) => ({
      ...current,
      visionProviderId,
      visionBaseUrl: visionProviderId === current.providerId ? current.baseUrl : nextVision.defaultBaseUrl,
      visionModel: '',
      visionApiKey: visionProviderId === current.providerId ? current.visionApiKey : '',
    }));
    setFeedback(undefined);
    setProbeFeedback(undefined);
    setVisionFeedback(undefined);
  }

  async function runConnectionProbe() {
    setProbing(true);
    setProbeFeedback(undefined);
    try {
      const probeConfig = allowProxy ? config : { ...config, proxyEnabled: false };
      const result = await testProviderConnection(probeConfig);
      setProbeFeedback(formatConnectionFeedback(result, probeConfig));
    } catch (error) {
      setProbeFeedback({
        text: error instanceof Error ? error.message : '无法发起连通性测试。',
        error: true,
      });
    } finally {
      setProbing(false);
    }
  }

  async function runVisionProbe() {
    setVisionTesting(true);
    setVisionFeedback(undefined);
    try {
      const probeConfig = allowProxy ? config : { ...config, proxyEnabled: false };
      const result = await testVisionCapability(probeConfig);
      setVisionFeedback(result.ok
        ? { text: `识图可用（${result.model} · ${result.latencyMs} ms）。测试只发送了 32×32 图片。` }
        : { text: `识图不可用（${result.model}）：${result.message}`, error: true });
    } catch (error) {
      setVisionFeedback({ text: error instanceof Error ? error.message : '无法发起识图测试。', error: true });
    } finally {
      setVisionTesting(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setFeedback(undefined);
    try {
      const saved = await saveModelSettings({ ...config, proxyEnabled: proxyAvailable ? config.proxyEnabled : false }, settingsStore);
      setConfig(saved);
      const savedEval = lookupModelEvalStatus(saved.providerId, saved.model, evalManifest);
      const nextPrefs: SafetyPreferences = {
        ...safetyPrefs,
        allowGreenFromModelMemory: savedEval.status === 'VERIFIED' ? safetyPrefs.allowGreenFromModelMemory : false,
      };
      const savedPrefs = await saveSafetyPreferences(nextPrefs, safetyPrefsStore);
      setSafetyPrefs(savedPrefs);
      setFeedback({ text: `已保存在${settingsStore?.storageLabel ?? '本机 IndexedDB'}，未发送成员或药箱数据。` });
      onSaved?.(saved);
      onSafetyPrefsSaved?.(savedPrefs);
    } catch (error) {
      setFeedback({ text: error instanceof Error && error.name === 'Error' ? error.message : '无法保存本机设置，请检查浏览器权限。', error: true });
    } finally {
      setSaving(false);
    }
  }

  async function testConnection() {
    setTesting(true);
    setTestFeedback(undefined);
    try {
      await testMcpConnection(config.mcpUrl);
      setTestFeedback({ text: '已收到 MCP 初始化响应；没有发送任何成员数据。' });
    } catch {
      setTestFeedback({ text: '无法验证 MCP 连接。请检查 Streamable HTTP 地址、服务状态及浏览器跨域权限。本地分析不受影响。', error: true });
    } finally {
      setTesting(false);
    }
  }

  const isLocalPreset = config.providerId === 'ollama' || config.providerId === 'lmstudio';
  const visionBaseUrlForProxy = config.visionBaseUrl.trim()
    || (config.visionProviderId === config.providerId ? config.baseUrl : visionPreset.defaultBaseUrl);
  const mainProxyEligible = isProxyEligibleUrl(config.baseUrl, preset.allowProxy);
  const visionProxyEligible = !config.reuseMainForVision
    && isProxyEligibleUrl(visionBaseUrlForProxy, visionPreset.allowProxy);
  const proxyAvailable = allowProxy && (mainProxyEligible || visionProxyEligible);
  const evalInfo = lookupModelEvalStatus(config.providerId, config.model, evalManifest);
  const evalVerified = evalInfo.status === 'VERIFIED';

  return (
    <section className="settings-panel">
      <div>
        <h2>模型与连接设置</h2>
        <p className="muted">默认已选好 DeepSeek（<code>deepseek-flash</code>，一把 Key 同时支持流式对话与多图拍药盒），贴入 API Key 保存即可开始；不填也能离线查本地药库。</p>
      </div>
      <form className="stack settings-form" autoComplete="off" onSubmit={(event) => void save(event)}>
        <fieldset disabled={loading || saving} className="stack">
          <legend>主推理模型</legend>
          <div className="form-grid">
            <label>
              厂商预设
              <select
                aria-label="厂商预设"
                value={config.providerId}
                onChange={(event) => selectProvider(event.currentTarget.value as ProviderId)}
              >
                {PROVIDER_PRESETS.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
            <label>
              模型名称
              <input
                value={config.model}
                onChange={(event) => update('model', event.currentTarget.value)}
                placeholder={preset.defaultTextModel || '填写该厂商的模型名'}
                spellCheck={false}
              />
            </label>
            <label>
              模型服务地址
              <input
                type="url"
                value={config.baseUrl}
                onChange={(event) => update('baseUrl', event.currentTarget.value)}
                placeholder={preset.defaultBaseUrl || 'https://api.example.com/v1'}
                spellCheck={false}
              />
            </label>
            <label>
              主模型 API Key
              <input
                type="password"
                autoComplete="new-password"
                value={config.apiKey}
                onChange={(event) => update('apiKey', event.currentTarget.value)}
                placeholder={isLocalPreset ? '本机无鉴权服务可留空' : (settingsStore?.storageLabel ? '仅保存在本机私有存储' : '仅保存在当前浏览器')}
              />
            </label>
          </div>
          <p className="muted">
            协议：{preset.protocol} · 识图：{config.reuseMainForVision
              ? `默认使用主模型${config.model.trim() ? `（${config.model.trim()}）` : '（填写主模型后自动启用）'}`
              : (config.visionModel.trim() || '未配置独立模型')}
          </p>
          <p className="eval-badge-row">
            <span className="eval-badge" data-status={evalInfo.status}>
              {evalInfo.status === 'VERIFIED'
                ? '已通过本版安全评测'
                : evalInfo.status === 'FAILED'
                  ? '未通过评测 · 已自动收紧信任策略'
                  : '未经本版安全评测 · 已自动收紧信任策略'}
            </span>
          </p>
          <div className="settings-actions">
            <button
              type="button"
              className="button button-secondary"
              disabled={loading || saving || probing || !config.baseUrl.trim() || !config.model.trim()}
              onClick={() => void runConnectionProbe()}
            >
              {probing ? '正在探测连通性…' : '测试连通性（1-token 探测）'}
            </button>
            <span className="muted">只发送最短探测请求，不附带成员、药箱或聊天记录。</span>
          </div>
          {probeFeedback && (
            <p role={probeFeedback.error ? 'alert' : 'status'} className={probeFeedback.error ? 'warning-card' : 'success-note'}>
              {probeFeedback.text}
            </p>
          )}
        </fieldset>

        <details className="pc-details settings-vision-advanced" open={!config.reuseMainForVision ? true : undefined}>
          <summary>进阶：识图测试与独立视觉模型（默认使用主模型）</summary>
          <fieldset disabled={loading || saving} className="stack">
            <p className="muted">现在主流大模型大多已原生支持多模态识图，填写上方主模型后即可直接拍药盒识别；仅在主模型不支持图片或你想单独切换识图模型时，再调整这里。</p>
            <label className="settings-checkbox">
              <input
                type="checkbox"
                checked={config.reuseMainForVision}
                onChange={(event) => update('reuseMainForVision', event.currentTarget.checked)}
              />
              <span>复用主模型识图</span>
            </label>
            {!config.reuseMainForVision && (
              <>
                <div className="form-grid">
                  <label>
                    视觉厂商预设
                    <select
                      aria-label="视觉厂商预设"
                      value={config.visionProviderId}
                      onChange={(event) => selectVisionProvider(event.currentTarget.value as ProviderId)}
                    >
                      {PROVIDER_PRESETS.map((item) => (
                        <option key={item.id} value={item.id}>{item.label}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    独立视觉模型名称
                    <input
                      value={config.visionModel}
                      onChange={(event) => update('visionModel', event.currentTarget.value)}
                      placeholder="填写支持图片输入的模型名"
                      spellCheck={false}
                    />
                  </label>
                  <label>
                    独立视觉服务地址
                    <input
                      type="url"
                      value={config.visionBaseUrl}
                      onChange={(event) => update('visionBaseUrl', event.currentTarget.value)}
                      placeholder={config.visionProviderId === config.providerId ? '留空将复用主模型服务地址' : (visionPreset.defaultBaseUrl || 'https://api.example.com/v1')}
                      spellCheck={false}
                    />
                  </label>
                  <label>
                    视觉模型 API Key
                    <input
                      type="password"
                      autoComplete="new-password"
                      value={config.visionApiKey}
                      onChange={(event) => update('visionApiKey', event.currentTarget.value)}
                      placeholder={config.visionProviderId === config.providerId ? '同厂商可留空以复用主 Key' : '本机无鉴权服务可留空'}
                    />
                  </label>
                </div>
              </>
            )}
            <p className="muted">不复用主模型时，视觉配置留空则自动回退为手动录入。</p>
            <div className="settings-actions">
              <button
                type="button"
                className="button button-secondary"
                disabled={loading || saving || visionTesting
                  || !(config.reuseMainForVision ? config.model.trim() : config.visionModel.trim())}
                onClick={() => void runVisionProbe()}
              >
                {visionTesting ? '正在测试识图…' : '测试视觉能力（发送 32×32 测试图）'}
              </button>
              <span className="muted">只发送一张 32×32 测试图，不附带成员、药箱或聊天记录。</span>
            </div>
            {visionFeedback && (
              <p role={visionFeedback.error ? 'alert' : 'status'} className={visionFeedback.error ? 'warning-card' : 'success-note'}>
                {visionFeedback.text}
              </p>
            )}
          </fieldset>
        </details>

        <fieldset disabled={loading || saving} className="stack">
          <legend>安全审核与交互偏好</legend>
          <div className="form-grid">
            <label>
              助手沟通风格
              <select
                aria-label="助手沟通风格"
                value={safetyPrefs.personaMode}
                onChange={(event) => setSafetyPrefs((current) => ({ ...current, personaMode: event.currentTarget.value as PersonaMode }))}
              >
                <option value="companion">恢复子（默认暖心搭档）</option>
                <option value="clinical">冷静专业模式（无角色口吻）</option>
              </select>
            </label>
          </div>
          <p className="muted">风险灯、数字、证据编号、AI 补充提示与免责声明始终由严谨组件渲染，不受沟通风格影响。</p>
          <label className="settings-checkbox">
            <input
              type="checkbox"
              checked={safetyPrefs.supervisorEnabled}
              onChange={(event) => setSafetyPrefs((current) => ({ ...current, supervisorEnabled: event.currentTarget.checked }))}
            />
            <span>高风险/灰灯/剂量/急症/停换药时启用按需安全审核员（Safety Supervisor）</span>
          </label>
          <label className="settings-checkbox">
            <input
              type="checkbox"
              disabled={!evalVerified}
              checked={evalVerified && safetyPrefs.allowGreenFromModelMemory}
              onChange={(event) => setSafetyPrefs((current) => ({ ...current, allowGreenFromModelMemory: event.currentTarget.checked }))}
            />
            <span>允许已通过评测的模型凭记忆输出绿灯</span>
          </label>
          {!evalVerified && (
            <p className="muted">当前模型未经安全评测，已由代码层锁死禁止记忆绿灯（不影响红/黄风险排查）。</p>
          )}
        </fieldset>

        <fieldset disabled={loading || saving} className="stack">
          <legend>网络连接方式（无状态 CORS 代理）</legend>
          <label className="settings-checkbox">
            <input
              type="checkbox"
              checked={proxyAvailable && config.proxyEnabled}
              disabled={loading || saving || !proxyAvailable}
              onChange={(event) => update('proxyEnabled', event.currentTarget.checked)}
            />
            <span>通过 TakePill 本站转发模型请求（仅官方白名单地址走代理，本机/自定义端点始终直连）</span>
          </label>
          {!proxyAvailable ? (
            <p className="muted">当前配置的模型地址都不在代理白名单内，请求将始终直连。</p>
          ) : (
            <>
              {preset.suggestProxy && !config.proxyEnabled && (
                <p className="muted">
                  提示：该官方服务在浏览器中常因跨域（CORS）被拦截，若直连测试失败可勾选上方转发开关。
                </p>
              )}
              <p className="muted">
                <strong>默认（不勾选）：</strong>浏览器直接连接模型接口（Anthropic 直连会自动附带官方浏览器访问头，Google 始终通过请求头传 Key）。
                <strong>勾选后：</strong>命中官方白名单的槽位改走本站同源 <code>/api/proxy</code>；本机或自定义端点的槽位自动直连，不会把另一个槽位一起锁死。服务端无状态、不落盘且不记录 Key 或对话内容。
              </p>
            </>
          )}
        </fieldset>

        <details className="pc-details settings-mcp">
          <summary>远程 MCP（只读外部证据）</summary>
          <fieldset disabled={loading || saving} className="stack">
            <p className="muted">可选扩展：配置后并经你在对话中单次授权，受限编排仅发送标准药名或成分名向该只读 MCP 查询说明书/参考摘要（绝不发送家庭档案或药箱）。未配置或连接失败时不影响本机安全判定。</p>
            <div className="form-grid">
              <label>
                Streamable HTTP 地址
                <input
                  type="url"
                  value={config.mcpUrl}
                  disabled={testing}
                  onChange={(event) => update('mcpUrl', event.currentTarget.value)}
                  placeholder="https://…/mcp"
                  spellCheck={false}
                />
              </label>
            </div>
            <div className="settings-actions">
              <button
                type="button"
                className="button button-secondary"
                disabled={testing || !config.mcpUrl.trim()}
                onClick={() => void testConnection()}
              >
                {testing ? '正在测试连接…' : '测试连接（不发送成员数据）'}
              </button>
            </div>
            {testFeedback && <p role={testFeedback.error ? 'alert' : 'status'}>{testFeedback.text}</p>}
          </fieldset>
        </details>

        <div className="warning-card">
          <strong>隐私提醒</strong>
          <p>配置与 API Key 只保存在{settingsStore?.storageLabel ?? '当前浏览器 IndexedDB'}。默认情况下，客户端仅发送本次确认的图片、筛选后的风险证据或生成操作草稿所需的本条指令，不附带已保存的档案、完整药箱或聊天历史。上传前请注意遮盖图片中的个人隐私信息。</p>
        </div>

        <div className="settings-actions settings-save-bar">
          <button type="submit" className="button button-primary" disabled={loading || saving}>
            {loading ? '正在读取设置…' : saving ? '正在保存…' : '保存到本机'}
          </button>
          {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'inline-error' : 'success-note'}>{feedback.text}</p>}
        </div>
      </form>
    </section>
  );
}
