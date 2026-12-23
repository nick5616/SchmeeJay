import { useEffect, useRef, type ReactNode } from 'react';
import { runVisuals, type VisualSource, type VisualsHandle } from './loop';
import { VisualRenderer } from './renderer';

/** A canvas showing a scene from a source. Shows `fallback` without WebGL2. */
export function VisualsCanvas(props: {
  source: VisualSource;
  flashLimiter: boolean;
  batterySaver: boolean;
  className?: string;
  fallback?: ReactNode;
  onHandle?: (h: VisualsHandle | null) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const handle = useRef<VisualsHandle | null>(null);
  const { source, onHandle } = props;
  useEffect(() => {
    if (!ref.current) return;
    const h = runVisuals(ref.current, source, { flashLimiter: props.flashLimiter, batterySaver: props.batterySaver });
    handle.current = h;
    onHandle?.(h);
    return () => {
      h?.stop();
      handle.current = null;
      onHandle?.(null);
    };
    // Options are applied by the effect below without restarting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, onHandle]);
  useEffect(() => {
    handle.current?.setOptions({ flashLimiter: props.flashLimiter, batterySaver: props.batterySaver });
  }, [props.flashLimiter, props.batterySaver]);
  if (!VisualRenderer.supported()) return <>{props.fallback ?? null}</>;
  return <canvas ref={ref} className={props.className} />;
}
