/// <reference types="vite/client" />

import type { EarshotApi } from "../shared/types";

declare global {
  interface Window {
    earshot: EarshotApi;
    capture: {
      begin: () => Promise<{ sourceId: string }>;
      ready: () => void;
      failed: (message: string) => void;
      sendPcm: (track: string, pcm: Uint8Array) => void;
    };
  }
}

export {};
