/** Static facts about the API build, shared by logs, health checks and the OpenAPI spec. */
export const appInfo = {
  name: 'troupe-api',
  apiVersion: 'v1',
} as const;

export type AppInfo = typeof appInfo;
