/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Address of the SimPlate provider proxy that this build uses for weather and network data. Empty means none. */
  readonly VITE_SIMPLATE_CLOUD_URL?: string;
}
