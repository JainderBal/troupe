/** The only source of "now" for services and jobs, so tests can control time. */
export interface Clock {
  now(): Date;
}
