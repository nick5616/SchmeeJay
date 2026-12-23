import { useEffect, useState } from 'react';
import { useStore } from '../state/shmeejay-state';

export function Toast() {
  const toast = useStore((s) => s.ui.toast);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!toast) return;
    setVisible(true);
    const t = window.setTimeout(() => setVisible(false), 3500);
    return () => window.clearTimeout(t);
  }, [toast]);
  if (!toast || !visible) return null;
  return <div className="toast">{toast.text}</div>;
}
