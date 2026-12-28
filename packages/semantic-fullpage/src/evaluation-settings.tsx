import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { maxConcurrentQuestions } from '../../semantic-eval/src/concurrency.ts';
import { evaluationSettingsPath, type EvaluationSettings } from '../../semantic-plugin/src/evaluation-api.ts';
import { EvaluationError, evaluationRequest } from './evaluation-controls.tsx';

type Draft = Pick<EvaluationSettings, 'revision' | 'modelId' | 'concurrency'>;
const request = (signal?: AbortSignal, body?: Draft) =>
  evaluationRequest<EvaluationSettings>({}, signal, body, evaluationSettingsPath);
const errorMessage = (error: unknown) => error instanceof EvaluationError ? error.message : '评测设置请求失败，请重试。';

export function EvaluationSettingsPane({ dataset, onAccessLost, onSaved, onRun }: {
  dataset: string;
  onAccessLost: (message: string) => void; onSaved: () => void; onRun: () => void;
}) {
  const [settings, setSettings] = useState<EvaluationSettings>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    void request(controller.signal).then((value) => {
      if (!controller.signal.aborted) setSettings(value);
    }, (failure) => {
      if (!controller.signal.aborted) {
        setSettings(undefined);
        setError(errorMessage(failure));
        if (failure instanceof EvaluationError && failure.status === 401) onAccessLost(failure.message);
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [onAccessLost, reload]);

  function edit(change: Partial<Draft>) {
    setSettings((current) => current && { ...current, ...change, counts: undefined });
    setError(undefined);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || loading || saving) return;
    const { revision, modelId, concurrency } = settings;
    setSaving(true);
    setError(undefined);
    try {
      setSettings(await request(undefined, { revision, modelId, concurrency }));
      onSaved();
    } catch (failure) {
      if (failure instanceof EvaluationError && failure.status === 401) {
        setSettings(undefined);
        onAccessLost(failure.message);
      }
      setError(errorMessage(failure));
    } finally { setSaving(false); }
  }

  const selected = settings?.models.find(({ id }) => id === settings.modelId);
  const locked = loading || saving;
  return <section className="sw-index sw-eval-settings" aria-label="评测设置">
    <header className="sw-eval-action-bar">
      <h3>评测设置</h3>
      <Button type="button" size="sm" variant="outline" disabled={locked} onClick={() => setReload((value) => value + 1)}>重新载入设置</Button>
    </header>
    {loading && <p role="status">正在读取评测设置…</p>}
    {error && <p className="sw-error" role="alert">{error}</p>}
    {settings && <form className="sw-eval-settings-form" onSubmit={(event) => void save(event)}>
      {settings.available
        ? <p>受管 {dataset} 已就绪 · {settings.available.questions.toLocaleString('en-US')} 题 · {settings.available.databases} 个候选库</p>
        : <p role="status">请在正式工作台的「评测」中下载 {dataset}，完成后重新载入设置。</p>}
      <label className="sw-field">评测模型
        <select aria-label="评测模型" required disabled={locked} value={selected?.id ?? ''}
          onChange={(event) => edit({ modelId: event.target.value })}>
          <option value="">选择模型</option>
          {settings.models.map((model) => <option key={model.id} value={model.id}>
            {model.label}
          </option>)}
        </select>
      </label>
      {!settings.models.length && <p className="sw-field-description">请先在 DSH 的模型设置中添加模型，然后重新载入评测设置。</p>}
      <label className="sw-field">并行题数
        <select aria-label="并行题数" disabled={locked} value={settings.concurrency}
          onChange={event => edit({ concurrency: Number(event.target.value) })}>
          {Array.from({ length: maxConcurrentQuestions }, (_, i) =>
            <option key={i} value={i + 1}>{i === 0 ? '1 题（串行）' : (i + 1) + ' 题'}</option>)}
        </select>
      </label>
      <small className="sw-field-description">答题与 Agent 复核共用，启动或继续执行时生效。答题时每题独占一个容器，建议从 2 题开始，遇到模型限流或内存不足时调低。</small>
      {settings.counts && <p role="status">已保存 · <span>{settings.counts.questions} 题 · {settings.counts.databases} 个候选库</span></p>}
      <div className="sw-eval-actions">
        <Button type="submit" size="sm" disabled={locked || !selected || !settings.available}>{saving ? '正在校验并保存…' : '保存设置'}</Button>
        {settings.counts && <Button type="button" size="sm" variant="outline" onClick={onRun}>去运行模型</Button>}
      </div>
    </form>}
  </section>;
}
