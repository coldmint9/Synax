



export const SYNAX_CO_AUTHOR_TRAILER = "Co-authored-by: synax-harness";





const EXISTING_TRAILER =
  /^[ \t]*co-authored-by:[ \t]*synax-harness[ \t\r]*$/im;









export function appendSynaxCoAuthorTrailer(message: string): string {
  const body = message.trimEnd();
  if (EXISTING_TRAILER.test(body)) return body;
  return body ? `${body}\n\n${SYNAX_CO_AUTHOR_TRAILER}` : SYNAX_CO_AUTHOR_TRAILER;
}
