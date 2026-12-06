import {
  Menu,
  MenuButton,
  MenuItems,
  MenuAction,
} from "@/shared/ui/ui/Menu";
import { Separator } from "@/shared/ui/ui/Display";
import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { useLocation } from "react-router-dom";
import { handleError } from "../../lib/errors";
import {
  nativeMenuEntries,
  type ContextMenuDefinition,
  type NativeContextMenuEntry,
} from "./types";

interface DesktopContextMenuApi {
  showContextMenu: (request: {
    requestId: string;
    x: number;
    y: number;
    entries: NativeContextMenuEntry[];
  }) => Promise<boolean>;
  onContextMenuAction: (
    callback: (requestId: string, actionId: string) => void,
  ) => () => void;
  onContextMenuClosed: (callback: (requestId: string) => void) => () => void;
}

function desktopApi(): DesktopContextMenuApi | undefined {
  return (window as Window & { electronAPI?: Partial<DesktopContextMenuApi> })
    .electronAPI as DesktopContextMenuApi | undefined;
}

interface OpenMenu {
  definition: ContextMenuDefinition;
  requestId: string;
  point: { x: number; y: number };
  trigger: HTMLElement;
}


function ContextMenuSurface({
  menu,
  onSelect,
  onDismiss,
}: {
  menu: OpenMenu;
  onSelect: (id: string) => void;
  onDismiss: () => void;
}) {
  const openedTrigger = useRef<HTMLButtonElement | null>(null);
  
  
  
  const openOnAttach = useCallback((node: HTMLButtonElement | null) => {
    if (!node || openedTrigger.current === node) return;
    openedTrigger.current = node;
    node.click();
  }, []);
  const items = useRef<HTMLDivElement | null>(null);
  
  
  
  
  const dismissOnClose = useCallback(
    (node: HTMLDivElement | null) => {
      if (node) {
        items.current = node;
        return;
      }
      const detached = items.current;
      items.current = null;
      if (!detached) return;
      requestAnimationFrame(() => {
        if (!detached.isConnected) onDismiss();
      });
    },
    [onDismiss],
  );
  return (
    <Menu>
      <MenuButton
        ref={openOnAttach}
        tabIndex={-1}
        aria-label={menu.definition.label}
        className="pointer-events-none fixed size-px opacity-0"
        style={{ left: menu.point.x, top: menu.point.y }}
      />
      <MenuItems
        ref={dismissOnClose}
        anchor={{ to: "bottom start", gap: 0, padding: 8 }}
        aria-label={menu.definition.label}
        className="synax-context-menu !z-[10000] max-h-[min(26rem,calc(100dvh-16px))] overflow-y-auto"
      >
        {menu.definition.entries.map((entry, index) =>
          entry.type === "separator" ? (
            <Separator key={`separator-${index}`} className="my-1" />
          ) : (
            <MenuAction
              key={entry.id}
              disabled={entry.disabled}
              danger={entry.danger}
              onClick={() => onSelect(entry.id)}
            >
              {entry.label}
            </MenuAction>
          ),
        )}
      </MenuItems>
    </Menu>
  );
}

interface MenuContext {
  open: (
    definition: ContextMenuDefinition,
    point: { x: number; y: number },
    trigger: HTMLElement,
  ) => void;
}
const Context = createContext<MenuContext | null>(null);

function preservesNativeMenu(target: EventTarget | null): boolean {
  const element = target instanceof Element ? target : null;
  if (
    element?.closest(
      'input, textarea, [contenteditable=""], [contenteditable="true"], .code-viewer-content, .diff-viewer-body',
    )
  )
    return true;
  const selection = window.getSelection();
  return Boolean(
    selection?.toString() &&
    selection.anchorNode &&
    element?.contains(selection.anchorNode),
  );
}

