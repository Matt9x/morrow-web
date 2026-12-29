import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AlertCircle, Check, CheckCircle2, KeyRound, LoaderCircle, MapPin, RotateCcw, Server, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeDialog } from '@/components/native-dialog';
import {
  clearConnections, emptyConnections, hasMap, hasModel, normalizeConnections, readSavedConnections, validateBaseURL, writeConnections,
  type Connections,
} from './config';
import { MODEL_PRESETS, applyModelPreset, gatewayReadyForModel, gatewayReasonGuides, gatewaySummaryText } from './presets';
import './connection-drawer.css';

export type GatewayHealthSnapshot = {
  ready: boolean; modelConfigured: boolean; mapConfigured: boolean; liveEnabled: boolean;
  quotaConfirmed: boolean; model: string; reasons: string[]; serverAvailable?: boolean;
};

type Props = {
  onClose: () => void;
  onChange: (config: Connections) => void;
  onGateway?: () => void;
  onTest: (config: Connections, signal: AbortSignal) => Promise<string>;
  sessionSection?: ReactNode;
  gatewayHealth?: GatewayHealthSnapshot | null;
  useGateway?: boolean;
};

function sanitizeStatus(message: string, config: Connections): string {
  let safe = String(message ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  for (const secret of [config.apiKey, config.amapKey]) {
    if (secret.trim()) safe = safe.split(secret).join('••••');
  }
  safe = safe.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{12,})\b/g, '••••');
  safe = safe.replace(/https?:\/\/[^\s]+/gi, (url) => {
    try {
      const parsed = new URL(url);
      parsed.username = '';
      parsed.password = '';
      parsed.search = '';
      parsed.hash = '';
      return parsed.toString();
    } catch {
      return '[地址已隐藏]';
    }
  });
  return safe.slice(0, 180) || '连接测试已完成。';
}

