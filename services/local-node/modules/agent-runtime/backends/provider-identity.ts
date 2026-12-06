




export interface RuntimeProviderSnapshot {
  providerId?: string;
  model: string;
  apiFormat: string;
  baseUrl?: string;
}



export function providerIdentityChanged(
  previous: RuntimeProviderSnapshot | undefined,
  next: RuntimeProviderSnapshot,
): boolean {
  return Boolean(
    previous &&
      (previous.model !== next.model ||
        previous.apiFormat !== next.apiFormat ||
        previous.baseUrl !== next.baseUrl),
  );
}
