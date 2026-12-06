import { FileViewer } from "./FileViewer";
import type { MergeFileViewerProps } from "./MergeFileViewer";

export type FileViewerDialogProps = MergeFileViewerProps;

export function FileViewerDialog(props: FileViewerDialogProps) {
  return <FileViewer key={props.file.id} mode="merge" {...props} />;
}
