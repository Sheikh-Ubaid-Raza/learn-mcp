export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

export interface AiBindingLike {
  run(
    model: string,
    inputs: { text: string | string[] },
  ): Promise<{ data?: unknown }>;
}

export interface EmbedderOptions {
  ai?: AiBindingLike;
  mode?: string;
}

const CONCEPT_CLUSTERS: Array<{ id: number; terms: string[] }> = [
  {
    id: 0,
    terms: [
      "discount",
      "discounts",
      "rebate",
      "markdown",
      "off",
      "percent",
      "percentage",
      "promo",
      "promotion",
      "new",
      "first",
      "customer",
      "customers",
      "cap",
      "maximum",
      "max",
      "limit",
      "approval",
      "manager",
    ],
  },
  {
    id: 1,
    terms: [
      "return",
      "returns",
      "refund",
      "refunds",
      "opened",
      "unopened",
      "sealed",
      "packaging",
      "restocking",
      "fee",
      "defective",
      "damaged",
      "exchange",
      "days",
      "window",
      "receipt",
    ],
  },
  {
    id: 2,
    terms: [
      "credit",
      "net",
      "terms",
      "payment",
      "payments",
      "invoice",
      "invoices",
      "billing",
      "overdue",
      "late",
      "interest",
      "deposit",
      "upfront",
      "po",
      "purchase",
      "order",
    ],
  },
  {
    id: 3,
    terms: [
      "printer",
      "thermal",
      "receipt",
      "pos",
      "checkout",
      "ethernet",
      "usb",
      "paper",
      "roll",
      "rolls",
    ],
  },
  {
    id: 4,
    terms: [
      "scanner",
      "barcode",
      "1d",
      "2d",
      "wireless",
      "handheld",
      "inventory",
      "scan",
    ],
  },
  {
    id: 5,
    terms: [
      "scale",
      "weight",
      "weigh",
      "weighing",
      "parcel",
      "kg",
      "digital",
      "dispatch",
    ],
  },
  {
    id: 6,
    terms: [
      "label",
      "labels",
      "adhesive",
      "sticker",
      "stickers",
      "shipping",
      "box",
      "boxes",
      "corrugated",
      "cardboard",
      "tape",
      "packing",
      "carton",
      "packaging",
    ],
  },
  {
    id: 7,
    terms: [
      "router",
      "wifi",
      "wan",
      "dual-wan",
      "network",
      "networking",
      "failover",
      "4g",
      "internet",
      "online",
    ],
  },
];

function fnv1aHash(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function normalizeVector(vec: number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    normSq += vec[i] * vec[i];
  }
  if (normSq === 0) {
    // Fallback unit basis vector so cosine distance is never NaN
    vec[0] = 1;
    return vec;
  }
  const inv = 1 / Math.sqrt(normSq);
  for (let i = 0; i < vec.length; i++) {
    vec[i] *= inv;
  }
  return vec;
}

/**
 * Validates that every embedding has exactly 1,024 finite numbers.
 * Fails loudly on dimension mismatches so we never insert or query a wrong vector.
 */
export function assertEmbeddingDimensions(
  vectors: unknown,
  expectedCount?: number,
): number[][] {
  if (!Array.isArray(vectors)) {
    throw new Error("Embedding response did not return a vector array.");
  }
  if (expectedCount !== undefined && vectors.length !== expectedCount) {
    throw new Error(
      `Expected ${expectedCount} embedding vector(s), received ${vectors.length}.`,
    );
  }

  return vectors.map((vec, index) => {
    if (!Array.isArray(vec) || vec.length !== EMBEDDING_DIMENSIONS) {
      const actual = Array.isArray(vec) ? vec.length : typeof vec;
      throw new Error(
        `Embedding[${index}] has ${actual} dimensions; expected ${EMBEDDING_DIMENSIONS}.`,
      );
    }
    for (let i = 0; i < vec.length; i++) {
      if (typeof vec[i] !== "number" || !Number.isFinite(vec[i])) {
        throw new Error(
          `Embedding[${index}][${i}] is not a finite number.`,
        );
      }
    }
    return vec as number[];
  });
}

/**
 * Formats a 1,024-dim embedding for pgvector parameter binding (`$1::vector`).
 */
