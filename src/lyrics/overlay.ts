// Draws lyrics over the visuals: a large current line with the next line under
// it, and a word-by-word highlight when the lyrics have word times. Plain DOM
// (not React), so the same code runs in the projector window. Updates the
// page only when the line or word changes.
import { lineAt, wordAt, type LyricLine } from './lrc';
import type { ShownLyrics } from './pick';
import type { LyricsLook } from '../visuals/scene';

const CSS = `
.shj-lyrics{position:absolute;inset:0;container-type:size;pointer-events:none;display:flex;flex-direction:column;
  align-items:center;gap:2.2cqh;padding:6cqh 6cqw;box-sizing:border-box;text-align:center;
  font-family:system-ui,-apple-system,"Segoe UI",sans-serif;--ly-size:1;--ly-hl:#ffd84d;--ly-pad-bottom:0px}
.shj-lyrics[hidden]{display:none}
.shj-lyrics[data-pos=top]{justify-content:flex-start}
.shj-lyrics[data-pos=middle]{justify-content:center}
.shj-lyrics[data-pos=bottom]{justify-content:flex-end;padding-bottom:calc(6cqh + var(--ly-pad-bottom))}
.shj-ly-stack{max-width:100%;display:flex;flex-direction:column;gap:.35em;font-size:calc(var(--ly-size) * clamp(12px, 5.4cqw, 68px))}
.shj-lyrics[data-count="2"] .shj-ly-stack{font-size:calc(var(--ly-size) * clamp(11px, 4cqw, 52px))}
.shj-ly-cur{font-weight:800;line-height:1.15;color:#fff;letter-spacing:-.01em;text-wrap:balance;
  text-shadow:0 2px 3px #000c,0 0 24px #000a;min-height:1.15em}
.shj-ly-cur.plain{color:var(--ly-hl)}
.shj-ly-next{font-weight:600;font-size:.62em;line-height:1.2;color:#fff;opacity:.62;text-wrap:balance;text-shadow:0 1px 3px #000c;min-height:1.2em}
.shj-ly-cur.in{animation:shj-ly-in .18s ease-out}
@keyframes shj-ly-in{from{opacity:.2;transform:translateY(.15em)}to{opacity:1;transform:none}}
.shj-ly-cur .w{transition:color .08s}
.shj-ly-cur .w.sung{color:var(--ly-hl)}
.shj-ly-cur .w.now{background:linear-gradient(90deg,var(--ly-hl) calc(var(--p,0)*100%),#fff calc(var(--p,0)*100%));
  -webkit-background-clip:text;background-clip:text;color:transparent}
`;

function injectCss(doc: Document) {
  if (doc.getElementById('shj-lyrics-css')) return;
  const style = doc.createElement('style');
  style.id = 'shj-lyrics-css';
  style.textContent = CSS;
  doc.head.append(style);
}

interface Stack {
  el: HTMLDivElement;
  cur: HTMLDivElement;
  next: HTMLDivElement;
  docId: string;
  line: number;
  word: number;
  words: HTMLSpanElement[];
  /** Before the first line and not near it yet: nothing to read. */
  early: boolean;
}

/** The first line shows as "next" this long before it's sung. */
const INTRO_PREVIEW_MS = 8000;

export class LyricsOverlay {
  readonly root: HTMLDivElement;
  private stacks: Stack[] = [];
  private raf = 0;
  private win: Window;

  constructor(
    host: HTMLElement,
    private shown: () => ShownLyrics[],
    private look: () => LyricsLook,
  ) {
    const doc = host.ownerDocument;
    this.win = doc.defaultView ?? window;
    injectCss(doc);
    this.root = doc.createElement('div');
    this.root.className = 'shj-lyrics';
    this.root.setAttribute('aria-live', 'off');
    host.append(this.root);
  }

  start(): this {
    const tick = () => {
      this.raf = this.win.requestAnimationFrame(tick);
      this.render();
    };
    tick();
    return this;
  }

  stop(): void {
    this.win.cancelAnimationFrame(this.raf);
    this.root.remove();
  }

  render(): void {
    const look = this.look();
    const items = look.show ? this.shown() : [];
    const hidden = !items.length;
    if (this.root.hidden !== hidden) this.root.hidden = hidden;
    if (hidden) return;
    if (this.root.dataset.pos !== look.pos) this.root.dataset.pos = look.pos;
    if (this.root.dataset.count !== String(items.length)) this.root.dataset.count = String(items.length);
    const size = String(look.size);
    if (this.root.style.getPropertyValue('--ly-size') !== size) this.root.style.setProperty('--ly-size', size);
    while (this.stacks.length > items.length) this.stacks.pop()!.el.remove();
    while (this.stacks.length < items.length) this.stacks.push(this.makeStack());
    items.forEach((item, i) => this.update(this.stacks[i], item));
  }

  private makeStack(): Stack {
    const doc = this.root.ownerDocument;
    const el = doc.createElement('div');
    el.className = 'shj-ly-stack';
    const cur = doc.createElement('div');
    cur.className = 'shj-ly-cur';
    const next = doc.createElement('div');
    next.className = 'shj-ly-next';
    el.append(cur, next);
    this.root.append(el);
    return { el, cur, next, docId: '', line: -2, word: -2, words: [], early: false };
  }

  private update(st: Stack, { doc, pos }: ShownLyrics) {
    const lines = doc.lines;
    const idx = lineAt(lines, pos);
    const early = idx < 0 && (lines[0]?.t ?? 0) - pos > INTRO_PREVIEW_MS;
    if (st.docId !== doc.id || st.line !== idx || st.early !== early) {
      st.docId = doc.id;
      st.line = idx;
      st.early = early;
      st.word = -2;
      this.setLine(st, idx >= 0 ? lines[idx] : null);
      st.next.textContent = early ? '' : nextText(lines, idx);
    }
    if (idx < 0 || !st.words.length) return;
    const w = wordAt(lines[idx], lines[idx + 1]?.t, pos);
    if (!w) return;
    if (w.index !== st.word) {
      st.word = w.index;
      st.words.forEach((span, i) => {
        span.className = i < w.index ? 'w sung' : i === w.index ? 'w now' : 'w';
      });
    }
    if (w.index >= 0) st.words[w.index].style.setProperty('--p', w.progress.toFixed(3));
  }

  private setLine(st: Stack, line: LyricLine | null) {
    const doc = this.root.ownerDocument;
    st.words = [];
    st.cur.replaceChildren();
    st.cur.classList.remove('plain', 'in');
    if (line?.words?.length) {
      for (const w of line.words) {
        const span = doc.createElement('span');
        span.className = 'w';
        span.textContent = w.text;
        st.words.push(span);
        st.cur.append(span);
      }
    } else if (line?.text) {
      st.cur.textContent = line.text;
      st.cur.classList.add('plain');
    }
    // Restart the fade-in for the new line.
    void st.cur.offsetWidth;
    st.cur.classList.add('in');
  }
}

/** The next line with words in it (skipping instrumental gaps), or ''. */
function nextText(lines: readonly LyricLine[], idx: number): string {
  for (let i = idx + 1; i < lines.length && i < idx + 4; i++) if (lines[i].text) return lines[i].text;
  return '';
}
