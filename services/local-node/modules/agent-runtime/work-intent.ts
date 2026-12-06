
export function isWorkContinuation(text: string): boolean {
  return /^(?:继续(?:执行|吧)?|接着|resume|continue)[。.!！\s]*$/i.test(text.trim());
}
