import pg from 'pg';

/** Administrative helpers for the Postgres test harness. No vitest imports: the global setup uses them too. */

export const TEMPLATE_DATABASE = 'troupe_test_template';

/** `baseUrl` pointed at another database on the same server. */
export function databaseUrl(baseUrl: string, database: string): string {
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

export async function withClient<T>(
  url: string,
  use: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({ connectionString: url, application_name: 'troupe-test-admin' });
  await client.connect();
  try {
    return await use(client);
  } finally {
    await client.end();
  }
}

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

function identifier(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`Not a safe database name: ${name}`);
  return name;
}

/**
 * Clones `template` into a new database. Postgres refuses to clone while another session is
 * connected to the template, so this retries briefly.
 */
export async function createDatabaseFromTemplate(
  adminUrl: string,
  name: string,
  template: string,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await withClient(adminUrl, (client) =>
        client.query(`create database ${identifier(name)} template ${identifier(template)}`),
      );
      return;
    } catch (error) {
      const busy =
        error instanceof Error && error.message.includes('is being accessed by other users');
      if (!busy || attempt >= 10) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
    }
  }
}

export async function dropDatabase(adminUrl: string, name: string): Promise<void> {
  await withClient(adminUrl, (client) =>
    client.query(`drop database if exists ${identifier(name)} with (force)`),
  );
}
