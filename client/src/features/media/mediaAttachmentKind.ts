
export type MediaAttachmentKind = "image" | "video" | "audio" | "file";

const IMAGE_EXTENSIONS = [
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "bmp",
  "heic",
  "heif",
];
const VIDEO_EXTENSIONS = ["mp4", "mov", "webm", "m4v", "avi"];
const AUDIO_EXTENSIONS = ["mp3", "wav", "m4a", "ogg", "flac", "aac"];







export function getMediaAttachmentKind(
  mediaType?: string,
  filename?: string,
): MediaAttachmentKind {
  const type = mediaType?.toLowerCase() ?? "";
  if (type.startsWith("image/") && type !== "image/svg+xml") return "image";
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("audio/")) return "audio";

  const extension = filename?.split(".").pop()?.toLowerCase();
  if (extension && IMAGE_EXTENSIONS.includes(extension)) return "image";
  if (extension && VIDEO_EXTENSIONS.includes(extension)) return "video";
  if (extension && AUDIO_EXTENSIONS.includes(extension)) return "audio";
  return "file";
}
