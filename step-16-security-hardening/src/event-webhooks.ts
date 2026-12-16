import { isIP } from "node:net";

/** Restricted to the supported host's own callback domains. No arbitrary user-controlled DNS. */
export function validateWebhookUrl(raw: string): URL {
  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || url.username || url.password || url.hash ||
      (url.port && url.port !== "443") || isIP(host.replace(/^\[|\]$/g, "")) ||
      !["openai.com", "chatgpt.com"].some((domain) => host === domain || host.endsWith(`.${domain}`))) {
    throw new Error("Webhook URL must be HTTPS on an approved OpenAI/ChatGPT callback domain, without credentials, fragments or a custom port.");
  }
  return url;
}

export function isPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b, c] = ip.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0 || (b === 2 && c === 0))) ||
      (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0 && c === 113));
  }
  // Global unicast only. Reject mapped IPv4, ULA, link-local, multicast and documentation ranges.
  return isIP(ip) === 6 && /^[23][0-9a-f]{0,3}:/i.test(ip) &&
    !/^2001:(db8|0:|2:|10:|20:)/i.test(ip) && !/^2002:/i.test(ip);
}

export async function validateWebhookDestination(raw: string): Promise<URL> {
  const url = validateWebhookUrl(raw);
  // Recheck A and AAAA at EVERY attempt, including endpoint verification.
  const answers = await Promise.all(["A", "AAAA"].map(async (type) => {
    const response = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(url.hostname)}&type=${type}`, {
      headers: { accept: "application/dns-json" }, redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Webhook DNS validation failed.");
    const result = await response.json() as { Status?: number; Answer?: Array<{ type: number; data: string }> };
    if (result.Status !== 0) throw new Error("Webhook DNS validation failed.");
    return (result.Answer ?? []).filter((item) => item.type === 1 || item.type === 28).map((item) => item.data);
  }));
  const addresses = answers.flat();
  if (!addresses.length || addresses.some((ip) => !isPublicAddress(ip))) throw new Error("Webhook destination is not public.");
  return url;
}

export function decodeWebhookSecret(secret: string): Uint8Array {
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) throw new Error("Invalid Standard Webhooks secret.");
  const bytes = Uint8Array.from(atob(secret.slice(6)), (c) => c.charCodeAt(0));
  if (bytes.length < 24 || bytes.length > 64) throw new Error("Invalid Standard Webhooks secret length.");
  return bytes;
}

export async function webhookHeaders(secret: string, id: string, body: string, subscriptionId: string,
  timestamp = String(Math.floor(Date.now() / 1000))) {
  const bytes = decodeWebhookSecret(secret);
  const key = await crypto.subtle.importKey("raw", bytes as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${body}`));
  return { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp,
    "webhook-signature": `v1,${btoa(String.fromCharCode(...new Uint8Array(signature)))}`,
    "X-MCP-Subscription-Id": subscriptionId };
}
export async function sendWebhook(url: string, secret: string, id: string, body: string, subscriptionId: string) {
  const destination = await validateWebhookDestination(url);
  return fetch(destination, { method: "POST", body, headers: await webhookHeaders(secret, id, body, subscriptionId),
    redirect: "error", signal: AbortSignal.timeout(5000) });
}

export async function subscriptionId(orgId: string, userId: string, name: string, url: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([orgId, userId, url, name, {}])));
  return `sub_${Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export async function sameChallenge(actual: string, expected: string): Promise<boolean> {
  // Compare fixed-size digests without a content-dependent early exit.
  const hash = (text: string) => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const [left, right] = await Promise.all([hash(actual), hash(expected)]);
  const a = new Uint8Array(left), b = new Uint8Array(right);
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) mismatch |= a[i] ^ b[i];
  return mismatch === 0;
}
