import { Button } from '@deepseek-ai/dsh-client-ui-primitives';

export function WorkbenchEmpty({ title, description, action, onAction, disabled, error = false }: {
  title: string;
  description?: string;
  disabled?: boolean;
  error?: boolean;
} & ({ action: string; onAction: () => void } | { action?: never; onAction?: never })) {
  return <div className="sw-empty">
    <div role={error ? 'alert' : undefined}>
      <p className="sw-empty-title">{title}</p>
      {description && <p className="sw-empty-description">{description}</p>}
    </div>
    {action && <Button type="button" size="sm" variant="outline" onClick={onAction} disabled={disabled}>{action}</Button>}
  </div>;
}
