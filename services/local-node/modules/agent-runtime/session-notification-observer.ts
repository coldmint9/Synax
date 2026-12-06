import {
  notificationKind,
  notificationMarker,
  quietSessionNotification,
  sessionNotificationPayload,
} from "../../../../packages/contracts/session-notifications.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import { postParentMessage } from "../../infrastructure/runtime/parent-channel.js";
import { runtimeBus, type RuntimeBusEvent } from "./runtime-bus.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";


export const SESSION_NOTIFICATION_MESSAGE = "synax:session-notification";
export const SESSION_NOTIFICATION_SETTINGS_MESSAGE = "synax:session-notifications";

export type SessionNotificationLocale = "zh" | "en";

export interface SessionNotificationDelivery {
  




  desktop: boolean;
  locale: SessionNotificationLocale;
}

interface Observation {
  status: string;
  marker?: string;
}

const describe = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);









export class SessionNotificationObserver {
  private delivery: SessionNotificationDelivery = {
    desktop: false,
    locale: "zh",
  };
  private observations = new Map<string, Observation>();
  private resolving = new Set<string>();
  private queued = new Set<string>();
  private sequence = 0;
  private unsubscribe: (() => void) | null = null;

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = runtimeBus.subscribe((event) => this.observe(event));
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.observations.clear();
    this.resolving.clear();
    this.queued.clear();
  }

  configure(patch: Partial<SessionNotificationDelivery>): void {
    this.delivery = {
      desktop: patch.desktop ?? this.delivery.desktop,
      locale:
        patch.locale === "zh" || patch.locale === "en"
          ? patch.locale
          : this.delivery.locale,
    };
  }

  deliverySettings(): SessionNotificationDelivery {
    return { ...this.delivery };
  }

  private observe(event: RuntimeBusEvent): void {
    if (event.type !== "session_changed") return;
    const status = event.patch?.status;
    if (typeof status !== "string") return;
    const marker = notificationMarker(status, event.patch ?? {});
    const previous = this.observations.get(event.sessionId);
    if (
      previous?.status === status &&
      (!marker || marker === previous.marker)
    )
      return;
    
    this.observations.delete(event.sessionId);
    this.observations.set(event.sessionId, { status, marker });
    if (this.observations.size > 512)
      this.observations.delete(this.observations.keys().next().value!);
    if (!this.delivery.desktop) return;
    if (!notificationKind(status)) return;
    
    if (this.resolving.has(event.sessionId)) {
      this.queued.add(event.sessionId);
      return;
    }
    this.resolving.add(event.sessionId);
    void this.deliverLatest(event.sessionId)
      .catch((error) =>
        logger.warn(
          { sessionId: event.sessionId, error: describe(error) },
          "Session notification lookup failed",
        ),
      )
      .finally(() => this.resolving.delete(event.sessionId));
  }

  private async deliverLatest(sessionId: string): Promise<void> {
    do {
      this.queued.delete(sessionId);
      await this.deliverCurrent(sessionId);
    } while (this.queued.delete(sessionId) && this.delivery.desktop);
  }

  private async deliverCurrent(sessionId: string): Promise<void> {
    const observed = this.observations.get(sessionId);
    if (!observed || !this.delivery.desktop) return;
    const kind = notificationKind(observed.status);
    if (!kind) return;
    
    const session = await runtimeSessionControl.sessionSummaryAuthoritative(sessionId);
    if (!this.delivery.desktop || !session || session.id !== sessionId) return;
    if (
      this.observations.get(sessionId)?.status !== observed.status ||
      session.status !== observed.status
    )
      return;
    if (quietSessionNotification(session, kind)) return;
    postParentMessage({
      type: SESSION_NOTIFICATION_MESSAGE,
      payload: sessionNotificationPayload(
        session,
        kind,
        this.delivery.locale,
        ++this.sequence,
      ),
    });
  }
}

export const sessionNotificationObserver = new SessionNotificationObserver();
