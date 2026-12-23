import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.DEV) {
  // Test hook for driving the app from browser automation.
  void Promise.all([import('./state/shmeejay-state'), import('./audio/engine'), import('./controls/control-event')]).then(
    ([state, engine, events]) => {
      (window as unknown as Record<string, unknown>).__shmeejay = {
        getState: state.getState,
        getEngine: engine.getEngine,
        dispatch: events.dispatch,
      };
    },
  );
}
