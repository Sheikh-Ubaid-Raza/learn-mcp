/**
 * Custom Client ID Metadata Document (CIMD) fetcher for Cloudflare Workers.
 *
 * Security guarantees:
 * - Only allows HTTPS URLs without embedded credentials or fragments.
 * - Rejects RFC 6890 special-use / non-public IP literals (loopback, private, link-local, metadata).
 * - Refuses all HTTP redirects (301, 302, 303, 307, 308, or opaqueredirect).
 * - Allows 304 Not Modified through so Better Auth's CIMD plugin can revalidate cached documents
 *   with If-None-Match.
 */

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function isBlockedIpLiteral(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();

  // Block localhost variants
  if (host === "localhost" || host.endsWith(".localhost")) {
    return true;
  }

  // IPv4 literal check
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 0) return true; // 0.0.0.0/8 ("this network")
    if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
    if (a === 127) return true; // 127.0.0.0/8 (loopback)
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  // IPv6 special-use literals
  if (
    host === "::" ||
    host === "::1" ||
    host.startsWith("fe80:") || // link-local
    host.startsWith("fc") || // unique local
    host.startsWith("fd") || // unique local
    host.startsWith("::ffff:127.") ||
    host.startsWith("::ffff:10.") ||
    host.startsWith("::ffff:169.254.") ||
    host.startsWith("::ffff:192.168.")
  ) {
    return true;
  }

  return false;
}

export function validateMetadataResourceUrl(rawUrl: string): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:") {
    throw new Error(`CIMD metadata URL must use HTTPS: ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new Error("CIMD metadata URL must not contain credentials");
  }
  if (url.hash) {
    throw new Error("CIMD metadata URL must not contain a fragment");
  }
  if (isBlockedIpLiteral(url.hostname)) {
    throw new Error("CIMD metadata host is not public-routable.");
  }
  const host = url.hostname.toLowerCase();
  if ((url.port && url.port !== "443") || !["claude.ai", "claude.com", "chatgpt.com", "openai.com"].some(
    (domain) => host === domain || host.endsWith(`.${domain}`))) {
    throw new Error("CIMD metadata host is not an approved Claude/ChatGPT domain.");
  }
  return url;
}

export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const rawUrl =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;

  const url = validateMetadataResourceUrl(rawUrl);

  const response = await fetch(url.href, {
    ...init,
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });

  if (
    response.type === "opaqueredirect" ||
    REDIRECT_STATUSES.has(response.status)
  ) {
    throw new Error(
      `CIMD metadata fetch refused redirect (HTTP ${response.status}).`,
    );
  }

  // 304 Not Modified is allowed through for If-None-Match cache revalidation.
  return response;
}
