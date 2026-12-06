import { apiRequest } from "./origin";


export interface WorkspaceFileMatch {
  
  path: string;
  
  absolutePath: string;
  line: number;
  preview: string;
}

export interface WorkspaceFileSearchResponse {
  query: string;
  items: WorkspaceFileMatch[];
  
  truncated: boolean;
}


export interface WorkspaceNameMatch {
  
  path: string;
  
  absolutePath: string;
  
  score: number;
}

export interface WorkspaceNameSearchResponse {
  query: string;
  items: WorkspaceNameMatch[];
  
  truncated: boolean;
}


const FILE_SEARCH_LIMIT = 12;

const search = <T>(
  projectId: string,
  params: Record<string, string>,
  signal?: AbortSignal,
) =>
  apiRequest<T>(
    `/api/projects/${encodeURIComponent(projectId)}/search/files?${new URLSearchParams(
      { limit: String(FILE_SEARCH_LIMIT), ...params },
    )}`,
    
    { signal, silent: true },
  );

export const workspaceSearchApi = {
  
  searchFiles: (projectId: string, q: string, signal?: AbortSignal) =>
    search<WorkspaceFileSearchResponse>(projectId, { q }, signal),
  
  searchFileNames: (projectId: string, q: string, signal?: AbortSignal) =>
    search<WorkspaceNameSearchResponse>(projectId, { q, mode: "name" }, signal),
};
