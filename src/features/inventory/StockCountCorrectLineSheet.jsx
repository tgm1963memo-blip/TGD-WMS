import { useEffect, useState } from 'react';
import { Modal } from '../../components/ui/Modal.jsx';
import { correctLocationCountLine, suggestLocationCountTracking } from '../../services/locationCountService.js';

// Admin correction of one counted pallet the system did not expect on the
// row: fix a mistyped tracking code (pick from lots one typo away), the
// boxes, kg or note. The server re-matches the lot and logs before/after.

const n = (v) => Number(v ?? 0).toLocaleString();

// Lots matching (or one typo away from) the code being typed.
export function useTrackingSuggestions(code, onError) {
  const [suggest, setSuggest] = useState({ code: null, list: [], loading: false });
  useEffect(() => {
    const q = code.trim();
    if (q.length < 4) { setSuggest({ code: q, list: [], loading: false }); return undefined; }
    let alive = true;
    setSuggest((prev) => ({ ...prev, loading: true }));
    const timer = setTimeout(async () => {
      const { data, error: e } = await suggestLocationCountTracking(q);
      if (!alive) return;
      setSuggest({ code: q, list: data ?? [], loading: false });
      if (e) onError?.(e.message ?? 'ค้นหารหัสไม่สำเร็จ');
    }, 300);
    return () => { alive = false; clearTimeout(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);
  const ready = suggest.code === code.trim() && !suggest.loading;
  return {
    loading: suggest.loading,
    ready,
    exact: ready ? suggest.list.find((s) => s.exact) ?? null : null,
    near: ready ? suggest.list.filter((s) => !s.exact) : [],
  };
}

// Match / no match banner plus the near codes to pick from.
export function TrackingSuggestions({ code, s, onPick }) {
  return (
    <div aria-live="polite" style={{ display: 'grid', gap: 8 }}>
      {s.loading && <div style={{ fontSize: 13, color: 'var(--tgd-muted-text)' }}>กำลังค้นหา...</div>}
      {s.exact && (
        <div className="banner banner-success" style={{ margin: 0 }} data-testid="correct-line-match">
          ตรงกับ lot ในระบบ: <strong>{s.exact.product_name}</strong> · LOT {s.exact.lot_no ?? '-'} · {s.exact.customer_name ?? '-'}
        </div>
      )}
      {s.ready && !s.exact && code.trim().length >= 4 && (
        <div className="banner banner-warning" style={{ margin: 0 }} data-testid="correct-line-no-match">
          ไม่พบรหัสนี้ในระบบ{s.near.length ? ' — รหัสที่ใกล้เคียง (พิมพ์ผิดไป 1 ตัว) มีด้านล่าง กดเพื่อใช้' : ''}
        </div>
      )}
      {s.near.length > 0 && (
        <div style={{ display: 'grid', gap: 6, maxHeight: 260, overflowY: 'auto' }} data-testid="correct-line-suggestions">
          {s.near.map((x) => <SuggestionRow key={x.deposit_line_id} s={x} selected={false} onPick={onPick} />)}
        </div>
      )}
    </div>
  );
}

function SuggestionRow({ s, selected, onPick }) {
  return (
    <button type="button" onClick={() => onPick(s.tracking_code)} aria-pressed={selected}
      className="stock-count-suggestion" data-testid={`correct-suggestion-${s.tracking_code}`}>
      <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>{s.tracking_code}</span>
      <span style={{ fontWeight: 600 }}>{s.product_name ?? '-'}</span>
      <span style={{ fontSize: 12, color: 'var(--tgd-muted-text)' }}>
        LOT {s.lot_no ?? '-'} · {s.customer_name ?? '-'} · รับเข้า {n(s.received_boxes)} กล่อง · อยู่บนพาเลท {n(s.located_boxes)} กล่อง
      </span>
    </button>
  );
}

export function StockCountCorrectLineSheet({ line, onClose, onSaved }) {
  const [code, setCode] = useState(line.tracking_code ?? '');
  const [boxes, setBoxes] = useState(String(line.counted_boxes ?? ''));
  const [weight, setWeight] = useState(line.weight_estimated || !Number(line.counted_weight) ? '' : String(line.counted_weight));
  const [note, setNote] = useState(line.note ?? '');
  const [reason, setReason] = useState('');
  const [product, setProduct] = useState({ name: line.deposit_line_id ? '' : (line.product_name ?? ''), code: line.deposit_line_id ? '' : (line.customer_product_code ?? ''), lot: line.deposit_line_id ? '' : (line.lot_no ?? '') });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const suggestions = useTrackingSuggestions(code, setError);
  const { ready, exact } = suggestions;
  const canSave = !busy && Number(boxes) > 0 && reason.trim() && (code.trim().length === 0 || ready);

  async function save() {
    setBusy(true); setError('');
    const { data, error: e } = await correctLocationCountLine(line.id, {
      trackingCode: code.trim(), boxes, weight, note, reason: reason.trim(),
      productName: exact ? null : product.name, customerProductCode: exact ? null : product.code, lotNo: exact ? null : product.lot,
    });
    setBusy(false);
    if (e) { setError(e.message ?? 'บันทึกไม่สำเร็จ'); return; }
    onSaved(data);
  }

  return (
    <Modal isOpen onClose={() => !busy && onClose()} title={`แก้ไขรายการนับ · ${line.location_code ?? ''}`} closeOnBackdrop={false}
      footer={(
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, width: '100%' }}>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>ยกเลิก</button>
          <button type="button" className="btn btn-primary" disabled={!canSave} onClick={save} data-testid="correct-line-save">
            {busy ? 'กำลังบันทึก...' : 'บันทึกการแก้ไข'}
          </button>
        </div>
      )}>
      <div style={{ display: 'grid', gap: 14 }} data-testid="correct-line-sheet">
        <p style={{ margin: 0, fontSize: 13, color: 'var(--tgd-muted-text)' }}>
          ที่คนนับกรอกไว้: <span style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--tgd-text, inherit)' }}>{line.tracking_code || '(ไม่มีรหัส)'}</span>
          {' · '}{n(line.counted_boxes)} กล่อง{line.note ? ` · หมายเหตุ "${line.note}"` : ''}
          {' · '}{line.counted_by_name ?? line.counted_by_email ?? ''}
        </p>

        <label className="form-field" style={{ margin: 0 }}>
          <span>รหัสติดตาม</span>
          <input className="form-control" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())}
            style={{ fontFamily: 'monospace' }} data-testid="correct-line-code" autoComplete="off" />
        </label>

        <TrackingSuggestions code={code} s={suggestions} onPick={setCode} />

        {ready && !exact && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10 }}>
            <label className="form-field" style={{ margin: 0 }}><span>ชื่อสินค้า (ถ้ารู้)</span>
              <input className="form-control" value={product.name} onChange={(e) => setProduct({ ...product, name: e.target.value })} /></label>
            <label className="form-field" style={{ margin: 0 }}><span>รหัสสินค้า</span>
              <input className="form-control" value={product.code} onChange={(e) => setProduct({ ...product, code: e.target.value })} /></label>
            <label className="form-field" style={{ margin: 0 }}><span>LOT</span>
              <input className="form-control" value={product.lot} onChange={(e) => setProduct({ ...product, lot: e.target.value })} /></label>
          </div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
          <label className="form-field" style={{ margin: 0 }}><span>กล่องที่นับได้ *</span>
            <input className="form-control" type="number" min="1" inputMode="numeric" value={boxes} onChange={(e) => setBoxes(e.target.value)} data-testid="correct-line-boxes" /></label>
          <label className="form-field" style={{ margin: 0 }}><span>กก. ที่นับได้</span>
            <input className="form-control" type="number" min="0" step="0.01" inputMode="decimal" value={weight} onChange={(e) => setWeight(e.target.value)}
              placeholder={exact?.weight_per_box && Number(boxes) > 0 ? `ว่าง = ประมาณ ${(Number(boxes) * Number(exact.weight_per_box)).toFixed(2)}` : ''} /></label>
          <label className="form-field" style={{ margin: 0 }}><span>หมายเหตุ</span>
            <input className="form-control" value={note} onChange={(e) => setNote(e.target.value)} /></label>
        </div>

        <label className="form-field" style={{ margin: 0 }}>
          <span>เหตุผลการแก้ไข *</span>
          <input className="form-control" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="correct-line-reason"
            placeholder="เช่น พิมพ์รหัสติดตามตกไป 1 ตัว ตรวจกับป้ายพาเลทแล้ว" />
        </label>

        {error && <div className="banner banner-danger" role="alert" style={{ margin: 0 }}>{error}</div>}
      </div>
    </Modal>
  );
}

