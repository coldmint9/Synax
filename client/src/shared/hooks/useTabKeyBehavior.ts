
const INDENT = "    ";


const TEXT_INPUT_TYPES = new Set([
  "text",
  "email",
  "password",
  "search",
  "tel",
  "url",
]);

function isEditable(target: EventTarget | null): target is HTMLElement {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) {
    return target.type === "" || TEXT_INPUT_TYPES.has(target.type);
  }
  return false;
}

function insertIndent(el: HTMLElement): void {
  
  try {
    if (
      typeof document.execCommand === "function" &&
      document.execCommand("insertText", false, INDENT)
    ) {
      return;
    }
  } catch {
    
  }
  if (
    !(el instanceof HTMLTextAreaElement) &&
    !(el instanceof HTMLInputElement)
  ) {
    return;
  }
  const value = el.value;
  const start = el.selectionStart ?? value.length;
  const end = el.selectionEnd ?? start;
  const next = `${value.slice(0, start)}${INDENT}${value.slice(end)}`;
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setValue = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setValue) setValue.call(el, next);
  else el.value = next;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  const caret = start + INDENT.length;
  try {
    el.setSelectionRange?.(caret, caret);
  } catch {
    
  }
}







function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Tab" || event.defaultPrevented) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.isComposing || event.keyCode === 229) return;
  const target = event.target;
  
  if (target instanceof Element && target.closest(".xterm")) return;
  
  event.preventDefault();
  event.stopPropagation();
  if (event.shiftKey || !isEditable(target)) return;
  insertIndent(target);
}

let installed = false;







function installTabKeyBehavior(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener("keydown", onKeyDown, true);
}

installTabKeyBehavior();


export function useTabKeyBehavior(): void {}
