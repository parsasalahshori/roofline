import { useMutation, useQuery, useQueryClient, type UseMutationResult, type UseQueryResult } from '@tanstack/react-query';
import { apiFetch } from '../../api/client.ts';
import { keys } from '../../api/keys.ts';
import type { RoofLineKind } from '@roofline/shared';
import type { MeasurementPatch, MeasurementPreview, MeasurementView } from './types.ts';

// The key stays local to this file: nothing else reads or writes a measurement's cache entry.
const measurementKey = (id: string) => ['measurement', id] as const;

export function useMeasurement(id: string): UseQueryResult<MeasurementView> {
  return useQuery({
    queryKey: measurementKey(id),
    queryFn: ({ signal }) => apiFetch<MeasurementView>(`/api/measurements/${id}`, { signal }),
    enabled: id !== '',
  });
}

/** PATCH /api/measurements/:id. Debounce is NOT here (the window debounces 500 ms). */
export function usePatchMeasurement(id: string): UseMutationResult<MeasurementView, Error, MeasurementPatch> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: MeasurementPatch) =>
      apiFetch<MeasurementView>(`/api/measurements/${id}`, { method: 'PATCH', body }),
    onSuccess: (result) => {
      queryClient.setQueryData(measurementKey(id), result);
    },
  });
}

/**
 * GET /api/measurements/:id/preview: the home and the three options as Make proposal would price them now.
 * `version` follows the saved numbers (pitch, outline), so a saved edit asks for the prices again.
 */
export function useMeasurementPreview(id: string, version: string): UseQueryResult<MeasurementPreview> {
  return useQuery({
    queryKey: [...measurementKey(id), 'preview', version] as const,
    queryFn: ({ signal }) => apiFetch<MeasurementPreview>(`/api/measurements/${id}/preview`, { signal }),
    enabled: id !== '',
    placeholderData: (previous) => previous,
  });
}

/** POST /api/measurements/:id/exact-report -> 201 { taskId }. */
export function useExactReport(id: string): UseMutationResult<{ taskId: string }, Error, void> {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<{ taskId: string }>(`/api/measurements/${id}/exact-report`, { method: 'POST' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.approvals }),
  });
}

/** A correction to the 3D roof as the roof view sends it (line and face numbers of the roof it shows). */
export type RoofCorrectionBody =
  | { kind: 'line-kind'; line: number; to: RoofLineKind | 'none' }
  | { kind: 'pitch'; face?: number; pitchX12: number; spread?: number }
  | { kind: 'not-roof'; face: number };

/**
 * Review and correct: POST /api/measurements/:id/corrections (add one), DELETE .../corrections/last (undo),
 * DELETE .../corrections (reset to measured). Each answers the measurement as corrected, written into its cache.
 */
export function useRoofCorrections(id: string) {
  const queryClient = useQueryClient();
  const onSuccess = (result: MeasurementView) => {
    queryClient.setQueryData(measurementKey(id), result);
  };
  return {
    add: useMutation({
      mutationFn: (body: RoofCorrectionBody) => apiFetch<MeasurementView>(`/api/measurements/${id}/corrections`, { method: 'POST', body }),
      onSuccess,
    }),
    undo: useMutation({
      mutationFn: () => apiFetch<MeasurementView>(`/api/measurements/${id}/corrections/last`, { method: 'DELETE' }),
      onSuccess,
    }),
    reset: useMutation({
      mutationFn: () => apiFetch<MeasurementView>(`/api/measurements/${id}/corrections`, { method: 'DELETE' }),
      onSuccess,
    }),
  };
}