// Same correction for several lines at once (e.g. 18 pallets typed
// FR26117001): one tracking code and reason; each line keeps its own
// boxes, kg and note. Only a code that matches a lot can be applied in
// bulk. Lines are saved one by one (each validated and logged by the
// server); failures are listed and the rest still go through.
export function StockCountBulkCorrectSheet({ lines, onClose, onDone }) {
  const typed = [...new Set(lines.map((l) => l.tracking_code ?? ''))];
  const [code, setCode] = useState(typed.length === 1 ? typed[0] : '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(null);
  const [failed, setFailed] = useState([]);
  const suggestions = useTrackingSuggestions(code, setError);
  const busy = progress !== null && progress.done < lines.length;
  const totalBoxes = lines.reduce((s, l) => s + Number(l.counted_boxes ?? 0), 0);
  const canSave = !busy && Boolean(suggestions.exact) && reason.trim().length > 0;

  async function save() {
    setError(''); setFailed([]);
    const fails = [];
    let saved = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const l = lines[i];
      setProgress({ done: i, total: lines.length });
      // eslint-disable-next-line no-await-in-loop
      const { error: e } = await correctLocationCountLine(l.id, {
        trackingCode: suggestions.exact.tracking_code,
        boxes: l.counted_boxes,
        weight: l.weight_estimated ? 0 : l.counted_weight,
        note: l.note ?? '',
        reason: reason.trim(),
      });
      if (e) fails.push({ line: l, message: e.message ?? 'บันทึกไม่สำเร็จ' });
      else saved += 1;
    }
    setProgress({ done: lines.length, total: lines.length });
    setFailed(fails);
    onDone({ saved, failed: fails, code: suggestions.exact.tracking_code }, fails.length === 0);
  }

  return (
    <Modal isOpen onClose={() => !busy && onClose()} title={`แก้รหัสติดตาม ${lines.length} แถว`} closeOnBackdrop={false}
      footer={(
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, width: '100%' }}>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>{failed.length ? 'ปิด' : 'ยกเลิก'}</button>
          <button type="button" className="btn btn-primary" disabled={!canSave} onClick={save} data-testid="bulk-correct-save">
            {busy ? `กำลังบันทึก ${progress.done + 1}/${progress.total}...` : `แก้ทั้ง ${lines.length} แถว`}
          </button>
        </div>
      )}>
      <div style={{ display: 'grid', gap: 14 }} data-testid="bulk-correct-sheet">
        <p style={{ margin: 0, fontSize: 13, color: 'var(--tgd-muted-text)' }}>
          {lines.length} แถว · รวม {n(totalBoxes)} กล่อง · ที่คนนับกรอกไว้:{' '}
          <span style={{ fontFamily: 'monospace', fontWeight: 700 }}>{typed.map((t) => t || '(ไม่มีรหัส)').join(', ')}</span>
          <br />แต่ละแถวใช้จำนวนกล่อง กก. และหมายเหตุเดิมของแถวนั้น เปลี่ยนเฉพาะรหัสติดตาม
        </p>

        <label className="form-field" style={{ margin: 0 }}>
          <span>รหัสติดตามที่ถูกต้อง</span>
          <input className="form-control" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())}
            style={{ fontFamily: 'monospace' }} data-testid="correct-line-code" autoComplete="off" disabled={busy} />
        </label>
        <TrackingSuggestions code={code} s={suggestions} onPick={setCode} />
        {suggestions.exact && Number(suggestions.exact.received_boxes) < totalBoxes && (
          <div className="banner banner-warning" style={{ margin: 0 }} data-testid="bulk-correct-more-than-lot">
            นับได้รวม {n(totalBoxes)} กล่อง มากกว่าที่ lot นี้รับเข้า ({n(suggestions.exact.received_boxes)} กล่อง) ตรวจให้แน่ใจว่าเลือกรหัสถูก
          </div>
        )}

        <label className="form-field" style={{ margin: 0 }}>
          <span>เหตุผลการแก้ไข *</span>
          <input className="form-control" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="correct-line-reason" disabled={busy}
            placeholder="เช่น พิมพ์รหัสติดตามตกไป 1 ตัว ตรวจกับป้ายพาเลทแล้ว" />
        </label>

        {failed.length > 0 && (
          <div className="banner banner-danger" role="alert" style={{ margin: 0 }} data-testid="bulk-correct-failed">
            แก้ไม่สำเร็จ {failed.length} แถว:
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {failed.map(({ line: l, message }) => <li key={l.id}>{l.location_code} · {l.tracking_code ?? '-'} · {n(l.counted_boxes)} กล่อง — {message}</li>)}
            </ul>
          </div>
        )}
        {error && <div className="banner banner-danger" role="alert" style={{ margin: 0 }}>{error}</div>}
      </div>
    </Modal>
  );
}
