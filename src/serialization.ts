/**
 * Rendering values for the wire.
 *
 * One home for every "how does this value become JSON or a query string" decision, shared by every
 * resource's request builders. Nothing here validates: an offset-less or past instant is rejected
 * by the server, which is the authority on what a value means. These functions only make values
 * transmissible.
 */
import { MailkubeError } from "./errors.js";
import { encodeBase64 } from "./runtime/encoding.js";
import type { Attachment } from "./types/params.js";

/**
 * Whether a caller's value can travel as an HTTP header value.
 *
 * True when it is ASCII only and holds no CR or LF. This is the one predicate: it tests only whether
 * the value can be sent, never what shape it has, so a key's format stays the server's call. Any
 * other character either splits the header or is encoded in a way the server never issued.
 * @param value - The candidate header value.
 * @returns Whether it can be sent as a header.
 */
export function isSendableHeaderValue(value: string): boolean {
  // eslint-disable-next-line no-control-regex -- CR and LF are exactly what this must reject
  return !/[^\u0000-\u007f]|[\r\n]/.test(value);
}

/**
 * Refuse a caller value that cannot travel as a header, before any request is built.
 *
 * Raises the base error, because the HTTP library's own failure would otherwise surface as a
 * {@link ConnectionError} (which tells the caller to retry a call that can never succeed) or, for a
 * Latin-1 character or a trailing CR, go out as bytes the server never issued. The message names the
 * parameter and never carries its value, which may be a secret.
 * @param name - The caller-facing parameter name, e.g. `idempotencyKey`.
 * @param value - The value about to be sent as a header.
 * @returns The value, unchanged, so a call site can use it inline.
 * @throws {MailkubeError} When the value holds a CR, LF or non-ASCII character.
 */
export function assertSendableHeaderValue(name: string, value: string): string {
  if (!isSendableHeaderValue(value)) {
    throw new MailkubeError(
      `${name} contains a non-ASCII character or a line break, so it cannot be sent as a header.`,
    );
  }
  return value;
}

/**
 * Render an instant for the wire, passing an already-formatted string through.
 * @param value - A `Date` or an ISO-8601 string.
 * @returns The ISO-8601 rendering.
 */
export function toIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

/**
 * Render one query-string parameter.
 *
 * A list becomes a comma-separated value rather than a repeated parameter. The API accepts both
 * (`?status=a&status=b` and `?status=a,b`), and a flat `Record<string, string>` keeps the
 * transport seam simple in every SDK that mirrors this design.
 * @param value - The parameter value: a scalar, a `Date`, or a list of either.
 * @returns The parameter's string form.
 */
export function queryValue(value: string | number | Date | (string | Date)[]): string {
  if (Array.isArray(value)) {
    return value.map((item) => toIso(item)).join(",");
  }
  return typeof value === "number" ? String(value) : toIso(value);
}

/**
 * Base64-encode raw attachment bytes; an already-encoded string passes through.
 * @param attachments - The attachments as supplied by the caller.
 * @returns JSON-serializable attachment objects.
 */
export function encodeAttachments(attachments: Attachment[]): Record<string, unknown>[] {
  return attachments.map((item) => ({
    filename: item.filename,
    content: typeof item.content === "string" ? item.content : encodeBase64(item.content),
    ...(item.contentType === undefined ? {} : { content_type: item.contentType }),
  }));
}
