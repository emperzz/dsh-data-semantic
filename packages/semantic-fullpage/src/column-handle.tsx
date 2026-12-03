import { clampWidth } from '@deepseek-ai/dsh-client-ui-layout/src/client/columns.ts';
import { useEffect, useRef, useState, type PointerEvent } from 'react';

type ResizeEvent = PointerEvent<HTMLDivElement>;

export function ColumnHandle({ side, label, controls, width, min, max, onPreview, onCommit }: {
  side: 'sidebar' | 'chat'; label: string; controls: string;
  width: number; min: number; max: number;
  onPreview: (width: number | undefined) => void;
  onCommit: (width: number) => void;
}) {
  const drag = useRef<{ id: number; x: number; start: number; latest: number }>();
  const [dragging, setDragging] = useState(false);
  const direction = side === 'sidebar' ? 1 : -1;
  useEffect(() => () => {
    if (drag.current) onPreview(undefined);
  }, [onPreview]);

  function pointerWidth(event: ResizeEvent, start: NonNullable<typeof drag.current>) {
    return clampWidth(start.start + direction * (event.clientX - start.x), min, max);
  }

  function end(event: ResizeEvent, commit: boolean) {
    const start = drag.current;
    if (!start || event.pointerId !== start.id) return;
    drag.current = undefined;
    setDragging(false);
    onPreview(undefined);
    if (commit) {
      const next = pointerWidth(event, start);
      if (next !== start.start) onCommit(next);
    }
  }

  return <div className="sw-resize" data-side={side} data-dragging={dragging || undefined}
    role="separator" tabIndex={0} aria-orientation="vertical" aria-label={label} aria-controls={controls}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
    onKeyDown={(event) => {
      if (drag.current) return;
      const step = event.shiftKey ? 48 : 16;
      const positions: Record<string, number> = {
        ArrowLeft: width - direction * step, ArrowRight: width + direction * step, Home: min, End: max,
      };
      if (!Object.hasOwn(positions, event.key)) return;
      event.preventDefault();
      const next = clampWidth(positions[event.key], min, max);
      if (next !== width) onCommit(next);
    }}
    onPointerDown={(event) => {
      if (event.button !== 0 || drag.current) return;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, x: event.clientX, start: width, latest: width };
      setDragging(true);
    }}
    onPointerMove={(event) => {
      const start = drag.current;
      if (!start || event.pointerId !== start.id) return;
      const next = pointerWidth(event, start);
      if (next === start.latest) return;
      start.latest = next;
      onPreview(next);
    }}
    onPointerUp={(event) => end(event, true)}
    onPointerCancel={(event) => end(event, false)}
    onLostPointerCapture={(event) => end(event, false)} />;
}
