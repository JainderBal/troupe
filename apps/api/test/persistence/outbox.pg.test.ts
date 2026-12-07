import {
  PostgresOutboxRepository,
  PostgresProcessedEventRepository,
} from '../../src/infra/db/outbox-repository.js';
import { PostgresUnitOfWork } from '../../src/infra/db/unit-of-work.js';
import { silentLogger } from '../../src/testing/memory-logger.js';
import { useTestDatabase } from '../../src/testing/postgres.js';
import { outboxContract } from './outbox.contract.js';

const testDatabase = useTestDatabase();

outboxContract('postgres', async () => {
  const { db } = testDatabase.database;
  await db.execute(
    'truncate outbox_events, outbox_stream_events, outbox_streams, processed_events',
  );
  const uow = new PostgresUnitOfWork(db, silentLogger);
  return {
    uow,
    outbox: new PostgresOutboxRepository(uow),
    processed: new PostgresProcessedEventRepository(uow),
  };
});
