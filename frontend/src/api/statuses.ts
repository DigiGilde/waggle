/**
 * The Mattermost custom status: what each server shows now, and what is
 * planned. A dead Mattermost token answers 401 here too, which must not log
 * the user out of Waggle.
 */
import { type MaybeRefOrGetter, toValue } from 'vue';

import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';

import type {
  CurrentStatusList,
  PlannedStatusCreate,
  PlannedStatusFields,
  PlannedStatusList,
  PlannedStatusRead,
} from '../types/api';
import { api, ApiError } from './client';

const REFRESH_MS = 60_000;
const NO_REDIRECT = { skipAuthRedirect: true };

const statusKeys = {
  current: ['status', 'current'] as const,
  planned: ['status', 'planned'] as const,
};

export function useCurrentStatuses(enabled: MaybeRefOrGetter<boolean> = true, refreshMs = REFRESH_MS) {
  return useQuery({
    queryKey: statusKeys.current,
    queryFn: () => api.get<CurrentStatusList>('/api/custom-status'),
    enabled: () => toValue(enabled),
    staleTime: 15_000,
    refetchInterval: refreshMs,
  });
}

export function usePlannedStatuses(enabled: MaybeRefOrGetter<boolean> = true) {
  return useQuery({
    queryKey: statusKeys.planned,
    queryFn: () => api.get<PlannedStatusList>('/api/planned-statuses'),
    enabled: () => toValue(enabled),
    staleTime: 15_000,
    refetchInterval: REFRESH_MS,
  });
}

function isGone(e: unknown): boolean {
  return e instanceof ApiError && e.status === 404;
}

/**
 * Refetches after a refusal too: a 409 often means the page was out of date.
 * Waits for what is planned only: the live read can hang on one slow server.
 */
function useStatusMutation<TArgs, TResult>(mutationFn: (args: TArgs) => Promise<TResult>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn,
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: statusKeys.current });
      return qc.invalidateQueries({ queryKey: statusKeys.planned });
    },
  });
}

export function useCreateStatus() {
  return useStatusMutation((body: PlannedStatusCreate) =>
    api.post<PlannedStatusList>('/api/planned-statuses', body, NO_REDIRECT),
  );
}

export function useUpdateStatus() {
  return useStatusMutation(({ id, body }: { id: string; body: PlannedStatusFields }) =>
    api.put<PlannedStatusRead>(`/api/planned-statuses/${id}`, body, NO_REDIRECT).catch((e) => {
      throw isGone(e) ? new Error('Deze status bestaat niet meer. Stel een nieuwe in.') : e;
    }),
  );
}

export function useDeleteStatus() {
  return useStatusMutation((id: string) =>
    api.delete<void>(`/api/planned-statuses/${id}`, undefined, NO_REDIRECT).catch((e) => {
      if (!isGone(e)) throw e;
    }),
  );
}

export function useClearStatus() {
  const qc = useQueryClient();
  return useStatusMutation(async (accountId: string) => {
    await api.delete<void>(`/api/custom-status/${accountId}`, undefined, NO_REDIRECT);
    qc.setQueryData<CurrentStatusList>(statusKeys.current, (old) =>
      old && {
        items: old.items.map((i) =>
          i.account_id === accountId ? { ...i, status: null, planned_status_id: null } : i,
        ),
      },
    );
  });
}
