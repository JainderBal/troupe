/** Where the API is: VITE_API_URL, or the API's own port on this computer. */
export const API_URL = (import.meta.env.VITE_API_URL ?? 'http://localhost:4000').replace(
  /\/+$/,
  '',
);
