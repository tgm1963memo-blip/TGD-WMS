import { Copy, Link2, Share2, UserPlus, X } from 'lucide-react';
import QRCode from 'react-qr-code';
import { useEffect, useState } from 'react';
import { IconLabel } from '../../components/ui/IconLabel.jsx';
import { C } from './handheldUi.jsx';
import {
  LOCATION_COUNT_INVITE_EXPIRY_OPTIONS,
  buildLocationCountInviteUrl,
  createLocationCountInvite,
  listLocationCountInvites,
  revokeLocationCountInvite,
} from '../../services/locationCountService.js';
import { formatSideLabel } from '../../utils/locationCodeUtils.js';

// Bottom sheet on the stock-count home: share a no-login link so other
// people can help count one room (or one side of it) in this session.

const fieldStyle = {
  width: '100%', boxSizing: 'border-box', background: C.inputBg, border: `1.5px solid ${C.border}`, borderRadius: 12,
  padding: '10px 8px', fontSize: 16, fontWeight: 700, color: C.text, outline: 'none', minHeight: 48,
};
const smallBtn = {
  flex: 1, minHeight: 48, borderRadius: 14, border: `1.5px solid ${C.border}`, background: C.surface,
  color: C.text, fontSize: 15, fontWeight: 800, cursor: 'pointer',
};

export function scopeLabel(room, side) {
  return side ? `ห้อง ${room} · ฝั่ง ${formatSideLabel(side)}` : `ห้อง ${room} (ทุกฝั่ง)`;
}

function formatTime(value) {
  if (!value) return '';
  try {
    return new Date(value).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  } catch { return ''; }
}

