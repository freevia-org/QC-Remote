import { registerPlugin } from "@capacitor/core";

/** Native services for the paired-host iOS controller: Keychain storage and the idle timer. */
export interface QCIosNativeBridgePlugin {
  secureGet(options: { key: string }): Promise<{ value: string | null }>;
  secureSet(options: { key: string; value: string }): Promise<void>;
  secureRemove(options: { key: string }): Promise<void>;
  setScreenAwake(options: { enabled: boolean }): Promise<{ enabled: boolean }>;
}

export const QCIosNativeBridge = registerPlugin<QCIosNativeBridgePlugin>("QCIosNativeBridge");
