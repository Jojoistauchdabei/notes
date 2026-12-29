/**
 * Präsentationsmodus auf externem Display (Beamer / Projektor / AirPlay).
 *
 * Wrappt das lokale Expo-Modul `ExternalDisplay`
 * (`modules/external-display`, iOS). Auf dem Gerät bleibt alles normal
 * bedienbar; auf dem externen Bildschirm wird **keine UI** gezeigt,
 * sondern nur der übergebene Seiteninhalt.
 *
 * Auf Plattformen ohne natives Modul (z. B. Web / Expo Go ohne Rebuild)
 * sind alle Funktionen sichere No-Ops.
 */
import { requireOptionalNativeModule } from 'expo-modules-core';

export type ExternalDisplayEvent =
  | 'onConnected'
  | 'onDisconnected'
  | 'onAvailabilityChange';

type NativeSubscription = { remove: () => void };

type ExternalDisplayNativeModule = {
  isAvailable(): Promise<boolean>;
  startPresentation(): Promise<boolean>;
  stopPresentation(): Promise<void>;
  setImageBase64(base64: string): Promise<void>;
  addListener(eventName: ExternalDisplayEvent, listener: (event: any) => void): NativeSubscription;
};

// null, wenn das native Modul nicht gebaut ist (z. B. Expo Go) → No-Op-Fallback.
const nativeModule = requireOptionalNativeModule<ExternalDisplayNativeModule>('ExternalDisplay');

/** true, wenn das native ExternalDisplay-Modul verfügbar ist. */
export function isExternalDisplaySupported(): boolean {
  return nativeModule != null;
}

/** true, wenn ein externes Display (Beamer) angeschlossen ist. */
export async function isExternalDisplayAvailable(): Promise<boolean> {
  return (await nativeModule?.isAvailable()) ?? false;
}

/**
 * Präsentationsmodus starten: externes Fenster auf dem Beamer anlegen,
 * das nur die Seite zeigt (keine UI). Liefert true, wenn ein externes
 * Display angeschlossen ist und das Fenster erzeugt wurde.
 */
export async function startPresentationMode(): Promise<boolean> {
  return (await nativeModule?.startPresentation()) ?? false;
}

/** Präsentationsmodus beenden: externes Fenster entfernen. */
export async function stopPresentationMode(): Promise<void> {
  await nativeModule?.stopPresentation();
}

/** Seiteninhalt als PNG (rohes Base64 oder data-URI) auf den Beamer schieben. */
export async function setExternalImageBase64(base64: string): Promise<void> {
  await nativeModule?.setImageBase64(base64);
}

/** Event-Listener (onConnected / onDisconnected / onAvailabilityChange). */
export function addExternalDisplayListener(
  eventName: ExternalDisplayEvent,
  listener: (event: any) => void,
): () => void {
  const subscription = nativeModule?.addListener(eventName, listener);
  return () => subscription?.remove();
}
