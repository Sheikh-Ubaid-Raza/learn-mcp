function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface CompanyOption {
  orgId: string;
  name: string;
  role: string;
}

export function renderLoginPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in — Stockroom MCP</title>
  <style>
    :root { font-family: system-ui, -apple-system, sans-serif; color: #111827; background: #f8fafc; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 1.5rem; }
    .card { width: 100%; max-width: 400px; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 1.75rem; box-shadow: 0 4px 20px rgba(15, 23, 42, 0.06); }
    h1 { margin: 0 0 0.25rem; font-size: 1.25rem; }
    p.sub { margin: 0 0 1.25rem; color: #475569; font-size: 0.9rem; }
    .tabs { display: flex; gap: 0.5rem; margin-bottom: 1rem; }
    .tab { flex: 1; padding: 0.5rem; border: 1px solid #cbd5e1; border-radius: 8px; background: #f1f5f9; cursor: pointer; font-weight: 600; }
    .tab.active { background: #0f172a; color: #fff; border-color: #0f172a; }
    label { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 0.25rem; }
    input { width: 100%; box-sizing: border-box; padding: 0.6rem 0.75rem; border: 1px solid #cbd5e1; border-radius: 8px; margin-bottom: 0.9rem; font-size: 0.95rem; }
    button[type="submit"] { width: 100%; padding: 0.7rem; border: 0; border-radius: 8px; background: #2563eb; color: #fff; font-weight: 600; font-size: 0.95rem; cursor: pointer; }
    button[type="submit"]:disabled { opacity: 0.6; cursor: wait; }
    .error { color: #b91c1c; background: #fef2f2; border: 1px solid #fecaca; padding: 0.6rem 0.75rem; border-radius: 8px; font-size: 0.85rem; margin-bottom: 1rem; display: none; }
    .hidden { display: none; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Stockroom MCP</h1>
    <p class="sub">Sign in or create an account to connect your AI assistant.</p>

    <div class="tabs">
      <button type="button" id="tab-signin" class="tab active">Sign in</button>
      <button type="button" id="tab-signup" class="tab">Create account</button>
    </div>

    <div id="error" class="error" role="alert"></div>

    <form id="auth-form">
      <div id="name-wrap" class="hidden">
        <label for="name">Full name</label>
        <input id="name" name="name" type="text" autocomplete="name" placeholder="Ali Raza" />
      </div>
      <label for="email">Work email</label>
      <input id="email" name="email" type="email" required autocomplete="email" placeholder="you@company.com" />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required minlength="8" autocomplete="current-password" placeholder="Minimum 8 characters" />
      <button id="submit-btn" type="submit">Sign in</button>
    </form>
  </main>

  <script>
    const params = new URLSearchParams(window.location.search);
    const redirectTarget = params.get("redirect");
    params.delete("redirect");
    const oauthQuery = params.toString() ? "?" + params.toString() : "";
    let mode = "signin";
    const tabSignin = document.getElementById("tab-signin");
    const tabSignup = document.getElementById("tab-signup");
    const nameWrap = document.getElementById("name-wrap");
    const nameInput = document.getElementById("name");
    const submitBtn = document.getElementById("submit-btn");
    const errorBox = document.getElementById("error");
    const form = document.getElementById("auth-form");

    function setMode(next) {
      mode = next;
      const isSignup = mode === "signup";
      tabSignin.classList.toggle("active", !isSignup);
      tabSignup.classList.toggle("active", isSignup);
      nameWrap.classList.toggle("hidden", !isSignup);
      nameInput.required = isSignup;
      submitBtn.textContent = isSignup ? "Create account" : "Sign in";
      errorBox.style.display = "none";
    }

    tabSignin.addEventListener("click", () => setMode("signin"));
    tabSignup.addEventListener("click", () => setMode("signup"));

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errorBox.style.display = "none";
      submitBtn.disabled = true;

      const email = document.getElementById("email").value.trim();
      const password = document.getElementById("password").value;
      const name = nameInput.value.trim();

      try {
        const endpoint = mode === "signup" ? "/api/auth/sign-up/email" : "/api/auth/sign-in/email";
        const payload = mode === "signup" ? { name, email, password } : { email, password };
        const res = await fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "include",
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.message || data.error || "Authentication failed");
        }
        if (redirectTarget && redirectTarget.startsWith("/")) {
          window.location.href = redirectTarget;
        } else {
          window.location.href = oauthQuery ? "/api/auth/oauth2/authorize" + oauthQuery : "/";
        }
      } catch (err) {
        errorBox.textContent = err instanceof Error ? err.message : "Authentication failed";
        errorBox.style.display = "block";
        submitBtn.disabled = false;
      }
    });
  </script>
</body>
</html>`;
}

export function renderConsentPage(
  params: URLSearchParams,
  companies: CompanyOption[] = [],
  activeOrgId?: string | null,
): string {
  const clientId = escapeHtml(params.get("client_id") ?? "MCP Client");
  const scopeRaw = params.get("scope") ?? "openid profile email";
  const scopes = scopeRaw
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const scopeListHtml = scopes
    .map((s) => `<li><code>${escapeHtml(s)}</code></li>`)
    .join("");

  const selectedOrg =
    (activeOrgId && companies.some((c) => c.orgId === activeOrgId)
      ? activeOrgId
      : companies[0]?.orgId) ?? "";

  const companyPickerHtml =
    companies.length > 0
      ? `<div class="company-box">
           <p><strong>Company for this connection:</strong></p>
           ${companies
             .map((c) => {
               const checked = c.orgId === selectedOrg ? "checked" : "";
               return `<label class="company-option">
                 <input type="radio" name="orgId" value="${escapeHtml(c.orgId)}" ${checked} />
                 <span><strong>${escapeHtml(c.name)}</strong> <small>(${escapeHtml(c.role)})</small></span>
               </label>`;
             })
             .join("")}
         </div>`
      : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Authorize Access — Stockroom MCP</title>
  <style>
    :root { font-family: system-ui, -apple-system, sans-serif; color: #111827; background: #f8fafc; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 1.5rem; }
    .card { width: 100%; max-width: 440px; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 1.75rem; box-shadow: 0 4px 20px rgba(15, 23, 42, 0.06); }
    h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
    p { color: #475569; font-size: 0.92rem; line-height: 1.45; }
    .client { background: #f1f5f9; border-radius: 8px; padding: 0.65rem 0.8rem; font-size: 0.85rem; word-break: break-all; margin: 0.75rem 0; }
    .company-box { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 0.75rem; margin: 0.9rem 0; }
    .company-box p { margin: 0 0 0.5rem; color: #0f172a; font-size: 0.88rem; }
    .company-option { display: flex; align-items: center; gap: 0.5rem; padding: 0.35rem 0; font-size: 0.9rem; cursor: pointer; }
    .company-option small { color: #64748b; }
    ul { margin: 0.5rem 0 1.25rem; padding-left: 1.25rem; color: #334155; font-size: 0.9rem; }
    .actions { display: flex; gap: 0.75rem; }
    button { flex: 1; padding: 0.7rem; border-radius: 8px; font-weight: 600; font-size: 0.95rem; cursor: pointer; border: 1px solid transparent; }
    #allow { background: #2563eb; color: #fff; }
    #deny { background: #fff; color: #334155; border-color: #cbd5e1; }
    .error { color: #b91c1c; background: #fef2f2; border: 1px solid #fecaca; padding: 0.6rem 0.75rem; border-radius: 8px; font-size: 0.85rem; margin-bottom: 1rem; display: none; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Authorize Stockroom MCP</h1>
    <p>An application is requesting access to your Stockroom sales workspace:</p>
    <div class="client"><strong>Client:</strong> ${clientId}</div>
    ${companyPickerHtml}
    <p><strong>Requested permissions:</strong></p>
    <ul>${scopeListHtml}</ul>
    <div id="error" class="error" role="alert"></div>
    <div class="actions">
      <button id="deny" type="button">Deny</button>
      <button id="allow" type="button">Allow</button>
    </div>
  </main>

  <script>
    const errorBox = document.getElementById("error");
    async function submitConsent(accept) {
      errorBox.style.display = "none";
      try {
        if (accept) {
          const picked = document.querySelector('input[name="orgId"]:checked');
          if (picked && picked.value) {
            const selectRes = await fetch("/api/company/select", {
              method: "POST",
              headers: { "content-type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ orgId: picked.value }),
            });
            const selectData = await selectRes.json().catch(() => ({}));
            if (!selectRes.ok) {
              throw new Error(selectData.error || "Could not select company");
            }
          }
        }

        const res = await fetch("/api/auth/oauth2/consent", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            accept,
            oauth_query: window.location.search.slice(1),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.message || data.error || "Consent request failed");
        }
        const target = data.redirectURI || data.url || "/";
        window.location.href = target;
      } catch (err) {
        errorBox.textContent = err instanceof Error ? err.message : "Consent request failed";
        errorBox.style.display = "block";
      }
    }
    document.getElementById("allow").addEventListener("click", () => submitConsent(true));
    document.getElementById("deny").addEventListener("click", () => submitConsent(false));
  </script>
</body>
</html>`;
}

export function renderInvitationPage(opts: {
  invitationId: string;
  orgName?: string;
  invitedEmail?: string;
  role?: string;
  status?: string;
  signedInEmail?: string | null;
  errorMessage?: string;
}): string {
  const loginHref = `/login?redirect=${encodeURIComponent(`/invitations/accept?id=${opts.invitationId}`)}`;

  let bodyHtml = "";
  if (opts.errorMessage) {
    bodyHtml = `<div class="error" style="display:block">${escapeHtml(opts.errorMessage)}</div>`;
  } else if (!opts.signedInEmail) {
    bodyHtml = `
      <p>You have been invited to join <strong>${escapeHtml(opts.orgName ?? "a company")}</strong> as <code>${escapeHtml(opts.role ?? "member")}</code>.</p>
      <p>Sign in with <strong>${escapeHtml(opts.invitedEmail ?? "")}</strong> to accept this invitation.</p>
      <a class="btn" href="${escapeHtml(loginHref)}">Sign in to accept</a>`;
  } else if (
    opts.invitedEmail &&
    opts.signedInEmail.toLowerCase() !== opts.invitedEmail.toLowerCase()
  ) {
    bodyHtml = `
      <div class="error" style="display:block">
        You are signed in as <strong>${escapeHtml(opts.signedInEmail)}</strong>, but this invitation is for
        <strong>${escapeHtml(opts.invitedEmail)}</strong>. Sign in with the invited email address to accept.
      </div>
      <a class="btn" href="${escapeHtml(loginHref)}">Switch account</a>`;
  } else if (opts.status && opts.status !== "pending") {
    bodyHtml = `<p>This invitation is already <strong>${escapeHtml(opts.status)}</strong>.</p>`;
  } else {
    bodyHtml = `
      <p>You have been invited to join <strong>${escapeHtml(opts.orgName ?? "this company")}</strong> as <code>${escapeHtml(opts.role ?? "member")}</code>.</p>
      <p>Signed in as <strong>${escapeHtml(opts.signedInEmail)}</strong>.</p>
      <div id="error" class="error"></div>
      <div id="success" class="success"></div>
      <button id="accept-btn" type="button">Accept invitation</button>
      <script>
        const btn = document.getElementById("accept-btn");
        const errBox = document.getElementById("error");
        const okBox = document.getElementById("success");
        btn.addEventListener("click", async () => {
          errBox.style.display = "none";
          btn.disabled = true;
          try {
            const res = await fetch("/invitations/accept", {
              method: "POST",
              headers: { "content-type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ invitationId: ${JSON.stringify(opts.invitationId)} }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || "Could not accept invitation");
            okBox.textContent = data.message || "Invitation accepted! Reconnect your MCP client to use this company.";
            okBox.style.display = "block";
            btn.style.display = "none";
          } catch (err) {
            errBox.textContent = err instanceof Error ? err.message : "Could not accept invitation";
            errBox.style.display = "block";
            btn.disabled = false;
          }
        });
      </script>`;
  }

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Company Invitation — Stockroom MCP</title>
  <style>
    :root { font-family: system-ui, -apple-system, sans-serif; color: #111827; background: #f8fafc; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 1.5rem; }
    .card { width: 100%; max-width: 440px; background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; padding: 1.75rem; box-shadow: 0 4px 20px rgba(15, 23, 42, 0.06); }
    h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
    p { color: #475569; font-size: 0.92rem; line-height: 1.45; }
    button, .btn { display: inline-block; text-align: center; text-decoration: none; width: 100%; box-sizing: border-box; padding: 0.7rem; border: 0; border-radius: 8px; background: #2563eb; color: #fff; font-weight: 600; font-size: 0.95rem; cursor: pointer; }
    .error { color: #b91c1c; background: #fef2f2; border: 1px solid #fecaca; padding: 0.6rem 0.75rem; border-radius: 8px; font-size: 0.85rem; margin-bottom: 1rem; display: none; }
    .success { color: #166534; background: #f0fdf4; border: 1px solid #bbf7d0; padding: 0.6rem 0.75rem; border-radius: 8px; font-size: 0.85rem; margin-bottom: 1rem; display: none; }
  </style>
</head>
<body>
  <main class="card">
    <h1>Stockroom Company Invitation</h1>
    ${bodyHtml}
  </main>
</body>
</html>`;
}
