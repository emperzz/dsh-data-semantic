import { useId, useRef, useState } from 'react';
import type { AssetBindingOption } from '../../semantic-plugin/src/review-api.ts';

export function AssetBindingPicker({ label, description, path, value, options, error, onPick }: {
  label: string; description: string; path: string; value: unknown;
  options?: AssetBindingOption[]; error?: string; onPick: (id: string) => void;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = options?.find(({ id }) => id === value);
  const needle = query.trim().toLowerCase();
  const matches = options?.filter(({ id, name }) => id.toLowerCase().includes(needle) || name.toLowerCase().includes(needle));

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  return <div className="sw-field sw-binding-picker" onKeyDown={(event) => {
    if (open && event.key === 'Escape') {
      event.stopPropagation();
      close();
    }
  }}>
    <label htmlFor={id}>{label}</label>
    <button ref={trigger} id={id} type="button" className="sw-binding-trigger" aria-expanded={open}
      aria-controls={open ? id + '-options' : undefined} aria-describedby={id + '-description'}
      data-field-path={path} onClick={() => { setOpen(!open); setQuery(''); }}>
      {selected && <strong>{selected.name}</strong>}
      {typeof value === 'string' && value ? <code>{value}</code> : <span>选择引用</span>}
    </button>
    {!!value && <small className="sw-binding-state" data-unavailable={options && !selected?.usable || undefined}>
      {error ? '无法确认引用状态' : !options ? '正在读取引用状态…'
        : !selected ? '引用未在目录中找到' : selected.draft ? '包内草稿' : selected.usable ? '可用' : '目录中不可用'}
    </small>}
    <small id={id + '-description'} className="sw-field-description">{description}</small>
    {open && <div className="sw-binding-options" id={id + '-options'}>
      <label>按名称或 ID 搜索
        <input type="search" autoFocus value={query} onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }} />
      </label>
      {error && <p role="alert">{error}</p>}
      {!options && !error && <p role="status">正在读取引用目录…</p>}
      {matches?.length === 0 && <p>没有匹配的引用。</p>}
      {!!matches?.length && <ul aria-label="可选引用">{matches.map((option) =>
        <li key={option.id}>
          <button type="button" disabled={!option.usable} aria-pressed={option.id === value}
            onClick={() => { onPick(option.id); close(); }}>
            <strong>{option.name}</strong><code>{option.id}</code>
            <small>{option.draft === false && option.usable && '已发布 · '}
              {option.draft ? '包内草稿' : option.usable ? '可用' : '不可用'}</small>
          </button>
        </li>)}</ul>}
    </div>}
  </div>;
}
