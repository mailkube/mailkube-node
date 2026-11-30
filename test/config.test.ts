import { afterEach, describe, expect, it } from "vitest";

import { Config, DEFAULT_BASE_URL } from "../src/config.js";
import { ConnectionError, MailkubeError } from "../src/errors.js";
import { version } from "../src/version.js";

const KEY_VAR = "MAILKUBE_API_KEY";
const URL_VAR = "MAILKUBE_BASE_URL";

afterEach(() => {
  delete process.env[KEY_VAR];
  delete process.env[URL_VAR];
});

describe("Config", () => {
  it("prefers an explicit key", () => {
    expect(new Config({ apiKey: "mk_explicit" }).apiKey).toBe("mk_explicit");
  });

  it("falls back to the environment for the key", () => {
    process.env[KEY_VAR] = "mk_from_env";

    expect(new Config().apiKey).toBe("mk_from_env");
  });

  it("falls back to the environment then the default for the base URL", () => {
    process.env[KEY_VAR] = "mk_from_env";
    expect(new Config().baseUrl).toBe(DEFAULT_BASE_URL);

    process.env[URL_VAR] = "https://staging.example.com/v1/";
    expect(new Config().baseUrl).toBe("https://staging.example.com/v1/");
  });

  it("throws an actionable error when no key is available", () => {
    expect(() => new Config()).toThrow(/No API key provided/);
  });

  it("carries the installed version in the user agent, not a literal", () => {
    expect(new Config({ apiKey: "mk_test" }).defaultHeaders()["User-Agent"]).toBe(
      `mailkube-node/${version}`,
    );
  });

  it("reports a bare version in the user agent, never a `v`-prefixed tag", () => {
    // The contract's row is `mailkube-<lang>/<version>`. The assertion above cannot catch a stray
    // prefix, because both sides would carry it; this one can. The version is derived from
    // `package.json`, not from the `v${version}` git tag, and must stay that way.
    const agent = new Config({ apiKey: "mk_test" }).defaultHeaders()["User-Agent"] ?? "";

    expect(agent).toMatch(/^mailkube-node\/\d/);
  });

  it("joins a relative path onto the base URL", () => {
    expect(new Config({ apiKey: "mk_test" }).buildUrl("emails")).toBe(`${DEFAULT_BASE_URL}emails`);
  });

  it("accepts an absolute URL on the same origin", () => {
    const link = `${DEFAULT_BASE_URL}emails?page=2`;

    expect(new Config({ apiKey: "mk_test" }).buildUrl(link)).toBe(link);
  });

  it("refuses a link off the configured origin", () => {
    // Every request carries the API key, so a foreign host must never be followed.
    expect(() =>
      new Config({ apiKey: "mk_test" }).buildUrl("https://evil.example.com/emails"),
    ).toThrow(MailkubeError);
  });

  it("defaults the timeout to 30 seconds", () => {
    expect(new Config({ apiKey: "mk_test" }).timeoutMs).toBe(30_000);
  });
});

describe("userAgentSuffix", () => {
  it("appends the caller's token after the SDK's own", () => {
    const config = new Config({ apiKey: "mk_x", userAgentSuffix: "my-cli/1.0.0" });

    expect(config.defaultHeaders()["User-Agent"]).toBe(`mailkube-node/${version} my-cli/1.0.0`);
  });

  it("ignores a suffix that could split the header", () => {
    // Dropped rather than sanitized: repairing it would hide the caller's bug. Asserting the exact
    // header, not just the absence of the injected name, is what distinguishes the two: a stripped
    // or escaped value would also fail to contain `X-Injected` while still reaching the wire.
    const config = new Config({ apiKey: "mk_x", userAgentSuffix: "bad\r\nX-Injected: 1" });

    expect(config.defaultHeaders()["User-Agent"]).not.toContain("X-Injected");
    expect(config.defaultHeaders()["User-Agent"]).toBe(`mailkube-node/${version}`);
  });

  it("treats a blank suffix as absent", () => {
    const config = new Config({ apiKey: "mk_x", userAgentSuffix: "   " });

    expect(config.defaultHeaders()["User-Agent"]?.endsWith(" ")).toBe(false);
    expect(config.defaultHeaders()["User-Agent"]).toBe(`mailkube-node/${version}`);
  });

  it("trims surrounding whitespace off a real suffix", () => {
    const config = new Config({ apiKey: "mk_x", userAgentSuffix: "  my-cli/1.0.0\t" });

    expect(config.defaultHeaders()["User-Agent"]).toBe(`mailkube-node/${version} my-cli/1.0.0`);
  });
});

const UNSENDABLE = [
  ["a Latin-1 character", "\u00e9"],
  ["a character at U+00FF", "\u00ff"],
  ["an emoji", "\u{1f600}"],
  ["a CR", "a\rb"],
  ["a LF", "a\nb"],
  ["a CRLF injection", "a\r\nX-Injected: 1"],
] as const;

describe("a suffix that cannot travel as a header", () => {
  it.each(UNSENDABLE)("is dropped entirely when it holds %s", (_label, bad) => {
    const config = new Config({ apiKey: "mk_x", userAgentSuffix: `my-cli/${bad}` });

    expect(config.defaultHeaders()["User-Agent"]).toBe(`mailkube-node/${version}`);
    expect(config.userAgentSuffix).toBe("");
  });

  it("is trimmed before the check, so surrounding line breaks do not sink a good value", () => {
    const config = new Config({ apiKey: "mk_x", userAgentSuffix: "my-cli/1.0.0\r\n" });

    expect(config.defaultHeaders()["User-Agent"]).toBe(`mailkube-node/${version} my-cli/1.0.0`);
  });
});

describe("an API key that cannot travel as a header", () => {
  it.each(UNSENDABLE)("is refused at construction when it holds %s", (_label, bad) => {
    const key = `mk_secret${bad}`;

    const failure = catchError(() => new Config({ apiKey: key }));

    expect(failure).toBeInstanceOf(MailkubeError);
    expect(failure).not.toBeInstanceOf(ConnectionError);
    expect(failure?.message).toContain("apiKey");
    expect(failure?.message).not.toContain("mk_secret");
  });

  it.each(UNSENDABLE)("is refused when the environment supplies it with %s", (_label, bad) => {
    process.env[KEY_VAR] = `mk_secret${bad}`;

    const failure = catchError(() => new Config());

    expect(failure).toBeInstanceOf(MailkubeError);
    expect(failure?.message).toContain("MAILKUBE_API_KEY");
    expect(failure?.message).not.toContain("mk_secret");
  });

  it("names a missing key, not an unsendable one, when there is none", () => {
    expect(() => new Config({ apiKey: "" })).toThrow(/No API key provided/);
  });
});

/**
 * Run a thunk and return whatever it throws.
 * @param run - The thunk expected to throw.
 * @returns The thrown error, or undefined when it did not throw.
 */
function catchError(run: () => unknown): Error | undefined {
  try {
    run();
  } catch (error) {
    return error as Error;
  }
  return undefined;
}
