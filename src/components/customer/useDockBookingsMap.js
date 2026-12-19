import { useEffect, useState } from 'react';
import { getActiveDockBookingsForRequests } from '../../services/dockScheduleService.js';

/**
 * Active dock bookings for a list of requests, keyed by request id.
 * type: 'DEPOSIT' | 'WITHDRAWAL'. Empty map while loading or when the dock
 * tables are not available.
 */
export function useDockBookingsMap(type, requestIds, refreshKey = 0) {
  const [map, setMap] = useState({});
  const idsKey = [...new Set((requestIds ?? []).filter(Boolean))].sort().join(',');

  useEffect(() => {
    let active = true;
    if (!idsKey) {
      setMap({});
      return undefined;
    }
    getActiveDockBookingsForRequests(type, idsKey.split(',')).then(({ data }) => {
      if (active) setMap(data ?? {});
    });
    return () => { active = false; };
  }, [type, idsKey, refreshKey]);

  return map;
}
