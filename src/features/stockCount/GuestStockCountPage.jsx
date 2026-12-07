import { ArrowRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { IconLabel } from '../../components/ui/IconLabel.jsx';
import { C } from '../handheld/handheldUi.jsx';
import { StockCountScreen } from '../handheld/StockCountWorkflow.jsx';
import { scopeLabel } from '../handheld/StockCountInviteSheet.jsx';
import {
  clearGuestCredentials,
  getGuestCountContext,
  getGuestCountExpected,
  getGuestInviteInfo,
  joinGuestCount,
  readGuestCredentials,
  recordGuestCountRow,
  saveGuestCredentials,
  searchGuestCountTracking,
  suggestGuestCountTracking,
} from '../../services/locationCountGuestService.js';

// /count/:token -- public page (no login) for someone a staff member invited
// to help with a stock count. They type a name once; the guest key the
// server returns is kept on this device so reopening the link continues.

export function buildGuestCountApi(token, guestKey, onInvalid) {
  const fail = (error) => {
    if (error && onInvalid) onInvalid(error.message ?? '');
    return error;
  };
  // Known once the context loads; lets the screen tell this helper's own
  // saved rows from everyone else's.
  let guestId = null;
  return {
    isGuest: true,
    showPhotos: false,
    isMine: (line) => Boolean(guestId) && line.counted_by_guest_id === guestId,
    async load() {
      const { data, error } = await getGuestCountContext(token, guestKey);
      if (error) { fail(error); return { locations: [], session: null, error }; }
      guestId = data.guest?.id ?? null;
      return {
        session: data.session,
        locations: (data.locations ?? []).map((l) => ({ id: l.id, code: l.code, displayName: l.display_name ?? null })),
        lines: data.lines ?? [],
        saves: data.row_saves ?? [],
        scope: { room: data.room, side: data.side, guestName: [data.guest?.display_name, data.guest?.team].filter(Boolean).join(' · ') },
        error: null,
      };
    },
    async lines() {
      const { data, error } = await getGuestCountContext(token, guestKey);
      return { data: data?.lines ?? [], saves: data?.row_saves ?? [], error };
    },
    expected: (locationId) => getGuestCountExpected(token, guestKey, locationId),
    record: (_sessionId, locationId, results, expectedVersion) => recordGuestCountRow(token, guestKey, locationId, results, expectedVersion),
    search: (_sessionId, query) => searchGuestCountTracking(token, guestKey, query),
    suggest: (code) => suggestGuestCountTracking(token, guestKey, code),
    start: async () => ({ data: null, error: new Error('ไม่มีสิทธิ์เริ่มรอบนับ') }),
    submit: async () => ({ data: null, error: new Error('ไม่มีสิทธิ์ส่งผลการนับ') }),
  };
}

const inputStyle = {
  width: '100%', boxSizing: 'border-box', minHeight: 56, borderRadius: 14, border: `2px solid ${C.border}`,
  background: C.surface, padding: '0 14px', fontSize: 18, fontWeight: 700, color: C.text, outline: 'none',
};

function JoinScreen({ token, info, onJoined }) {
  const [name, setName] = useState('');
  const [team, setTeam] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handleJoin(event) {
    event.preventDefault();
    if (!name.trim()) { setError('กรุณาใส่ชื่อ'); return; }
    setBusy(true); setError('');
    const { data, error: e } = await joinGuestCount(token, name.trim(), team.trim() || null);
    setBusy(false);
    if (e) { setError(e.message ?? 'เข้าร่วมไม่สำเร็จ'); return; }
    onJoined({ guestKey: data.guest_key, name: data.display_name });
  }

  return (
    <div style={{ minHeight: '100dvh', background: C.primary, display: 'flex', justifyContent: 'center' }}>
      <div style={{ width: '100%', maxWidth: 520, display: 'flex', flexDirection: 'column' }}>
        <div style={{ padding: '40px 24px 28px', display: 'grid', gap: 8 }}>
          <span style={{ color: C.gold, fontSize: 13, fontWeight: 800 }}>TGC WMS · ช่วยนับสต็อก</span>
          <h1 style={{ margin: 0, color: '#fff', fontSize: 26, fontWeight: 900, lineHeight: 1.3 }}>คุณได้รับเชิญให้ช่วยนับสต็อก</h1>
          <span style={{ color: '#cbd5e1', fontSize: 14 }}>ไม่ต้อง login แค่ใส่ชื่อก็เริ่มได้</span>
        </div>
        <form onSubmit={handleJoin} style={{ flex: 1, background: C.bg, borderRadius: '24px 24px 0 0', padding: '20px 16px 28px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ background: C.surface, border: `1.5px solid ${C.border}`, borderRadius: 16, padding: 14, display: 'grid', gap: 8 }}>
            <Row label="รอบนับ" value={info.count_no} mono />
            <Row label="นับได้ที่" value={`${scopeLabel(info.room, info.side)} · ${info.location_count} แถว`} />
            {info.invited_by && <Row label="ชวนโดย" value={info.invited_by} />}
          </div>
          {error && <div style={{ padding: '10px 14px', background: C.redLight, borderRadius: 12, color: C.red, fontSize: 14, fontWeight: 700 }}>{error}</div>}
          <label style={{ display: 'grid', gap: 6 }}>
            <span style={{ fontSize: 14, fontWeight: 800, color: C.text }}>ชื่อของคุณ <span style={{ color: '#b91c1c' }}>*</span></span>
            <input data-testid="guest-count-name" type="text" autoComplete="name" maxLength={60} value={name}
              onChange={(e) => setName(e.target.value)} style={{ ...inputStyle, borderColor: name ? C.gold : C.border }} />
            <span style={{ fontSize: 12, color: C.textSec }}>ชื่อนี้จะถูกบันทึกในทุกแถวที่คุณนับ</span>
          </label>
          <label style={{ display: 'grid', gap: 6 }}>
            <span style={{ fontSize: 14, fontWeight: 800, color: C.text }}>หน่วยงาน / บริษัท <span style={{ color: C.textSec, fontWeight: 600 }}>(ไม่บังคับ)</span></span>
            <input type="text" maxLength={80} placeholder="เช่น ฝ่ายบัญชี TGM" value={team}
              onChange={(e) => setTeam(e.target.value)} style={{ ...inputStyle, fontSize: 16, fontWeight: 600, minHeight: 52 }} />
          </label>
          <div style={{ flex: 1 }} />
          <button type="submit" disabled={busy} data-testid="guest-count-join"
            style={{ minHeight: 60, borderRadius: 18, border: 'none', background: C.primary, color: C.gold, fontSize: 18, fontWeight: 900, cursor: 'pointer' }}>
            {busy ? 'กำลังเข้าร่วม...' : <IconLabel icon={ArrowRight} size={20} gap={8} style={{ flexDirection: 'row-reverse' }}>เริ่มนับ</IconLabel>}
          </button>
          <span style={{ fontSize: 12, color: C.textSec, textAlign: 'center' }}>
            {info.expires_at ? 'ลิงก์นี้ใช้ได้ถึง ' + new Date(info.expires_at).toLocaleString('th-TH') : 'ลิงก์นี้ใช้ได้จนกว่าจะปิดรอบนับ'} · เห็นเฉพาะหน้านับสต็อก
          </span>
        </form>
      </div>
    </div>
  );
}

function Row({ label, value, mono = false }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
      <span style={{ fontSize: 12, color: C.textSec, fontWeight: 700 }}>{label}</span>
      <span style={{ fontSize: 14, fontWeight: 800, color: C.text, fontFamily: mono ? 'var(--font-mono)' : undefined }}>{value}</span>
    </div>
  );
}

function Message({ title, body }) {
  return (
    <div style={{ minHeight: '100dvh', background: C.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, boxSizing: 'border-box' }}>
      <div data-testid="guest-count-message" style={{ maxWidth: 420, background: C.surface, borderRadius: 20, padding: 24, textAlign: 'center', boxShadow: C.shadow, display: 'grid', gap: 8 }}>
        <div style={{ fontSize: 18, fontWeight: 900, color: C.text }}>{title}</div>
        {body && <div style={{ fontSize: 14, color: C.textSec }}>{body}</div>}
      </div>
    </div>
  );
}

const REJOIN_REASON = 'กรุณาใส่ชื่อเพื่อเข้าร่วมใหม่';

export function GuestStockCountPage() {
  const { token = '' } = useParams();
  const [credentials, setCredentials] = useState(() => readGuestCredentials(token));
  const [info, setInfo] = useState(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    if (credentials) return;
    let alive = true;
    getGuestInviteInfo(token).then(({ data, error }) => {
      if (!alive) return;
      if (error) { setProblem(error.message ?? 'เปิดลิงก์ไม่สำเร็จ'); return; }
      if (!data?.valid) { setProblem(data?.reason ?? 'ลิงก์นี้ใช้ไม่ได้'); return; }
      setInfo(data);
    });
    return () => { alive = false; };
  }, [token, credentials]);

  const api = useMemo(() => (credentials ? buildGuestCountApi(token, credentials.guestKey, (reason) => {
    // The guest key is unknown (e.g. storage from another invite): ask for the name again.
    if (reason === REJOIN_REASON) {
      clearGuestCredentials(token);
      setCredentials(null);
    }
  }) : null), [token, credentials]);

  if (problem) return <Message title={problem} body="ติดต่อเจ้าหน้าที่คลังเพื่อขอลิงก์ใหม่" />;
  if (api) {
    return (
      <div className="handheld-root">
        <StockCountScreen api={api} onBack={null} />
      </div>
    );
  }
  if (!info) return <Message title="กำลังเปิดลิงก์..." />;
  return (
    <JoinScreen token={token} info={info} onJoined={(c) => { saveGuestCredentials(token, c); setCredentials(c); }} />
  );
}
