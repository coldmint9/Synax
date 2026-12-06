






export const PARSED_TEXT_RESUME_HINT =
  "使用 media.read 传入该文件 assetId 与 offset/limit 继续读取（offset 从 0 开始按字符计）。";

export interface ParsedTextPreview {
  text: string;
  totalCharacters: number;
  truncated: boolean;
}






export function parsedTextPreview(
  text: string,
  budget: number,
  resume = PARSED_TEXT_RESUME_HINT,
): ParsedTextPreview {
  const totalCharacters = text.length;
  const max = Number.isFinite(budget)
    ? Math.max(0, Math.floor(budget))
    : totalCharacters;
  if (totalCharacters <= max)
    return { text, totalCharacters, truncated: false };
  const notice = (head: number) =>
    `\n\n…已截断：全文 ${totalCharacters} 字符，此处显示前 ${head} 字符。${resume}`;
  
  let head = Math.max(0, Math.min(totalCharacters, max - notice(0).length));
  head = Math.max(0, Math.min(totalCharacters, max - notice(head).length));
  return {
    text: (text.slice(0, head) + notice(head)).slice(0, max),
    totalCharacters,
    truncated: true,
  };
}
