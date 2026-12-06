import {
  MonacoTextEditor,
  type MonacoTextEditorProps,
} from "./MonacoTextEditor";


export function TextFileContent(
  props: MonacoTextEditorProps & { html?: string },
) {
  return <MonacoTextEditor {...props} />;
}
