import { useEffect, useState, type FormEvent } from 'react';
import { emptyModelSettings, readModelSettings, saveModelSettings, testMcpConnection, type ModelSettings } from '../model';

export function Settings({ onSaved }: { onSaved?: (config: ModelSettings) => void } = {}) {
  const [config, setConfig] = useState(emptyModelSettings);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean }>();
  const [testFeedback, setTestFeedback] = useState<{ text: string; error?: boolean }>();
  useEffect(() => {
    let active = true;
    void readModelSettings().then((value) => {
      if (active) setConfig(value);
    }).catch(() => {
      if (active) setFeedback({ text: '无法读取本机设置，请检查浏览器的 IndexedDB 权限。', error: true });
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  function update<K extends keyof ModelSettings>(key: K, value: ModelSettings[K]) {
    setConfig((current) => ({ ...current, [key]: value }));
    setFeedback(undefined);
    if (key === 'mcpUrl') setTestFeedback(undefined);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setFeedback(undefined);
    try {
      const saved = await saveModelSettings(config);
      setConfig(saved);
      setFeedback({ text: '已保存在本机 IndexedDB，未调用模型。' });
      onSaved?.(saved);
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

  return (
    <section className="panel stack">
      <div>
        <p className="kicker">Local configuration</p>
        <h2>模型与连接设置</h2>
        <p>BYOK（使用自己的 API Key）是可选的。推荐使用支持识图的 OpenAI-compatible 模型；不设置也可以手动录入并运行本地药库。</p>
      </div>
      <form className="stack" autoComplete="off" onSubmit={(event) => void save(event)}>
        <fieldset disabled={loading || saving} className="stack">
          <legend>主推理模型</legend>
          <div className="form-grid">
            <label>模型服务地址<input type="url" value={config.baseURL} onChange={(event) => update('baseURL', event.currentTarget.value)} placeholder="http://localhost:11434/v1" spellCheck={false} /></label>
            <label>模型名称<input value={config.model} onChange={(event) => update('model', event.currentTarget.value)} spellCheck={false} /></label>
            <label>主模型 API Key<input type="password" autoComplete="new-password" value={config.apiKey} onChange={(event) => update('apiKey', event.currentTarget.value)} placeholder="本机无鉴权服务可留空" /></label>
          </div>
        </fieldset>
        <fieldset disabled={loading || saving} className="stack">
          <legend>视觉模型</legend>
          <label><input type="checkbox" checked={config.reuseMainForVision} onChange={(event) => update('reuseMainForVision', event.currentTarget.checked)} /> 复用主模型识图</label>
          {!config.reuseMainForVision && <div className="form-grid">
            <label>独立视觉服务地址<input type="url" value={config.visionBaseURL} onChange={(event) => update('visionBaseURL', event.currentTarget.value)} spellCheck={false} /></label>
            <label>独立视觉模型名称<input value={config.visionModel} onChange={(event) => update('visionModel', event.currentTarget.value)} spellCheck={false} /></label>
            <label>视觉模型 API Key<input type="password" autoComplete="new-password" value={config.visionApiKey} onChange={(event) => update('visionApiKey', event.currentTarget.value)} placeholder="本机无鉴权服务可留空" /></label>
          </div>}
          <p>不复用主模型时，独立视觉配置可全部留空；未配置或识图失败时，请改用手动录入。</p>
        </fieldset>
        <fieldset disabled={loading || saving} className="stack">
          <legend>网络连接方式</legend>
          <label>
            <input type="checkbox" checked={config.proxyEnabled} onChange={(event) => update('proxyEnabled', event.currentTarget.checked)} />
            {' '}通过 PillClear 本站转发模型请求（默认关闭，仅在模型服务不允许浏览器直连时勾选）
          </label>
          <p>
            <strong>默认（不勾选）：</strong>浏览器直接连接上面的模型服务，请求不经过本站；模型服务必须允许浏览器跨域访问（CORS）。
            <strong>勾选后：</strong>主模型和视觉模型的请求都会发往本站同源的 <code>/api/proxy</code>，由无状态转发层转给白名单内的模型服务。本站不记录请求正文、响应或 API Key，但请理解请求内容会经过本站服务器。只支持 HTTPS 白名单服务；本机 HTTP 地址需服务端显式开启。
          </p>
        </fieldset>
        <fieldset disabled={loading || saving} className="stack">
          <legend>远程 MCP（可选）</legend>
          <div className="form-grid">
            <label>Streamable HTTP 地址<input type="url" value={config.mcpUrl} disabled={testing} onChange={(event) => update('mcpUrl', event.currentTarget.value)} placeholder="https://…/mcp" spellCheck={false} /></label>
          </div>
          <button type="button" className="button" disabled={testing || !config.mcpUrl.trim()} onClick={() => void testConnection()}>{testing ? '正在测试连接…' : '测试连接（不发送成员数据）'}</button>
          {testFeedback && <p role={testFeedback.error ? 'alert' : 'status'}>{testFeedback.text}</p>}
        </fieldset>
        <div className="warning-card">
          <strong>隐私提醒</strong>
          <p>配置与 API Key 只保存在当前浏览器。默认情况下，浏览器会把本次确认发送的图片、筛选后的风险证据，或生成操作草稿所需的本条指令发送给你配置的服务。指令中若包含健康信息，也会随该条指令发送。只有你主动开启转发并保存后，请求才会经过本站。不会附带已保存的档案、完整药箱或聊天历史。请只使用你信任的服务，上传前注意遮住图片里的个人信息。</p>
          <p>默认直连要求模型端点允许浏览器跨域访问（CORS）；连不上时不会自动改走代理。只有你明确勾选并保存后才会使用转发，本地检查始终可用。</p>
        </div>
        <button type="submit" className="button button-primary" disabled={loading || saving}>{loading ? '正在读取设置…' : saving ? '正在保存…' : '保存到本机'}</button>
        {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? undefined : 'success-note'}>{feedback.text}</p>}
      </form>
    </section>
  );
}
