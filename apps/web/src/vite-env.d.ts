/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Where the API is. Defaults to the API's own port on this computer. */
  readonly VITE_API_URL?: string;
}
