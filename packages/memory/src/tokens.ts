










const CJK_CHAR =
  /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/;
const ASCII_CHAR = /[a-z0-9_]/;

function pushCjk(run: string, out: string[]): void {
  const chars = [...run];
  if (chars.length === 1) {
    out.push(chars[0]);
    return;
  }
  for (let index = 0; index + 1 < chars.length; index += 1) {
    out.push(chars[index] + chars[index + 1]);
  }
}

function pushAscii(run: string, out: string[]): void {
  if (run.length < 3) {
    out.push(run);
    return;
  }
  for (let index = 0; index + 2 < run.length; index += 1) {
    out.push(run.slice(index, index + 3));
  }
}


export function tokenizeForIndex(text: string): string[] {
  const normalized = text.normalize('NFKC').toLocaleLowerCase();
  const out: string[] = [];
  let cjk = '';
  let ascii = '';

  const flushCjk = () => {
    if (cjk) {
      pushCjk(cjk, out);
      cjk = '';
    }
  };
  const flushAscii = () => {
    if (ascii) {
      pushAscii(ascii, out);
      ascii = '';
    }
  };

  for (const char of normalized) {
    if (CJK_CHAR.test(char)) {
      flushAscii();
      cjk += char;
    } else if (ASCII_CHAR.test(char)) {
      flushCjk();
      ascii += char;
    } else {
      flushCjk();
      flushAscii();
    }
  }
  flushCjk();
  flushAscii();
  return out;
}