export function ContextMenuProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<OpenMenu | null>(null);
  const pending = useRef<OpenMenu | null>(null);
  
  const alive = useRef(false);
  const location = useLocation();
  
  
  
  const [menuRouteKey, setMenuRouteKey] = useState(location.key);
  if (menuRouteKey !== location.key) {
    setMenuRouteKey(location.key);
    setCurrent(null);
  }

  const close = useCallback((restore = true) => {
    const previous = pending.current;
    pending.current = null;
    setCurrent(null);
    if (restore && previous?.trigger.isConnected) {
      requestAnimationFrame(
        () => previous.trigger.isConnected && previous.trigger.focus(),
      );
    }
  }, []);

  
  
  
  const attachDesktopBridge = useCallback(
    (node: HTMLSpanElement | null) => {
      if (!node) {
        alive.current = false;
        return undefined;
      }
      alive.current = true;
      pending.current = null;
      const api = desktopApi();
      if (!api?.onContextMenuAction || !api.onContextMenuClosed) {
        return () => {
          alive.current = false;
        };
      }
      const offAction = api.onContextMenuAction((requestId, actionId) => {
        const menu = pending.current;
        if (!menu || menu.requestId !== requestId) return;
        const action = menu.definition.entries.find(
          (item) => item.type === "action" && item.id === actionId,
        );
        if (!action || action.type !== "action" || action.disabled) return;
        close(action.restoreFocus !== false);
        try {
          void Promise.resolve(action.run()).catch(handleError);
        } catch (error) {
          handleError(error);
        }
      });
      const offClosed = api.onContextMenuClosed((requestId) => {
        if (pending.current?.requestId === requestId) close();
      });
      return () => {
        alive.current = false;
        offAction();
        offClosed();
      };
    },
    [close, location.key],
  );

  
  
  const dismissMenu = useCallback(
    (requestId: string) => {
      if (!alive.current || pending.current?.requestId !== requestId) return;
      close();
    },
    [close],
  );
  const dismissCurrent = useCallback(() => {
    if (current) dismissMenu(current.requestId);
  }, [current, dismissMenu]);

  const open = useCallback(
    (
      definition: ContextMenuDefinition,
      point: { x: number; y: number },
      trigger: HTMLElement,
    ) => {
      if (!definition.entries.some((item) => item.type === "action")) return;
      const request: OpenMenu = {
        definition,
        point,
        trigger,
        requestId: crypto.randomUUID(),
      };
      pending.current = request;
      const api = desktopApi();
      if (api?.showContextMenu) {
        setCurrent(null);
        void api
          .showContextMenu({
            requestId: request.requestId,
            x: point.x,
            y: point.y,
            entries: nativeMenuEntries(definition.entries),
          })
          .then((accepted) => {
            if (!accepted && pending.current?.requestId === request.requestId)
              close();
          })
          .catch((error) => {
            if (pending.current?.requestId === request.requestId) close();
            handleError(error);
          });
      } else {
        setCurrent(request);
      }
    },
    [close],
  );

  const select = (actionId: string) => {
    const menu = pending.current;
    const action = menu?.definition.entries.find(
      (item) => item.type === "action" && item.id === actionId,
    );
    if (!action || action.type !== "action" || action.disabled) return;
    close(action.restoreFocus !== false);
    try {
      void Promise.resolve(action.run()).catch(handleError);
    } catch (error) {
      handleError(error);
    }
  };

  return (
    <Context.Provider value={{ open }}>
      {children}
      <span hidden aria-hidden="true" ref={attachDesktopBridge} />
      {current && (
        <ContextMenuSurface
          key={current.requestId}
          menu={current}
          onSelect={select}
          onDismiss={dismissCurrent}
        />
      )}
    </Context.Provider>
  );
}

interface MenuBinding {
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  openFromAnchor: (element: HTMLElement) => void;
  "aria-haspopup": "menu";
}
type OptionalMenuBinding = Partial<MenuBinding>;


function bindMenu(
  context: MenuContext,
  definition: () => ContextMenuDefinition,
): MenuBinding {
  return {
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
      if (preservesNativeMenu(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      context.open(
        definition(),
        { x: event.clientX, y: event.clientY },
        event.currentTarget,
      );
    },
    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
      if (
        !(
          (event.shiftKey && event.key === "F10") ||
          event.key === "ContextMenu"
        ) ||
        preservesNativeMenu(event.target)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const rect = event.currentTarget.getBoundingClientRect();
      context.open(
        definition(),
        { x: rect.left, y: rect.bottom },
        event.currentTarget,
      );
    },
    openFromAnchor: (element: HTMLElement) => {
      const rect = element.getBoundingClientRect();
      context.open(definition(), { x: rect.left, y: rect.bottom }, element);
    },
    "aria-haspopup": "menu" as const,
  };
}

export function useContextMenu(definition: () => ContextMenuDefinition) {
  const context = useContext(Context);
  if (!context) throw new Error("ContextMenuProvider is missing");
  return bindMenu(context, definition);
}



export function useOptionalContextMenu(
  definition: () => ContextMenuDefinition,
): OptionalMenuBinding {
  const context = useContext(Context);
  return context ? bindMenu(context, definition) : {};
}
