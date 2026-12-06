import { create } from "zustand";


export interface ImagePreviewRequest {
  src: string;
  alt?: string;
  title?: string;
  
  downloadName?: string;
}

interface ImagePreviewState {
  preview: ImagePreviewRequest | null;
  open: (request: ImagePreviewRequest) => void;
  close: () => void;
}

function sameRequest(
  a: ImagePreviewRequest | null,
  b: ImagePreviewRequest,
): boolean {
  return (
    a !== null &&
    a.src === b.src &&
    a.alt === b.alt &&
    a.title === b.title &&
    a.downloadName === b.downloadName
  );
}









export const useImagePreviewStore = create<ImagePreviewState>((set) => ({
  preview: null,
  open: (request) =>
    set((state) => (sameRequest(state.preview, request) ? state : { preview: request })),
  close: () => set((state) => (state.preview ? { preview: null } : state)),
}));


export function openImagePreview(request: ImagePreviewRequest): void {
  useImagePreviewStore.getState().open(request);
}

export function closeImagePreview(): void {
  useImagePreviewStore.getState().close();
}
