import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-fetch";

export interface AuthEnv {
  DB: D1Database;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
}

function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.replace(/\/+$/, "");
}

export async function resolveUserOrgId(
  db: D1Database,
  userId: string,
): Promise<string | null> {
  const activeSession = await db
    .prepare(
      `SELECT s.activeOrganizationId AS activeOrganizationId
       FROM session s
       JOIN member m
         ON m.organizationId = s.activeOrganizationId
        AND m.userId = s.userId
       WHERE s.userId = ? AND s.activeOrganizationId IS NOT NULL
       ORDER BY s.updatedAt DESC, s.createdAt DESC
       LIMIT 1`,
    )
    .bind(userId)
    .first<{ activeOrganizationId: string }>();

  if (activeSession?.activeOrganizationId) {
    return activeSession.activeOrganizationId;
  }

  const membership = await db
    .prepare(
      `SELECT organizationId FROM member
       WHERE userId = ?
       ORDER BY createdAt ASC LIMIT 1`,
    )
    .bind(userId)
    .first<{ organizationId: string }>();

  return membership?.organizationId ?? null;
}

export function createAuth(envArg: AuthEnv) {
  const baseURL = normalizeBaseUrl(envArg.BETTER_AUTH_URL);
  const resource = `${baseURL}/mcp`;

  return betterAuth({
    database: envArg.DB,
    secret: envArg.BETTER_AUTH_SECRET,
    baseURL,
    emailAndPassword: {
      enabled: true,
    },
    databaseHooks: {
      user: {
        create: {
          after: async (user) => {
            const existing = await envArg.DB.prepare(
              `SELECT organizationId FROM member WHERE userId = ? LIMIT 1`,
            )
              .bind(user.id)
              .first<{ organizationId: string }>();

            if (existing) {
              return;
            }

            const orgId = `org_${crypto.randomUUID().slice(0, 12)}`;
            const memberId = `mem_${crypto.randomUUID().slice(0, 12)}`;
            const now = Date.now();
            const displayName = (user.name || user.email || "Personal").trim();
            const orgName = `${displayName}'s Company`;
            const slug = `company-${user.id.slice(0, 8)}-${crypto.randomUUID().slice(0, 4)}`;

            await envArg.DB.batch([
              envArg.DB.prepare(
                `INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)`,
              ).bind(orgId, orgName, slug, now),
              envArg.DB.prepare(
                `INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)`,
              ).bind(memberId, orgId, user.id, "admin", now),
              envArg.DB.prepare(
                `INSERT OR IGNORE INTO tenants (org_id, tier, database_binding, created_at) VALUES (?, 'shared', 'HYPERDRIVE', ?)`,
              ).bind(orgId, now),
            ]);
          },
        },
      },
      session: {
        create: {
          before: async (session) => {
            const existingOrgId = (
              session as { activeOrganizationId?: string | null }
            ).activeOrganizationId;
            if (existingOrgId) {
              return { data: session };
            }

            const orgId = await resolveUserOrgId(envArg.DB, session.userId);
            if (!orgId) {
              return { data: session };
            }

            return {
              data: {
                ...session,
                activeOrganizationId: orgId,
              },
            };
          },
        },
      },
    },
    plugins: [
      // Required for JWKS and JWT access token signing
      jwt(),
      // Companies (tenants), members, and roles (member | admin | owner)
      organization(),
      // OAuth 2.1 authorization server + RFC 9728 protected resource metadata for MCP
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource,
        scopes: ["openid", "profile", "email", "offline_access", "stockroom:read", "stockroom:write", "stockroom:admin"],
        // Keep Dynamic Client Registration as the spec fallback for older clients
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        customAccessTokenClaims: async ({ user }) => {
          if (!user?.id) {
            return {};
          }
          const orgId = await resolveUserOrgId(envArg.DB, user.id);
          return orgId ? { org_id: orgId } : {};
        },
      }),
      // Preferred client registration per MCP 2026-07-28: Client ID Metadata Documents
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });
}

export type AppAuth = ReturnType<typeof createAuth>;
