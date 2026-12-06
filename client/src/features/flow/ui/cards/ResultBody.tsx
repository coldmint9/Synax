import { FlowMarkdown } from "../flow-markdown";









export function ResultBody({ body, summary }: { body?: string; summary?: string }) {
  
  const text = (body ?? "").trim() || (summary ?? "").trim();

  if (!text) return null;
  return (
    <div className="bd flow-md">
      <FlowMarkdown content={text} />
    </div>
  );
}