export default function ConnectionDrawer({ onClose, onChange, onTest, onGateway, sessionSection, gatewayHealth, useGateway = false }: Props) {
  const [{config: draft, scope}, setEntry] = useState(readSavedConnections);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [testing, setTesting] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  const cancelTest = () => {
    request.current?.abort();
    request.current = null;
    setTesting(false);
  };
  const update = (field: keyof Connections, value: string) => {
    cancelTest();
    setNotice(testing ? '已取消之前的连接测试。' : '');
    setError('');
    setEntry(({config, scope}) => ({ scope, config: {
      ...config, [field]: value, ...(field === 'baseURL' && value.trim() !== config.baseURL.trim() ? { apiKey: '' } : {}),
    } }));
  };

  const applyPreset = (presetId: string) => {
    cancelTest();
    const preset = MODEL_PRESETS.find(item => item.id === presetId);
    const next = applyModelPreset(draft, presetId);
    setEntry(({ scope: currentScope }) => ({ scope: currentScope, config: next }));
    setError('');
    setNotice(preset
      ? `已填入${preset.label}的标准 Base URL 与模型占位值（未填入 API Key，不会自动发起网络请求）。保存后仍需自行填写密钥。`
      : '已填入预设（未填入 API Key）。');
  };

  const showGatewayHealth = Boolean(gatewayHealth && gatewayHealth.serverAvailable !== false);
  const gwReady = gatewayHealth ? gatewayReadyForModel(gatewayHealth) : false;
  const gwGuides = gatewayHealth ? gatewayReasonGuides(gatewayHealth.reasons) : [];

  const validate = (): string | null => {
    const config = normalizeConnections(draft);
    const modelFields = [config.baseURL, config.model, config.apiKey].filter(Boolean).length;
    if (modelFields > 0 && modelFields < 3) return '模型连接需要同时填写 Base URL、Model 和 API Key。';
    if (modelFields === 3) {
      const urlError = validateBaseURL(config.baseURL);
      if (urlError) return urlError;
    }
    return null;
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    const issue = validate();
    if (issue) {
      setError(issue);
      setNotice('');
      return;
    }
    const config = normalizeConnections(draft);
    try {
      cancelTest();
      writeConnections(config, scope);
      setEntry({ config, scope });
      onChange(config);
      setNotice(scope === 'session' ? '仅保存在当前标签页，刷新后仍可用。' : '配置已保存在此浏览器。保存不会自动发起请求。');
      setError('');
    } catch {
      setError(scope === 'session' ? '会话保存失败，原有长期配置可能仍在浏览器中。请检查权限或清空本地密钥。' : '浏览器未能保存配置。请检查本地存储空间或隐私设置。');
      setNotice('');
    }
  };

  const clear = () => {
    cancelTest();
    const empty = emptyConnections();
    setEntry({ config: empty, scope });
    onChange(empty);
    try {
      clearConnections();
    } catch {
      setError('已停止使用密钥，部分浏览器存储未能清除。请检查权限后重试。');
      setNotice('');
      return;
    }
    setNotice('已清空当前标签页及此来源长期保存的连接配置。');
    setError('');
  };

  const test = async () => {
    const issue = validate();
    if (issue) {
      setError(issue);
      setNotice('');
      return;
    }
    const config = normalizeConnections(draft);
    if (!hasModel(config) && !hasMap(config)) {
      setError('请至少配置一项连接后再进行测试。');
      return;
    }
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setTesting(true);
    setNotice('正在进行你发起的连接测试…');
    setError('');
    try {
      const result = await onTest(config, controller.signal);
      if (!controller.signal.aborted) setNotice(sanitizeStatus(result, config));
    } catch (cause) {
      if (!controller.signal.aborted) {
        const message = cause instanceof Error ? cause.message : '连接未成功，请检查配置后重试。';
        setError(sanitizeStatus(message, config));
        setNotice('');
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setTesting(false);
      }
    }
  };

  return <NativeDialog labelledBy="connections-title" className="connections-drawer" onClose={onClose}>
    <header className="connections-head">
      <div><span className="connections-kicker">LOCAL CONNECTIONS</span><h2 id="connections-title">连接设置</h2><p>保存不联网。手动测试会向服务商发送密钥，可能产生费用。</p></div>
      <Button variant="ghost" size="icon" onClick={onClose} aria-label="关闭连接设置"><X /></Button>
    </header>
    <form className="connections-form" onSubmit={save}>
      <div className="connections-scroll">
        <section className="connection-card" aria-labelledby="map-heading">
          <div className="connection-card-title"><span className="connection-icon"><MapPin /></span><div><h3 id="map-heading">高德地图</h3><p>用于地点搜索与路线耗时</p></div><span className={`connection-state ${hasMap(draft) ? 'is-ready' : ''}`}>{hasMap(draft) ? '已配置' : '未配置'}</span></div>
          <label className="connection-field"><span>Web 服务 Key</span><Input type="password" value={draft.amapKey} onChange={(event) => update('amapKey', event.target.value)} autoComplete="off" spellCheck={false} placeholder="输入高德 Web 服务 Key" aria-label="高德 Web 服务 Key" /></label>
        </section>

        <section className="connection-card" aria-labelledby="model-heading">
          <div className="connection-card-title"><span className="connection-icon"><KeyRound /></span><div><h3 id="model-heading">OpenAI 兼容服务</h3><p>需支持流式输出与工具调用</p></div><span className={`connection-state ${hasModel(draft) ? 'is-ready' : ''}`}>{hasModel(draft) ? '已配置' : '未配置'}</span></div>
          <div className="model-presets">
            <span className="model-presets-label" id="model-presets-label">快捷预设（仅填 Base URL 与推荐模型占位，不填 Key、不联网）</span>
            <div className="model-preset-buttons" role="group" aria-labelledby="model-presets-label">
              {MODEL_PRESETS.map(preset => <Button key={preset.id} type="button" size="sm" variant="outline"
                title={preset.hint} onClick={() => applyPreset(preset.id)}>{preset.label}</Button>)}
            </div>
          </div>
          <div className="connection-fields">
            <label className="connection-field"><span>Base URL</span><Input type="url" value={draft.baseURL} onChange={(event) => update('baseURL', event.target.value)} autoComplete="url" placeholder="https://api.example.com/v1" aria-label="OpenAI 兼容 Base URL" /></label>
            <label className="connection-field"><span>Model</span><Input value={draft.model} onChange={(event) => update('model', event.target.value)} autoComplete="off" placeholder="模型名称" aria-label="OpenAI 兼容 Model" /></label>
            <label className="connection-field"><span>API Key</span><Input type="password" value={draft.apiKey} onChange={(event) => update('apiKey', event.target.value)} autoComplete="new-password" spellCheck={false} placeholder="输入 API Key" aria-label="OpenAI 兼容 API Key" /></label>
          </div>
        </section>

        <label className="connection-scope">
          <input type="checkbox" checked={scope === 'session'} onChange={event => {
            cancelTest(); setNotice(''); setError('');
            setEntry({ config: draft, scope: event.target.checked ? 'session' : 'local' });
          }} />
          <span>仅本次会话保存<small>sessionStorage · {scope === 'session' ? '保存后移除原长期副本' : '当前标签页'}</small></span>
        </label>
        <aside className="connection-privacy"><CheckCircle2 aria-hidden="true" /><p>
          <strong>{scope === 'session' ? '当前标签页刷新可用，结束会话后需重新填写。' : '默认保存到当前浏览器的 localStorage。'}</strong>
          <span>密钥以明文保存在本机，不写入行程备份。实际调用会向相应服务商发送密钥，可能产生费用。</span>
          <span>自检不发送行程。规划时，模型会收到对话和行程信息，高德会收到地点和路线查询。</span>
        </p></aside>
        {showGatewayHealth && gatewayHealth && <section className="connection-card gateway-status-card" aria-labelledby="gateway-status-heading">
          <div className="connection-card-title">
            <span className="connection-icon"><Server /></span>
            <div><h3 id="gateway-status-heading">本机网关状态</h3><p>服务端 .env 配置诊断</p></div>
            <span className={`connection-state ${gwReady ? 'is-ready' : ''}`}>{gwReady ? '已就绪' : '待配置'}</span>
          </div>
          <p className="gateway-summary" role="status">{gatewaySummaryText(gatewayHealth)}</p>
          {gwGuides.length > 0 && <ul className="gateway-reason-list" aria-label="网关待配置原因">
            {gwGuides.map(guide => <li key={guide.code}><code>{guide.code}</code><p>{guide.message}</p></li>)}
          </ul>}
          <p className="gateway-env-hint">
            配置方法：在网关所在机器的仓库根目录创建或编辑 <code>.env</code>（参照 <code>.env.example</code>），修改后重启 <code>pnpm web:start</code>。模型 Key 只保存在服务端，不会下发到浏览器；局域网模式另需 <code>ALLOW_LAN=true</code> 与 <code>INSTANCE_CODE</code>。
          </p>
          <div className="gateway-actions">
            {useGateway && <span className="gateway-current-badge" role="status">当前正在使用本机网关</span>}
            {!useGateway && gwReady && onGateway && <Button type="button" variant="outline" size="sm" onClick={onGateway}>一键切换到本机网关</Button>}
            {!useGateway && !gwReady && <span className="gateway-switch-hint">完成上述 .env 配置并重启网关后，可在此一键切换使用本机网关。</span>}
          </div>
        </section>}
        {sessionSection}
        {!showGatewayHealth && onGateway && <Button type="button" variant="outline" onClick={onGateway}>本次改用本机网关的配置</Button>}
      </div>
      {(error || notice) && <div className="connection-feedback" role={error ? 'alert' : 'status'} aria-live="polite">
        {error ? <AlertCircle aria-hidden="true" /> : <Check aria-hidden="true" />}<span>{error || notice}</span>
      </div>}
      <footer className="connections-footer">
        <Button type="button" variant="ghost" onClick={clear}><RotateCcw data-icon="inline-start" />清空本地密钥</Button>
        <div className="connections-actions"><Button type="button" variant="outline" onClick={test} disabled={testing}>{testing && <LoaderCircle className="connection-spinner" data-icon="inline-start" />}{testing ? '测试中…' : '手动测试连接'}</Button><Button type="submit">保存配置</Button></div>
      </footer>
    </form>
  </NativeDialog>;
}
