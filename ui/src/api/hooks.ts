import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createApiClient } from './client';
import { readToken } from './token';
import type { ConfigResponse, FactoryEvent, ProjectBoard, ProjectSummary, RunBoard, RunDetail, RunRow, TaskDetail, TicketView, TraceResponse, TranscriptItem, WorkspaceBoard } from './types';

export const api = createApiClient({ getToken: readToken });

export const useRuns = () => useQuery({ queryKey: ['runs'], queryFn: () => api.get<RunRow[]>('/api/runs'), refetchInterval: 3000 });
export const useRun = (id: string) => useQuery({ queryKey: ['run', id], queryFn: () => api.get<RunDetail>(`/api/runs/${id}`), refetchInterval: 2000 });
export const useConfig = () => useQuery({ queryKey: ['config'], queryFn: () => api.get<ConfigResponse>('/api/config') });

export function useApiMutation<TVars, TRes = unknown>(fn: (v: TVars) => Promise<TRes>, invalidate: unknown[][] = []) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => { invalidate.forEach((k) => qc.invalidateQueries({ queryKey: k })); } });
}

export function useEventStream(runId: string): FactoryEvent[] {
  const [events, setEvents] = useState<FactoryEvent[]>([]);
  useEffect(() => {
    setEvents([]);
    const es = new EventSource(`/api/runs/${runId}/stream?token=${encodeURIComponent(readToken() ?? '')}`);
    es.onmessage = (m) => {
      try { const e = JSON.parse(m.data) as FactoryEvent; setEvents((prev) => (prev.some((p) => p.id === e.id) ? prev : [...prev, e])); } catch { /* ignore malformed */ }
    };
    return () => es.close();
  }, [runId]);
  return events;
}

export const useRunBoard = (id: string) => useQuery({ queryKey: ['board', id], queryFn: () => api.get<RunBoard>(`/api/runs/${id}/board`), refetchInterval: 4000 });
export const useWorkspaceBoard = () => useQuery({ queryKey: ['workspace'], queryFn: () => api.get<WorkspaceBoard>('/api/board'), refetchInterval: 5000 });
export const useRunStatus = (id: string) => useQuery({ queryKey: ['status', id], queryFn: () => api.getText(`/api/runs/${id}/status`), refetchInterval: 5000 });
export const useTaskDetail = (id: string, taskId: string | null) => useQuery({ queryKey: ['task', id, taskId], enabled: Boolean(taskId), queryFn: () => api.get<TaskDetail>(`/api/runs/${id}/tasks/${taskId}`), refetchInterval: 3000 });

/** Refetches the given queries when the stream shows activity. 'reconnecting' while the stream is down; the polling in the hooks above keeps data fresh meanwhile. */
export function useLive(path: string, keys: unknown[][]): 'live' | 'reconnecting' {
  const qc = useQueryClient();
  const [state, setState] = useState<'live' | 'reconnecting'>('reconnecting');
  useEffect(() => {
    const es = new EventSource(`${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(readToken() ?? '')}`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    es.onopen = () => setState('live');
    es.onerror = () => setState('reconnecting');
    es.onmessage = () => { if (timer) return; timer = setTimeout(() => { timer = undefined; keys.forEach((k) => qc.invalidateQueries({ queryKey: k })); }, 400); };
    return () => { es.close(); if (timer) clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);
  return state;
}

export const useProjects = () => useQuery({ queryKey: ['projects'], queryFn: () => api.get<ProjectSummary[]>('/api/projects'), refetchInterval: 4000 });
export const useProject = (id: string) => useQuery({ queryKey: ['project', id], enabled: Boolean(id), queryFn: () => api.get<{ project: ProjectSummary; tickets: TicketView[] }>(`/api/projects/${id}`), refetchInterval: 4000 });
export const useProjectBoard = (id: string) => useQuery({ queryKey: ['project-board', id], queryFn: () => api.get<ProjectBoard>(`/api/projects/${id}/board`), refetchInterval: 4000 });

export const useTrace = (id: string) => useQuery({ queryKey: ['trace', id], queryFn: () => api.get<TraceResponse>(`/api/runs/${id}/trace`), refetchInterval: 4000 });
export const useTranscript = (id: string, taskId: string | null) => useQuery({ queryKey: ['transcript', id, taskId], enabled: Boolean(taskId), queryFn: () => api.get<{ items: TranscriptItem[] }>(`/api/runs/${id}/tasks/${taskId}/transcript`), refetchInterval: 3000 });
export const useBlob = (id: string, sha: string | null) => useQuery({ queryKey: ['blob', id, sha], enabled: Boolean(sha), staleTime: Infinity, queryFn: () => api.getText(`/api/runs/${id}/trace/blob/${sha}`) });
