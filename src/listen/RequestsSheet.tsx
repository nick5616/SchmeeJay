// The listener's requests: the request form with its live preview, Up next,
// their own requests, and everyone else's open ones to upvote.
import { useEffect, useRef, useState } from 'react';
import type { Resolved } from '../room/api';
import type { LibraryHit, PlayableVia, Song, SongRequest } from '../room/protocol';
import { queryLibrary, resolveInput, sendRequest, setRequestsOpen, useListener, vote } from '../room/listener-room';
import { CHIP_LABELS, duration, isLink } from '../requests/links';

type Pick = { kind: 'candidate'; index: number } | { kind: 'library'; index: number } | { kind: 'text' };

function chipsFor(song: Song | undefined, onDeck: boolean, allowYouTube: boolean): PlayableVia[] {
  const out: PlayableVia[] = [];
  if (onDeck) out.push('deck');
  if (song?.links?.tidal) out.push('tidal');
  if (allowYouTube && song?.links?.youtube) out.push('youtube');
  if (song?.links?.soundcloud) out.push('soundcloud');
  return out.length ? out : ['none'];
}

function Chips({ via }: { via: PlayableVia[] }) {
  return (
    <span className="lr-chips">
      {via.map((c) => (
        <span key={c} className={`lr-chip lr-chip-${c}`}>
          {CHIP_LABELS[c]}
        </span>
      ))}
    </span>
  );
}

function SongLine({ song, input }: { song?: Song | LibraryHit; input?: string }) {
  const art = song && 'artUrl' in song ? song.artUrl : undefined;
  return (
    <span className="lr-song">
      {art ? <img className="lr-art" src={art} alt="" /> : <span className="lr-art lr-noart">♪</span>}
      <span className="lr-song-text">
        {song ? (
          <>
            <span className="lr-title">{song.title}</span>
            <span className="lr-artist">
              {song.artist}
              {song.durationMs ? ` · ${duration(song.durationMs)}` : ''}
              {song.isOwnTrack ? ' · original' : ''}
            </span>
          </>
        ) : (
          <span className="lr-title lr-text">“{input}”</span>
        )}
      </span>
    </span>
  );
}

function RequestForm() {
  const settings = useListener((s) => s.room?.settings);
  const allowYouTube = settings?.allowYouTube ?? true;
  const [what, setWhat] = useState('');
  const [note, setNote] = useState('');
  const [dedicate, setDedicate] = useState('');
  const [when, setWhen] = useState<'next' | 'whenever'>('whenever');
  const [resolved, setResolved] = useState<Resolved | null>(null);
  const [library, setLibrary] = useState<LibraryHit[]>([]);
  const [onDeck, setOnDeck] = useState(false);
  const [pick, setPick] = useState<Pick>({ kind: 'text' });
  const [looking, setLooking] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  // Look it up as they type.
  useEffect(() => {
    const text = what.trim();
    setError('');
    if (text.length < 2) {
      setResolved(null);
      setLibrary([]);
      setPick({ kind: 'text' });
      return;
    }
    const n = ++seq.current;
    setLooking(true);
    const t = window.setTimeout(() => {
      const lib = isLink(text) ? Promise.resolve([]) : queryLibrary({ text });
      void Promise.all([resolveInput(text).catch(() => null), lib]).then(([res, hits]) => {
        if (n !== seq.current) return;
        setLooking(false);
        setResolved(res);
        setLibrary(hits);
        setPick(res?.candidates.length ? { kind: 'candidate', index: 0 } : hits.length ? { kind: 'library', index: 0 } : { kind: 'text' });
      });
    }, 450);
    return () => window.clearTimeout(t);
  }, [what]);

  // Does the DJ have the picked song?
  const picked = pick.kind === 'candidate' ? resolved?.candidates[pick.index] : undefined;
  useEffect(() => {
    setOnDeck(false);
    if (!picked) return;
    let live = true;
    void queryLibrary({ song: { title: picked.title, artist: picked.artist, durationMs: picked.durationMs } }).then((hits) => {
      if (live) setOnDeck(hits.length > 0);
    });
    return () => {
      live = false;
    };
  }, [picked?.title, picked?.artist, picked?.durationMs]);

  if (settings?.whoCanRequest === 'nobody') return <div className="ls-muted">The DJ turned requests off.</div>;

  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const q = await sendRequest({
        input: what.trim(),
        candidate: pick.kind === 'candidate' ? pick.index : undefined,
        library: pick.kind === 'library' ? library[pick.index] : undefined,
        onDeck: pick.kind === 'candidate' && onDeck,
        note: note.trim() || undefined,
        dedicateTo: dedicate.trim() || undefined,
        when,
      });
      setSent(q.song ? `${q.song.title} – ${q.song.artist}` : `“${q.input}”`);
      setWhat('');
      setNote('');
      setDedicate('');
      setWhen('whenever');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const options: { key: string; pick: Pick; song?: Song | LibraryHit; via: PlayableVia[]; label?: string }[] = [
    ...library.map((h, i) => ({ key: `l${i}`, pick: { kind: 'library', index: i } as Pick, song: h, via: ['deck'] as PlayableVia[], label: "In the DJ's library" })),
    ...(resolved?.candidates ?? []).map((c, i) => ({
      key: `c${i}`,
      pick: { kind: 'candidate', index: i } as Pick,
      song: c,
      via: chipsFor(c, pick.kind === 'candidate' && pick.index === i && onDeck, allowYouTube),
    })),
  ];
  const same = (a: Pick, b: Pick) => a.kind === b.kind && (a.kind === 'text' || (b.kind !== 'text' && a.index === b.index));

  return (
    <form
      className="lr-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (what.trim() && !busy) void submit();
      }}
    >
      <label>
        What
        <input
          value={what}
          maxLength={300}
          onChange={(e) => {
            setWhat(e.target.value);
            setSent('');
          }}
          placeholder="Paste a link, search a title, or describe it"
          autoComplete="off"
        />
      </label>
      {what.trim().length >= 2 && (
        <div className="lr-preview" aria-live="polite">
          {looking && <div className="ls-muted ls-small">Looking it up…</div>}
          {!looking &&
            options.map((o) => (
              <button type="button" key={o.key} className={`lr-option ${same(pick, o.pick) ? 'on' : ''}`} onClick={() => setPick(o.pick)}>
                <SongLine song={o.song} />
                <Chips via={o.via} />
                {o.label && <span className="lr-option-label">{o.label}</span>}
              </button>
            ))}
          {!looking && (
            <button type="button" className={`lr-option ${pick.kind === 'text' ? 'on' : ''}`} onClick={() => setPick({ kind: 'text' })}>
              <SongLine input={what.trim()} />
              <span className="lr-option-label">{options.length ? 'None of these: send what I typed' : 'Send as text for the DJ'}</span>
            </button>
          )}
        </div>
      )}
      <label>
        Note <span className="ls-muted ls-small">{note.length}/140</span>
        <input value={note} maxLength={140} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
      </label>
      <div className="lr-row">
        <label>
          Dedicate to
          <input value={dedicate} maxLength={32} onChange={(e) => setDedicate(e.target.value)} placeholder="Optional" />
        </label>
        <div className="lr-when" role="radiogroup" aria-label="When">
          <span>When</span>
          <button type="button" className={`ls-chip ${when === 'next' ? 'on' : ''}`} onClick={() => setWhen('next')} aria-pressed={when === 'next'}>
            Next
          </button>
          <button type="button" className={`ls-chip ${when === 'whenever' ? 'on' : ''}`} onClick={() => setWhen('whenever')} aria-pressed={when === 'whenever'}>
            Whenever
          </button>
        </div>
      </div>
      {error && <div className="ls-error">{error}</div>}
      {sent && <div className="lr-sent">Sent: {sent}</div>}
      {settings?.whoCanRequest === 'named' && <div className="ls-muted ls-small">Only people the DJ named can request in this room.</div>}
      <button className="ls-listen" disabled={!what.trim() || busy || looking}>
        {busy ? 'Sending…' : 'Send request'}
      </button>
      <div className="ls-muted ls-small">
        Up to {settings?.openRequestLimit ?? 2} open at a time
        {settings?.requestCooldownSec ? `, one every ${Math.round(settings.requestCooldownSec / 60) || 1} min` : ''}.
      </div>
    </form>
  );
}

