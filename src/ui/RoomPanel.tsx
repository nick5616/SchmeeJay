// The DJ's room panel: make or open a room, share its link, go ON AIR, and see
// who's listening.
import { useState } from 'react';
import { useStore, update, toast } from '../state/shmeejay-state';
import { CREATE_KEY, forgetRoom, inviteLink, savedRooms, type RoomSettings } from '../room/api';
import { closeRoom, createRoom, openRoom, rotateLink, setOnAir, setVj, updateRoomSettings } from '../room/dj-room';

function CreateOrOpen() {
  const [name, setName] = useState('');
  const [rooms, setRooms] = useState(savedRooms);
  const room = useStore((s) => s.room);
  return (
    <>
      <form
        className="rp-create"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void createRoom(name.trim());
        }}
      >
        <label>
          New room
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Late night" maxLength={60} />
        </label>
        <button className="rp-primary" disabled={!name.trim() || room.status === 'connecting'}>
          Create
        </button>
      </form>
      {rooms.length > 0 && (
        <div className="rp-saved">
          <div className="rp-sub">Your rooms</div>
          {rooms.map((r) => (
            <div key={r.slug} className="rp-saved-row">
              <span>{r.name}</span>
              <button onClick={() => void openRoom(r.slug)} disabled={room.status === 'connecting'}>
                Open
              </button>
              <button
                className="rp-forget"
                title="Forget this room on this computer (you won't be able to host it again)"
                onClick={() => {
                  if (!confirm(`Forget "${r.name}"? This browser holds its only host key.`)) return;
                  forgetRoom(r.slug);
                  setRooms(savedRooms());
                }}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function OpenRoom() {
  const room = useStore((s) => s.room);
  const link = room.slug && room.inviteToken ? inviteLink(room.slug, room.inviteToken) : '';
  const listeners = room.participants.filter((p) => !p.roles.includes('host'));
  const [cap, setCap] = useState(String(room.settings?.listenerCap ?? 25));
  return (
    <>
      <div className="rp-name">{room.name}</div>
      <div className="rp-link">
        <input readOnly value={link} onFocus={(e) => e.target.select()} />
        <button
          onClick={() => {
            void navigator.clipboard.writeText(link).then(() => toast('Room link copied.'));
          }}
        >
          Copy
        </button>
      </div>
      <div className="rp-row">
        <button className={`rp-onair ${room.onAir ? 'on' : ''}`} disabled={room.busy} onClick={() => void setOnAir(!room.onAir)}>
          {room.onAir ? 'End session' : 'Go ON AIR'}
        </button>
        <button onClick={() => void rotateLink()} title="Make a new link and cut off the old one">
          New link
        </button>
        <button onClick={() => void closeRoom()}>Close room</button>
      </div>
      <div className="rp-sub">
        {room.onAir ? 'On air: listeners hear the master.' : 'Lobby: people with the link wait here until you go ON AIR.'}
        {' '}Clock {room.clock.synced ? `synced (${room.clock.rttMs.toFixed(0)} ms round trip)` : 'syncing…'}
      </div>
      <div className="rp-sub">
        Listeners {listeners.length} / {room.settings?.listenerCap ?? 25}
      </div>
      <ul className="rp-people">
        {room.participants.map((p) => (
          <li key={p.identity}>
            {p.name}
            {p.roles.includes('host') && <span className="rp-tag">DJ</span>}
            {!p.roles.includes('host') && (
              <button
                className={`rp-vj ${p.roles.includes('vj') ? 'on' : ''}`}
                title={p.roles.includes('vj') ? 'Take back visuals control' : 'Let them change the room visuals'}
                onClick={() => void setVj(p.identity, !p.roles.includes('vj'))}
              >
                VJ
              </button>
            )}
          </li>
        ))}
      </ul>
      <form
        className="rp-settings"
        onSubmit={(e) => {
          e.preventDefault();
          const n = Number(cap);
          if (n >= 1 && n <= 100) void updateRoomSettings({ ...room.settings, listenerCap: n });
        }}
      >
        <label>
          Listener cap
          <input type="number" min={1} max={100} value={cap} onChange={(e) => setCap(e.target.value)} />
        </label>
        <button>Save</button>
      </form>
      {room.settings && <RequestSettings settings={room.settings} />}
    </>
  );
}

function RequestSettings({ settings }: { settings: RoomSettings }) {
  const [who, setWho] = useState(settings.whoCanRequest);
  const [names, setNames] = useState((settings.requesters ?? []).join(', '));
  const [limit, setLimit] = useState(String(settings.openRequestLimit));
  const [cooldown, setCooldown] = useState(String(Math.round(settings.requestCooldownSec / 60 * 10) / 10));
  const [youtube, setYoutube] = useState(settings.allowYouTube);
  return (
    <form
      className="rp-requests"
      onSubmit={(e) => {
        e.preventDefault();
        void updateRoomSettings({
          ...settings,
          whoCanRequest: who,
          requesters: names.split(',').map((n) => n.trim()).filter(Boolean),
          openRequestLimit: Math.max(1, Math.min(10, Math.round(Number(limit) || 2))),
          requestCooldownSec: Math.max(0, Math.min(3600, Math.round((Number(cooldown) || 0) * 60))),
          allowYouTube: youtube,
        });
      }}
    >
      <div className="rp-sub">Requests</div>
      <label>
        Who can request
        <select value={who} onChange={(e) => setWho(e.target.value as RoomSettings['whoCanRequest'])}>
          <option value="everyone">Everyone</option>
          <option value="named">Named people</option>
          <option value="nobody">Nobody</option>
        </select>
      </label>
      {who === 'named' && (
        <label>
          Names (as they join), comma separated
          <input value={names} onChange={(e) => setNames(e.target.value)} placeholder="Sam, Alex" />
        </label>
      )}
      <div className="rp-row">
        <label>
          Open per person
          <input type="number" min={1} max={10} value={limit} onChange={(e) => setLimit(e.target.value)} />
        </label>
        <label>
          Cooldown (min)
          <input type="number" min={0} max={60} step={0.5} value={cooldown} onChange={(e) => setCooldown(e.target.value)} />
        </label>
      </div>
      <label className="rp-check">
        <input type="checkbox" checked={youtube} onChange={(e) => setYoutube(e.target.checked)} /> Allow YouTube videos
      </label>
      <button>Save request settings</button>
    </form>
  );
}

export function RoomPanel() {
  const open = useStore((s) => s.room.panelOpen);
  const status = useStore((s) => s.room.status);
  const error = useStore((s) => s.room.error);
  const djName = useStore((s) => s.room.djName);
  if (!open) return null;
  return (
    <div className="settings room-panel">
      <div className="settings-head">
        <strong>Room</strong>
        <button className="close" onClick={() => update((s) => void (s.room.panelOpen = false))}>
          ✕
        </button>
      </div>
      <label>
        Your name in the room
        <input
          value={djName}
          maxLength={32}
          disabled={status === 'open'}
          onChange={(e) => {
            const v = e.target.value;
            update((s) => void (s.room.djName = v));
            localStorage.setItem('shmeejay.djName', v);
          }}
        />
      </label>
      {status === 'error' && <div className="rp-error">{error}</div>}
      {status === 'error' && error?.includes('create key') && (
        <label>
          Create key for this server
          <input type="password" defaultValue={localStorage.getItem(CREATE_KEY) ?? ''} onChange={(e) => localStorage.setItem(CREATE_KEY, e.target.value)} />
        </label>
      )}
      {status === 'connecting' && <div className="rp-sub">Connecting…</div>}
      {status === 'open' ? <OpenRoom /> : <CreateOrOpen />}
    </div>
  );
}

/** Reactions from listeners float up over the decks. */
export function FloatingReactions() {
  const reactions = useStore((s) => s.room.reactions);
  return (
    <div className="floating-reactions" aria-hidden>
      {reactions.map((r) => (
        <span key={r.id} className="float-emoji" style={{ left: `${10 + ((r.id * 37) % 80)}%` }} title={r.from}>
          {r.emoji}
        </span>
      ))}
    </div>
  );
}
