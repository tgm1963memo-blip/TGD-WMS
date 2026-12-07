import { useEffect, useState } from 'react';
import { suggestLocationCountTracking } from '../services/locationCountService.js';

// Lots whose tracking code equals the code being typed, or is one typo away.
// `fetcher(code)` -> { data, error }: the admin sheets use the staff lookup,
// the handheld passes its staff or guest one. `enabled: false` (or no
// fetcher) skips the lookup.
export function useTrackingSuggestions(code, onError, { fetcher = suggestLocationCountTracking, enabled = true } = {}) {
  const [suggest, setSuggest] = useState({ code: null, list: [], loading: false, failed: false });
  const q = String(code ?? '').trim();
  const active = enabled && Boolean(fetcher) && q.length >= 4;
  useEffect(() => {
    if (!active) { setSuggest({ code: q, list: [], loading: false, failed: false }); return undefined; }
    let alive = true;
    setSuggest((prev) => ({ ...prev, loading: true }));
    const timer = setTimeout(async () => {
      const { data, error: e } = await fetcher(q);
      if (!alive) return;
      setSuggest({ code: q, list: data ?? [], loading: false, failed: Boolean(e) });
      if (e) onError?.(e.message ?? 'ค้นหารหัสไม่สำเร็จ');
    }, 300);
    return () => { alive = false; clearTimeout(timer); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, active]);
  const ready = active && suggest.code === q && !suggest.loading;
  return {
    loading: active && suggest.loading,
    ready,
    failed: ready && suggest.failed,
    exact: ready ? suggest.list.find((s) => s.exact) ?? null : null,
    near: ready ? suggest.list.filter((s) => !s.exact) : [],
  };
}