export function formatPgVector(vec: number[]): string {
  assertEmbeddingDimensions([vec], 1);
  return `[${vec.join(",")}]`;
}

/**
 * Deterministic, offline 1,024-dimension embedder for unit tests and CI.
 * Maps domain concept clusters + token hashes into a unit vector so semantic
 * tests and retrieval evals run reliably without network access.
 */
export function embedDeterministic(texts: string[]): number[][] {
  return texts.map((text) => {
    const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    const tokens = text
      .toLowerCase()
      .replace(/[^a-z0-9%]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter((t) => t.length >= 2);

    // Reserve first 64 dimensions for domain concept clusters (weight 3.0)
    // and remaining 960 dimensions for hashed tokens/bigrams (weight 1.0).
    for (const token of tokens) {
      let matchedCluster = false;
      for (const cluster of CONCEPT_CLUSTERS) {
        if (cluster.terms.includes(token)) {
          const base = cluster.id * 4;
          vec[base] += 3.0;
          vec[base + 1] += 2.0;
          matchedCluster = true;
        }
      }
      const tokenWeight = matchedCluster ? 1.0 : 1.2;
      const idx = 64 + (fnv1aHash(token) % (EMBEDDING_DIMENSIONS - 64));
      vec[idx] += tokenWeight;
    }

    for (let i = 0; i + 1 < tokens.length; i++) {
      const bigram = `${tokens[i]}_${tokens[i + 1]}`;
      const idx = 64 + (fnv1aHash(bigram) % (EMBEDDING_DIMENSIONS - 64));
      vec[idx] += 1.5;
    }

    return normalizeVector(vec);
  });
}

export function isTestEmbedderEnabled(modeOverride?: string): boolean {
  const mode =
    modeOverride ??
    (typeof process !== "undefined" ? process.env.EMBEDDER_MODE : undefined);
  if (mode?.trim().toLowerCase() === "test") {
    return true;
  }
  const flag =
    typeof process !== "undefined" ? process.env.USE_TEST_EMBEDDER : undefined;
  return flag === "1" || flag === "true";
}

/**
 * Embeds one or more texts using `@cf/baai/bge-m3` via the Workers AI binding,
 * or the deterministic test embedder when `EMBEDDER_MODE=test` / `USE_TEST_EMBEDDER=1`.
 * Fails loudly unless every vector has 1,024 finite numbers.
 */
export async function embedTexts(
  texts: string[],
  options: EmbedderOptions = {},
): Promise<number[][]> {
  if (texts.length === 0) {
    return [];
  }

  if (isTestEmbedderEnabled(options.mode)) {
    return assertEmbeddingDimensions(embedDeterministic(texts), texts.length);
  }

  if (!options.ai) {
    throw new Error(
      "Missing Workers AI binding (env.AI). Set EMBEDDER_MODE=test in tests or configure bindings.ai() in cloudflare.config.ts.",
    );
  }

  const response = await options.ai.run(EMBEDDING_MODEL, { text: texts });
  return assertEmbeddingDimensions(response?.data, texts.length);
}

export async function embedText(
  text: string,
  options: EmbedderOptions = {},
): Promise<number[]> {
  const [vector] = await embedTexts([text], options);
  return vector;
}

/**
 * REST client for running `scripts/embed.ts` and `scripts/eval-retrieval.ts`
 * locally against Workers AI using WORKERS_AI_API_TOKEN + CLOUDFLARE_ACCOUNT_ID.
 */
export function createWorkersAiRestEmbedder(
  accountId: string,
  apiToken: string,
): AiBindingLike {
  return {
    async run(model: string, inputs: { text: string | string[] }) {
      const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`;
      const res = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(inputs),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => res.statusText);
        throw new Error(
          `Workers AI REST error (${res.status}): ${errText}`,
        );
      }
      const json = (await res.json()) as {
        success?: boolean;
        result?: { data?: unknown };
        errors?: Array<{ message?: string }>;
      };
      if (!json.success || !json.result) {
        const msg = json.errors?.map((e) => e.message).join("; ") || "Unknown error";
        throw new Error(`Workers AI REST call failed: ${msg}`);
      }
      return json.result;
    },
  };
}
