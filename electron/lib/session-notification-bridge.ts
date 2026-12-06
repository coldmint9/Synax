








export const SESSION_NOTIFICATION_MESSAGE = "synax:session-notification";
export const SESSION_NOTIFICATION_SETTINGS_MESSAGE = "synax:session-notifications";

export type NotificationLocale = "zh" | "en";

export interface NotificationDeliverySettings {
  enabled: boolean;
  locale: NotificationLocale;
  rendererReady: boolean;
}


export interface SessionNotificationSink {
  show(payload: unknown): boolean;
}

const normalizeLocale = (value: unknown): NotificationLocale | undefined =>
  value === "zh" || value === "en" ? value : undefined;

export class SessionNotificationBridge {
  private settings: NotificationDeliverySettings = {
    
    
    enabled: false,
    locale: "zh",
    rendererReady: false,
  };

  constructor(
    private readonly send: (message: unknown) => boolean,
    private readonly sink: SessionNotificationSink,
  ) {}

  configure(patch: {
    enabled?: boolean;
    locale?: unknown;
    rendererReady?: boolean;
  }): void {
    this.settings = {
      enabled:
        typeof patch.enabled === "boolean" ? patch.enabled : this.settings.enabled,
      locale: normalizeLocale(patch.locale) ?? this.settings.locale,
      rendererReady:
        typeof patch.rendererReady === "boolean"
          ? patch.rendererReady
          : this.settings.rendererReady,
    };
    this.publish();
  }

  
  publish(): void {
    this.send({
      type: SESSION_NOTIFICATION_SETTINGS_MESSAGE,
      desktop: this.backgroundOwned,
      locale: this.settings.locale,
    });
  }

  
  private get backgroundOwned(): boolean {
    return this.settings.enabled && !this.settings.rendererReady;
  }

  



  receive(message: unknown): boolean {
    if (!message || typeof message !== "object" || !this.backgroundOwned)
      return false;
    const { type, payload } = message as { type?: unknown; payload?: unknown };
    
    
    if (type !== SESSION_NOTIFICATION_MESSAGE || !payload || typeof payload !== "object")
      return false;
    return this.sink.show(payload);
  }
}
