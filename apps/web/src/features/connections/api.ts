import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../api/client.ts';
import { useMe } from '../../api/hooks.ts';
import { keys } from '../../api/keys.ts';
import type { ConnectionsResponse, ConnectionView, ServiceId } from '../settings/connections-types.ts';

/** How long one answer is reused before the status is asked again. */
const FRESH_MS = 60_000;

/**
 * What is connected, asked of the server for the owner only. Everyone else gets no request and no data, and a refusal
 * (403) is a quiet "nothing to show" rather than an error, so a screen can ask without caring who is looking.
 */
export function useConnections() {
  const owner = useMe().data?.role === 'owner';
  return useQuery({
    queryKey: keys.connections,
    queryFn: ({ signal }) => apiFetch<ConnectionsResponse>('/api/connections', { signal }),
    enabled: owner,
    staleTime: FRESH_MS,
    retry: false,
  });
}

/** One service's row, or undefined while it is unknown (loading, not the owner, or the answer was refused). */
export function useConnection(id: ServiceId): ConnectionView | undefined {
  return useConnections().data?.services.find((service) => service.id === id);
}

/** A service the app cannot use right now: nothing runs for it at all (off), or its key was refused. A demo stand-in works. */
export function isUnusable(view: ConnectionView | undefined): boolean {
  return view !== undefined && (view.mode === 'off' || view.state === 'refused');
}

/** Runs the live test of one service; the answer is its updated row, which replaces the old one on the screen. */
export function useTestConnection() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: ServiceId) => apiFetch<ConnectionView>(`/api/connections/${encodeURIComponent(id)}/test`, { method: 'POST' }),
    onSuccess: (view) =>
      client.setQueryData<ConnectionsResponse>(keys.connections, (old) =>
        old === undefined ? old : { ...old, services: old.services.map((row) => (row.id === view.id ? view : row)) },
      ),
  });
}
