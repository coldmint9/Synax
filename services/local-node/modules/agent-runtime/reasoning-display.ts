





export function hasDisplayableReasoning(content: string): boolean {
  return /[^\s.…]/u.test(content);
}
