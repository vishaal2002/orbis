/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Satellite raster tile template. See .env.example — the built-in Esri
   *  default is development-only and unlicensed for public products. */
  readonly VITE_SATELLITE_TILES?: string;
  readonly VITE_SATELLITE_ATTRIBUTION?: string;
  readonly VITE_LABEL_TILES?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
