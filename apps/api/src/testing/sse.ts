/** One server-sent event, as `EventSource` would dispatch it. */
export interface SseMessage {
  /** `message` when the server named none. */
  readonly event: string;
  readonly id: string | undefined;
  readonly data: string;
}

/** Reads a `text/event-stream` response one message at a time, as a test client. */
export class SseReader {
  readonly #reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly #decoder = new TextDecoder();
  #buffer = '';

  constructor(response: Response) {
    if (response.body === null) throw new Error('The response has no body.');
    this.#reader = response.body.getReader();
  }

  /** The next message, or null once the server ended the stream. */
  async next(): Promise<SseMessage | null> {
    for (;;) {
      const end = this.#buffer.indexOf('\n\n');
      if (end !== -1) {
        const block = this.#buffer.slice(0, end);
        this.#buffer = this.#buffer.slice(end + 2);
        const message = parseBlock(block);
        if (message !== null) return message;
        continue;
      }
      const { done, value } = await this.#reader.read();
      if (done) return null;
      this.#buffer += this.#decoder.decode(value, { stream: true });
    }
  }

  /** The next message's data, parsed, checking its name. */
  async json<T>(event = 'message'): Promise<T> {
    const message = await this.next();
    if (message === null) throw new Error(`The stream ended before a "${event}" message.`);
    if (message.event !== event) {
      throw new Error(`Expected a "${event}" message, got "${message.event}": ${message.data}`);
    }
    return JSON.parse(message.data) as T;
  }

  /** Goes away, as a closed tab does. */
  async cancel(): Promise<void> {
    await this.#reader.cancel();
  }
}

/** One block of fields, or null for one without data (a comment, a lone id). */
function parseBlock(block: string): SseMessage | null {
  let event = 'message';
  let id: string | undefined;
  const data: string[] = [];
  for (const line of block.split('\n')) {
    if (line === '' || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const raw = colon === -1 ? '' : line.slice(colon + 1);
    const value = raw.startsWith(' ') ? raw.slice(1) : raw;
    if (field === 'event') event = value;
    else if (field === 'id') id = value;
    else if (field === 'data') data.push(value);
  }
  return data.length === 0 ? null : { event, id, data: data.join('\n') };
}
