// One requestAnimationFrame loop for everything that follows the audio clock,
// so the UI reads deck positions once per frame without React re-renders.
type FrameFn = (now: number) => void;
const fns = new Set<FrameFn>();
let running = false;

function loop(now: number) {
  for (const f of fns) f(now);
  if (fns.size) requestAnimationFrame(loop);
  else running = false;
}

export function onFrame(fn: FrameFn): () => void {
  fns.add(fn);
  if (!running) {
    running = true;
    requestAnimationFrame(loop);
  }
  return () => fns.delete(fn);
}
