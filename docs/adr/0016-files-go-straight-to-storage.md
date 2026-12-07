# 0016: Files go straight to storage with signed URLs, then the API checks them

- Status: accepted
- Issue: #24

## Context

Members share files around a launch: cover art, decks, captions, audio, video exports up to a few
gigabytes. The API runs on small instances behind a load balancer with a 1 MB request limit, and
may be restarted at any time. Files must be checked (a file named `cover.png` that is really an
HTML page must not become one), must count against a project's room, and must leave storage when
their record goes, however it goes: deleted, never completed, or with its project. Development
should work without a cloud account.

## Decision

- **Signed URLs, both ways.** The API signs a `PUT` URL for one object, one Content-Type and one
  Content-Length, for 15 minutes, and a `GET` URL for 5 minutes that serves the file as an
  attachment of the type Troupe recorded. Browsers send and fetch files with them; the bytes never
  pass through the API.
- **Pending, then completed.** Requesting an upload adds a pending record, which counts against
  the project's room from then on. Completing compares what storage holds (its size, type and
  first 4 KB) with what was announced; a different file is deleted and the record stays pending.
  Only completed files are the project's.
- **One port, two drivers.** `ObjectStorage` has an S3-compatible adapter (R2 or S3) and a local
  folder for development, whose signed URLs are the API's own routes with HMAC tokens. Both pass
  one contract, and so does a memory store for tests; the S3 adapter is tested against a fake S3
  that checks signatures.
- **Deletion by trigger and job.** A trigger keeps the key of every asset row that goes, in the
  same transaction, and a job deletes those objects from storage and forgets each key once it is
  gone. Storage is never called inside a unit of work.

## Alternatives considered

- **Uploads through the API.** Simple for browsers, but every byte would cross an API instance,
  tie it up for minutes, and need a body limit in gigabytes and a restart-safe resume.
- **Multipart and resumable uploads (S3 multipart, tus).** Needed above a few gigabytes or on poor
  connections. Troupe's largest files are 2 GB exports; a single PUT is enough for now, and
  multipart can be added behind the same three steps.
- **Trusting the browser's type, or sniffing on download.** The announced type is what a browser
  reports from the name; checking the first bytes once, at completion, is cheap. Serving every
  download as an attachment means even a file that slipped through is saved, never rendered.
- **Deleting objects in the request that deletes the record.** A crash between the commit and the
  storage call would leave the object behind for good, and deletes that cascade from a project or
  an expired upload have no request at all. The trigger sees every one.
- **A public bucket, or long-lived URLs.** Anyone holding a link could fetch a project's files
  forever.

## Consequences

- The bucket needs CORS for the web app's origin to `PUT` with `Content-Type`.
- An upload URL can be reused until it expires, so its uploader could replace a completed file
  with one of the same type and size. Downloads are attachments either way; conditional writes
  could close this later.
- Deleted files stay in storage until the next cleanup (at most 15 minutes), and download URLs
  already given out work until they expire (at most 5 minutes).
- The local driver's URLs stop working when the development server restarts, since its signing
  secret is made at start. Production refuses the local driver.
