import { useCallback, useRef } from "react";
import { highlightCode } from "../../lib/shiki-highlighter";

interface Attachment {
  
  key: string | null;
  
  node: HTMLDivElement | null;
  
  highlighted: boolean;
}

function tagKey(code: string, language: string): string {
  return `${language}\u0000${code}`;
}

function plainBlock(code: string): HTMLPreElement {
  const pre = document.createElement("pre");
  const element = document.createElement("code");
  element.textContent = code;
  pre.append(element);
  return pre;
}







export function ShikiCodeBlock({
  code,
  language,
}: {
  code: string;
  language: string;
}) {
  const attachment = useRef<Attachment>({
    key: null,
    node: null,
    highlighted: false,
  });

  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      const state = attachment.current;
      if (!node) {
        state.node = null;
        return;
      }
      state.node = node;
      const key = tagKey(code, language);
      const changed = state.key !== key;
      
      
      if (!changed && node.hasChildNodes()) return;
      state.key = key;

      
      
      
      
      if (changed || !state.highlighted || !node.hasChildNodes()) {
        node.replaceChildren(plainBlock(code));
      }
      void highlightCode(code, language).then((html) => {
        if (state.key !== key || state.node !== node) return;
        if (!html) {
          state.highlighted = false;
          node.replaceChildren(plainBlock(code));
          return;
        }
        state.highlighted = true;
        node.innerHTML = html;
      });
    },
    [code, language],
  );

  return <div className="md-shiki-block" ref={attach} />;
}