function InviteCard({ invite, onRevoke, busy }) {
  const url = buildLocationCountInviteUrl(invite.token);
  const [copied, setCopied] = useState(false);
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { window.prompt('คัดลอกลิงก์นี้', url); }
  }
  async function share() {
    try {
      await navigator.share({ title: 'ช่วยนับสต็อก', text: `ช่วยนับสต็อก ${scopeLabel(invite.room, invite.side)}`, url });
    } catch { /* cancelled */ }
  }

  return (
    <div data-testid="stock-count-invite" style={{ border: `2px solid ${invite.active ? C.border : C.borderLight}`, borderRadius: 18, padding: 12, display: 'grid', gap: 10, opacity: invite.active ? 1 : 0.6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
        <div style={{ fontWeight: 900, color: C.text }}>{scopeLabel(invite.room, invite.side)}</div>
        <div style={{ fontSize: 12, color: invite.active ? C.green : C.red, fontWeight: 800 }}>
          {invite.active ? (invite.expires_at ? `ถึง ${formatTime(invite.expires_at)}` : 'จนกว่าจะปิดรอบนับ') : (invite.revoked_at ? 'ปิดแล้ว' : 'หมดอายุ')}
        </div>
      </div>

      {invite.active && (
        <>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', background: C.inputBg, borderRadius: 14, padding: 10 }}>
            <div style={{ background: '#fff', padding: 6, borderRadius: 8, flexShrink: 0 }}>
              <QRCode value={url} size={104} title="QR code ลิงก์ชวนนับ" />
            </div>
            <div style={{ minWidth: 0, display: 'grid', gap: 4 }}>
              <span style={{ fontSize: 12, color: C.textSec, fontWeight: 700 }}>ให้สแกน หรือส่งลิงก์</span>
              <span data-testid="stock-count-invite-url" style={{ fontFamily: 'var(--font-mono)', fontSize: 12, fontWeight: 700, color: C.text, overflowWrap: 'anywhere' }}>{url}</span>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" style={smallBtn} onClick={copy}><IconLabel icon={Copy} size={16} gap={6}>{copied ? 'คัดลอกแล้ว' : 'คัดลอกลิงก์'}</IconLabel></button>
            {canShare && (
              <button type="button" style={{ ...smallBtn, border: 'none', background: C.primary, color: C.gold }} onClick={share}>
                <IconLabel icon={Share2} size={16} gap={6}>ส่งต่อ</IconLabel>
              </button>
            )}
          </div>
        </>
      )}

      <div style={{ display: 'grid', gap: 6 }}>
        <span style={{ fontSize: 12, color: C.textSec, fontWeight: 700 }}>เข้ามาช่วยแล้ว {invite.guests?.length ?? 0} คน</span>
        {(invite.guests ?? []).map((g) => (
          <div key={g.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', border: `1px solid ${C.border}`, borderRadius: 12 }}>
            <span aria-hidden="true" style={{ width: 32, height: 32, borderRadius: 999, background: C.frostLight, color: C.frost, fontWeight: 900, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              {String(g.display_name ?? '?').slice(0, 1)}
            </span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 800, fontSize: 14, color: C.text, overflowWrap: 'anywhere' }}>{g.display_name}{g.team ? ` · ${g.team}` : ''}</div>
              <div style={{ fontSize: 12, color: C.textSec }}>
                นับแล้ว {g.rows_counted ?? 0} แถว{g.last_location_code ? ` · ล่าสุด ${g.last_location_code}` : ''}
              </div>
            </div>
          </div>
        ))}
      </div>

      {invite.active && (
        <button type="button" disabled={busy} onClick={() => onRevoke(invite)}
          style={{ minHeight: 44, borderRadius: 14, border: '1.5px solid #fecaca', background: C.redLight, color: '#b91c1c', fontWeight: 800, cursor: 'pointer' }}>
          ปิดลิงก์ (คนที่เข้าอยู่จะบันทึกต่อไม่ได้)
        </button>
      )}
    </div>
  );
}

export function StockCountInviteSheet({ session, zones, defaultRoom, defaultSide, sidesForRoom, onClose }) {
  const [room, setRoom] = useState(defaultRoom || zones[0] || '');
  const [side, setSide] = useState(defaultSide || '');
  const [expires, setExpires] = useState('');
  const [invites, setInvites] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function refresh() {
    const { data, error: e } = await listLocationCountInvites(session.id);
    setLoading(false);
    if (e) { setError(e.message ?? 'โหลดลิงก์ไม่สำเร็จ'); return; }
    setInvites(data);
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { refresh(); }, [session.id]);

  async function handleCreate() {
    setBusy(true); setError('');
    const { error: e } = await createLocationCountInvite(session.id, { room, side: side || null, expiresHours: expires || null });
    setBusy(false);
    if (e) { setError(e.message ?? 'สร้างลิงก์ไม่สำเร็จ'); return; }
    await refresh();
  }

  async function handleRevoke(invite) {
    if (!window.confirm(`ปิดลิงก์ ${scopeLabel(invite.room, invite.side)}?`)) return;
    setBusy(true); setError('');
    const { error: e } = await revokeLocationCountInvite(invite.id);
    setBusy(false);
    if (e) { setError(e.message ?? 'ปิดลิงก์ไม่สำเร็จ'); return; }
    await refresh();
  }

  const sides = sidesForRoom(room);
  const active = invites.filter((i) => i.active);
  const inactive = invites.filter((i) => !i.active);

  return (
    <div role="dialog" aria-modal="true" aria-label="ชวนคนช่วยนับ"
      style={{ position: 'fixed', inset: 0, zIndex: 9000, background: 'rgba(9,17,28,0.55)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div style={{ width: '100%', maxWidth: 720, maxHeight: '92dvh', overflowY: 'auto', background: C.surface, borderRadius: '24px 24px 0 0', padding: '14px 16px 28px', boxSizing: 'border-box', display: 'grid', gap: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={{ margin: 0, fontSize: 20, fontWeight: 900, color: C.text }}>ชวนคนช่วยนับ</h2>
          <button type="button" aria-label="ปิด" onClick={onClose}
            style={{ width: 44, height: 44, border: 'none', background: C.borderLight, borderRadius: 12, color: C.textSec, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <p style={{ margin: 0, fontSize: 13, color: C.textSec }}>
          คนที่ได้ลิงก์ใส่ชื่อแล้วนับได้เลย ไม่ต้อง login · นับได้เฉพาะห้อง/ฝั่งที่เลือก และเห็นแค่หน้านับสต็อก
        </p>

        {error && <div style={{ padding: '10px 14px', background: C.redLight, borderRadius: 12, color: C.red, fontSize: 14, fontWeight: 700 }}>{error}</div>}

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label>
            <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>ห้อง</div>
            <select value={room} onChange={(e) => { setRoom(e.target.value); setSide(''); }} style={fieldStyle}>
              {zones.map((z) => <option key={z} value={z}>{z}</option>)}
            </select>
          </label>
          <label>
            <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>ฝั่ง</div>
            <select value={side} onChange={(e) => setSide(e.target.value)} style={fieldStyle}>
              <option value="">ทุกฝั่ง</option>
              {sides.map((s) => <option key={s} value={s}>{formatSideLabel(s)}</option>)}
            </select>
          </label>
        </div>
        <label>
          <div style={{ fontSize: 12, color: C.textSec, fontWeight: 700, marginBottom: 4 }}>ลิงก์ใช้ได้</div>
          <select value={expires} onChange={(e) => setExpires(e.target.value)} style={fieldStyle}>
            {LOCATION_COUNT_INVITE_EXPIRY_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <button type="button" disabled={busy || !room} onClick={handleCreate} data-testid="stock-count-invite-create"
          style={{ minHeight: 52, borderRadius: 16, border: 'none', background: C.primary, color: C.gold, fontSize: 16, fontWeight: 900, cursor: 'pointer' }}>
          <IconLabel icon={Link2} size={18} gap={8}>{busy ? 'กำลังสร้าง...' : 'สร้างลิงก์'}</IconLabel>
        </button>

        {loading && <div style={{ color: C.muted, textAlign: 'center' }}>กำลังโหลด...</div>}
        {active.map((i) => <InviteCard key={i.id} invite={i} onRevoke={handleRevoke} busy={busy} />)}
        {inactive.length > 0 && (
          <details>
            <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 800, color: C.textSec, minHeight: 44, display: 'flex', alignItems: 'center' }}>
              ลิงก์ที่ปิดแล้ว ({inactive.length})
            </summary>
            <div style={{ display: 'grid', gap: 10 }}>
              {inactive.map((i) => <InviteCard key={i.id} invite={i} onRevoke={handleRevoke} busy={busy} />)}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}

export function InviteButton({ onClick }) {
  return (
    <button type="button" onClick={onClick} data-testid="stock-count-invite-open"
      style={{ minHeight: 44, borderRadius: 12, border: `1px solid ${C.gold}`, background: 'transparent', color: C.gold, fontSize: 13, fontWeight: 800, padding: '0 10px', cursor: 'pointer', flexShrink: 0 }}>
      <IconLabel icon={UserPlus} size={16} gap={6}>ชวนช่วยนับ</IconLabel>
    </button>
  );
}
