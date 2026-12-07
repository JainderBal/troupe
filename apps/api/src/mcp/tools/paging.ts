import { z } from 'zod';
import { DEFAULT_PAGE_LIMIT, MAX_PAGE_LIMIT } from '../../domain/pagination.js';

/** How a tool that lists in pages takes its page: `limit`, and the previous page's cursor. */
export const pageInput = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_LIMIT)
    .optional()
    .describe(`How many to return; ${String(DEFAULT_PAGE_LIMIT)} when left out.`),
  cursor: z.string().min(1).max(512).optional().describe('The `nextCursor` of the previous page.'),
};