const STATUS: Record<SongRequest['status'], string> = {
  open: 'Waiting for the DJ',
  upNext: 'Up next',
  played: 'Played',
  declined: 'Declined',
  saved: 'Saved by the DJ for later',
};

function RequestRow({ q, mine }: { q: SongRequest; mine: boolean }) {
  const me = useListener((s) => s.identity);
  const voted = q.upvotes.includes(me);
  const canVote = !mine && (q.status === 'open' || q.status === 'upNext');
  return (
    <li className={`lr-req lr-${q.status}`} data-request={q.id}>
      <SongLine song={q.song} input={q.input} />
      <span className="lr-req-meta">
        {mine ? <span className={`lr-status lr-status-${q.status}`}>{STATUS[q.status]}</span> : <span>{q.fromName}</span>}
        {q.dedicateTo && <span>for {q.dedicateTo}</span>}
        {mine && q.status === 'declined' && q.declineReason && <span className="lr-reason">{q.declineReason}</span>}
      </span>
      {canVote ? (
        <button className={`lr-vote ${voted ? 'on' : ''}`} onClick={() => void vote(q.id, !voted).catch(() => {})} aria-pressed={voted} aria-label="Upvote">
          ▲ {q.upvotes.length}
        </button>
      ) : (
        <span className="lr-votes">▲ {q.upvotes.length}</span>
      )}
    </li>
  );
}

export function RequestsSheet() {
  const requests = useListener((s) => s.requests);
  const me = useListener((s) => s.identity);
  const upNext = requests.filter((q) => q.status === 'upNext');
  const mine = requests.filter((q) => q.from === me).sort((a, b) => b.createdAt - a.createdAt);
  const others = requests
    .filter((q) => q.from !== me && q.status === 'open')
    .sort((a, b) => b.upvotes.length - a.upvotes.length || a.createdAt - b.createdAt);
  return (
    <div className="ls-sheet lr-sheet" role="dialog" aria-label="Requests">
      <div className="ls-sheet-head">
        <strong>Requests</strong>
        <button className="ls-x" onClick={() => setRequestsOpen(false)} aria-label="Close">
          ✕
        </button>
      </div>
      <RequestForm />
      {upNext.length > 0 && (
        <section>
          <h3>Up next</h3>
          <ul className="lr-list">
            {upNext.map((q) => (
              <RequestRow key={q.id} q={q} mine={q.from === me} />
            ))}
          </ul>
        </section>
      )}
      {mine.length > 0 && (
        <section>
          <h3>Your requests</h3>
          <ul className="lr-list">
            {mine.map((q) => (
              <RequestRow key={q.id} q={q} mine />
            ))}
          </ul>
        </section>
      )}
      {others.length > 0 && (
        <section>
          <h3>Open requests</h3>
          <ul className="lr-list">
            {others.map((q) => (
              <RequestRow key={q.id} q={q} mine={false} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
