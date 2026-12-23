import { update, getState } from '../../state/shmeejay-state';
import type { ControlId } from '../../controls/registry';

/** Pointer handlers that report the hovered control to learn mode. */
export function learnProps(id: ControlId) {
  return {
    'data-control': id,
    onPointerEnter: () => {
      if (getState().ui.learn) update((s) => void (s.ui.hovered = id));
    },
    onPointerLeave: () => {
      if (getState().ui.hovered === id) update((s) => void (s.ui.hovered = null));
    },
  };
}
