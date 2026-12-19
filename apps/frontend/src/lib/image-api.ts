import type {
  CreateImageTaskDto,
  ImageHistoryResponse,
  ImageProjectArtworksDto,
  ImageProjectDto,
  ImageProjectLayoutDto,
  ImageTaskDto,
  OptimizePromptResponse,
  PlatformModelDto,
} from '@lumina/shared';
import { apiClient } from './api-client';

export type ImageTaskResponse = ImageTaskDto & {
  cost: number | string | null;
};

export const imageApi = {
  getModels(): Promise<PlatformModelDto[]> {
    return apiClient.get('/providers/models?type=IMAGE');
  },

  optimizePrompt(prompt: string): Promise<OptimizePromptResponse> {
    return apiClient.post('/image/optimize-prompt', { prompt });
  },

  generate(data: CreateImageTaskDto, referenceImage?: File, requestKey?: string): Promise<ImageTaskResponse> {
    const headers = requestKey ? { 'Idempotency-Key': requestKey } : undefined;
    if (!referenceImage) return apiClient.post('/image/generate', data, headers);

    const form = new FormData();
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) form.append(key, String(value));
    }
    form.append('referenceImage', referenceImage);
    return apiClient.post('/image/generate', form, headers);
  },

  getRequest(requestKey: string): Promise<ImageTaskResponse> {
    return apiClient.get(`/image/requests/${encodeURIComponent(requestKey)}`);
  },

  getTask(taskId: string): Promise<ImageTaskResponse> {
    return apiClient.get(`/image/tasks/${encodeURIComponent(taskId)}`);
  },

  async getResultReference(taskId: string, sequence: number): Promise<File> {
    const blob = await apiClient.getBlob(`/image/tasks/${encodeURIComponent(taskId)}/images/${sequence}/reference`);
    return new File([blob], `lumina-${taskId}-${sequence + 1}.${blob.type.split('/')[1]}`, { type: blob.type });
  },

  getHistory(page = 1, limit = 12, projectId?: string): Promise<ImageHistoryResponse> {
    const scope = projectId ? `&projectId=${encodeURIComponent(projectId)}` : '';
    return apiClient.get(`/image/history?page=${page}&limit=${limit}${scope}`);
  },

  projects(): Promise<ImageProjectDto[]> {
    return apiClient.get('/image/projects');
  },

  createProject(name: string): Promise<ImageProjectDto> {
    return apiClient.post('/image/projects', { name });
  },

  renameProject(id: string, name: string): Promise<ImageProjectDto> {
    return apiClient.patch(`/image/projects/${encodeURIComponent(id)}`, { name });
  },

  deleteProject(id: string): Promise<{ ok: true }> {
    return apiClient.delete(`/image/projects/${encodeURIComponent(id)}`);
  },

  fileTask(taskId: string, projectId: string): Promise<{ ok: true }> {
    return apiClient.patch(`/image/tasks/${encodeURIComponent(taskId)}/project`, { projectId });
  },

  artworks(id: string): Promise<ImageProjectArtworksDto> {
    return apiClient.get(`/image/projects/${encodeURIComponent(id)}/artworks`);
  },

  layout(id: string): Promise<ImageProjectLayoutDto> {
    return apiClient.get(`/image/projects/${encodeURIComponent(id)}/layout`);
  },

  saveLayout(id: string, data: ImageProjectLayoutDto): Promise<{ revision: number }> {
    return apiClient.put(`/image/projects/${encodeURIComponent(id)}/layout`, data);
  },
};
