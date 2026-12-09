import type { CallToolResult } from '@modelcontextprotocol/server';
import type { ZodError } from 'zod';
import { INTERNAL_ERROR, INVALID_INPUT } from '../domain/agent-calls.js';
import { type FieldError, isDomainError, Validation } from '../domain/errors.js';

/** How a failed call reads to the agent, in the result's text and its structured content. */
export interface ToolErrorBody {
  readonly error: {
    /** A stable code, such as `project_not_found` or `invalid_input`. */
    readonly code: string;
    readonly message: string;
    /** Which arguments are wrong, and why. */
    readonly fields?: readonly FieldError[];
    /** Safe facts that help, such as the current version. */
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

/** What Troupe tells an agent about a failure that is Troupe's, not the agent's, to fix. */
const INTERNAL_ERROR_MESSAGE =
  'Something went wrong in Troupe. Try again in a little while, and tell the person if it keeps happening.';

/**
 * A call that worked: its output as JSON text, which agents read, and as structured content for
 * clients that use it. Outputs are plain JSON: dates as ISO strings, people's text wrapped.
 */
export function toolResult(output: object): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(output) }],
    structuredContent: { ...output },
  };
}

/**
 * A call that failed, as an error result rather than a protocol error, so the agent reads why. A
 * domain error says what the person or their agent can change; any other error is Troupe's, and
 * the agent is told only that, never its message.
 */
export function toolError(error: unknown): CallToolResult {
  const body: ToolErrorBody = {
    error: isDomainError(error)
      ? {
          code: error.code,
          message: error.message,
          ...(error instanceof Validation && error.fieldErrors.length > 0
            ? { fields: error.fieldErrors }
            : {}),
          ...(error.details === undefined ? {} : { details: error.details }),
        }
      : { code: INTERNAL_ERROR, message: INTERNAL_ERROR_MESSAGE },
  };
  return {
    isError: true,
    content: [{ type: 'text', text: JSON.stringify(body) }],
    structuredContent: { ...body },
  };
}

/** Arguments that do not fit a tool's input schema, with what is wrong with each. */
export function invalidInput(error: ZodError): Validation {
  return new Validation(
    INVALID_INPUT,
    "The arguments do not fit this tool's input schema.",
    error.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
      code: issue.code,
    })),
  );
}
