import { Button } from '@deepseek-ai/dsh-client-ui-primitives';

export function WorkbenchEmpty({ title, description, action, onAction, disabled, error = false }: {
  title: string;
  description?: string;
  action: string;
  onAction: () => void;
  disabled?: boolean;
  error?: boolean;
}) {
  return <div className="sw-empty">
    <div role={error ? 'alert' : undefined}>
      <p className="sw-empty-title">{title}</p>
      {description && <p className="sw-empty-description">{description}</p>}
    </div>
    <Button type="button" size="sm" variant="outline" onClick={onAction} disabled={disabled}>{action}</Button>
  </div>;
}
