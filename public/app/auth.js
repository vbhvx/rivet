import { api, ApiError, busy, errBox, field, go, h, input, loadUser, route, setToken, showErr, state, toast } from "./core.js";

let pendingMfa = null;

function authPage(title, ...kids) {
  return h("div", { class: "authwrap" },
    h("main", { id: "main", class: "authbox" },
      h("a", { class: "brand", href: "/" }, h("span", { class: "brand-mark" }), "Rivet"),
      h("div", { class: "card stack" }, h("h1", {}, title), ...kids),
      state.devMail && h("p", { class: "note", style: "text-align:center;margin-top:12px" }, "Dev mode: ", h("a", { href: "#/devmail" }, "open the dev inbox"), " to read verification and one-time-code emails.")));
}

async function finish(result) {
  if (result.mfa_required) { pendingMfa = result; return go("#/mfa"); }
  setToken(result.token);
  await loadUser();
  const next = sessionStorage.getItem("rivet_next");
  sessionStorage.removeItem("rivet_next");
  go(next || (state.user.onboarded ? "#/dashboard" : "#/onboarding"));
}

async function providerButtons(box) {
  try {
    const { providers } = await api("/auth/oauth/providers", { auth: false });
    const on = providers.filter((p) => p.enabled);
    if (!on.length) return;
    box.append(h("div", { class: "sep" }, "or"), ...on.map((p) => h("a", { class: "btn btn-block", href: `/api/auth/oauth/${p.id}/start` }, `Continue with ${p.name}`)));
  } catch { /* providers are optional */ }
}

route("/login", (el) => {
  const err = errBox();
  const email = input({ type: "email", autocomplete: "username", required: true });
  const pw = input({ type: "password", autocomplete: "current-password", required: true });
  const btn = h("button", { class: "btn btn-primary btn-block", type: "submit" }, "Log in");
  const reactivate = h("div", { hidden: true, class: "alert info" }, "This account is deactivated. ",
    h("button", { class: "btn btn-sm", type: "button", onclick: async () => {
      try { await finish(await api("/auth/reactivate", { method: "POST", auth: false, body: { email: email.value, password: pw.value } })); toast("Account reactivated"); } catch (e) { showErr(err, e); }
    } }, "Reactivate and log in"));
  const form = h("form", { class: "stack", onsubmit: busy(btn, async () => {
    err.hidden = true; reactivate.hidden = true;
    try { await finish(await api("/auth/login", { method: "POST", auth: false, body: { email: email.value, password: pw.value } })); }
    catch (e) { if (e instanceof ApiError && e.code === "deactivated") reactivate.hidden = false; else showErr(err, e); }
  }) }, field("Email", email), field("Password", pw), err, reactivate, btn);
  const oauth = h("div", { class: "stack" });
  el.replaceChildren(authPage("Log in to Rivet", form, oauth,
    h("div", { class: "row between" }, h("a", { href: "#/forgot" }, "Forgot password?"), h("span", {}, "New here? ", h("a", { href: "#/signup" }, "Sign up")))));
  providerButtons(oauth);
}, { auth: false });

route("/signup", (el, { query }) => {
  const err = errBox();
  const name = input({ autocomplete: "name" });
  const email = input({ type: "email", autocomplete: "username", required: true });
  const pw = input({ type: "password", autocomplete: "new-password", required: true, minlength: 8 });
  const btn = h("button", { class: "btn btn-primary btn-block", type: "submit" }, "Create account");
  const form = h("form", { class: "stack", onsubmit: busy(btn, async () => {
    err.hidden = true;
    try {
      const r = await api("/auth/register", { method: "POST", auth: false, body: { email: email.value, password: pw.value, name: name.value || undefined } });
      if (query.plan) sessionStorage.setItem("rivet_next", "#/onboarding");
      await finish(r);
    } catch (e) { showErr(err, e); }
  }) }, field("Name", name), field("Work email", email), field("Password", pw, "At least 8 characters."), err, btn);
  const oauth = h("div", { class: "stack" });
  el.replaceChildren(authPage("Create your account", query.plan && h("p", { class: "alert info" }, `You chose the ${query.plan} plan — you can upgrade from Billing once you're in.`), form, oauth,
    h("p", { class: "note" }, "We'll email you a link to verify your address."),
    h("p", {}, "Already have an account? ", h("a", { href: "#/login" }, "Log in"))));
  providerButtons(oauth);
}, { auth: false });

route("/forgot", (el) => {
  const err = errBox();
  const email = input({ type: "email", required: true, autocomplete: "username" });
  const done = h("div", { class: "alert ok", hidden: true }, "If an account exists for that address, a reset link is on its way.");
  const btn = h("button", { class: "btn btn-primary btn-block", type: "submit" }, "Send reset link");
  el.replaceChildren(authPage("Reset your password",
    h("form", { class: "stack", onsubmit: busy(btn, async () => {
      err.hidden = true;
      try { await api("/auth/forgot-password", { method: "POST", auth: false, body: { email: email.value } }); done.hidden = false; } catch (e) { showErr(err, e); }
    }) }, field("Email", email), err, done, btn),
    h("p", {}, h("a", { href: "#/login" }, "Back to log in"))));
}, { auth: false });

route("/reset", (el, { query }) => {
  const err = errBox();
  const pw = input({ type: "password", required: true, minlength: 8, autocomplete: "new-password" });
  const btn = h("button", { class: "btn btn-primary btn-block", type: "submit" }, "Set new password");
  el.replaceChildren(authPage("Choose a new password",
    h("form", { class: "stack", onsubmit: busy(btn, async () => {
      err.hidden = true;
      try { await api("/auth/reset-password", { method: "POST", auth: false, body: { token: query.token, password: pw.value } }); toast("Password updated — log in with it"); go("#/login"); } catch (e) { showErr(err, e); }
    }) }, field("New password", pw, "Resetting signs you out everywhere."), err, btn)));
}, { auth: false });

route("/verify", async (el, { query }) => {
  const body = h("p", {}, "Verifying…");
  el.replaceChildren(authPage("Email verification", body, h("p", {}, h("a", { href: state.token ? "#/dashboard" : "#/login" }, state.token ? "Continue to dashboard" : "Log in"))));
  try {
    await api("/auth/verify-email", { method: "POST", auth: false, body: { token: query.token } });
    body.className = "alert ok"; body.textContent = "Your email is verified. Thank you!";
    if (state.token) loadUser().catch(() => {});
  } catch (e) { body.className = "alert err"; body.textContent = e.message + ". Request a new link from the banner after logging in."; }
}, { auth: false });

route("/mfa", (el) => {
  if (!pendingMfa) return go("#/login");
  const { mfa_token, method } = pendingMfa;
  const err = errBox();
  const code = input({ inputmode: "text", autocomplete: "one-time-code", required: true, maxlength: 20 });
  const btn = h("button", { class: "btn btn-primary btn-block", type: "submit" }, "Verify");
  el.replaceChildren(authPage("Two-step verification",
    h("p", { class: "muted" }, method === "email" ? "We emailed you a 6-digit code." : "Enter the 6-digit code from your authenticator app, or a recovery code."),
    h("form", { class: "stack", onsubmit: busy(btn, async () => {
      err.hidden = true;
      try { const r = await api("/auth/mfa/verify", { method: "POST", auth: false, body: { mfa_token, code: code.value } }); pendingMfa = null; await finish(r); }
      catch (e) { showErr(err, e); if (e.status === 401 && /expired/i.test(e.message)) go("#/login"); }
    }) }, field("Code", code), err, btn),
    method === "email" && h("button", { class: "btn btn-sm", onclick: async () => { await api("/auth/mfa/email/resend", { method: "POST", auth: false, body: { mfa_token } }); toast("Code sent"); } }, "Resend code"),
    h("p", {}, h("a", { href: "#/login" }, "Cancel"))));
}, { auth: false });

route("/oauth", async (el, { query }) => {
  if (query.error) { el.replaceChildren(authPage("Sign-in failed", h("p", { class: "alert err" }, query.error), h("a", { href: "#/login" }, "Back to log in"))); return; }
  history.replaceState(null, "", location.pathname + "#/oauth"); // drop the token from the address bar
  try { await finish(query.mfa_token ? { mfa_required: true, mfa_token: query.mfa_token, method: query.method } : { token: query.token }); }
  catch (e) { el.replaceChildren(authPage("Sign-in failed", h("p", { class: "alert err" }, e.message))); }
}, { auth: false });

route("/devmail", async (el) => {
  const list = h("div", { class: "stack" });
  const email = input({ type: "email", placeholder: "filter by recipient (optional)", value: state.user?.email ?? "" });
  const load = async () => {
    list.textContent = "";
    try {
      const { messages } = await api("/dev/outbox?to=" + encodeURIComponent(email.value.toLowerCase()), { auth: false });
      if (!messages.length) list.append(h("p", { class: "empty" }, "No emails captured yet."));
      for (const m of messages) list.append(h("div", { class: "card" }, h("b", {}, m.subject), h("div", { class: "note" }, `To ${m.to} · ${m.at}`),
        h("pre", { style: "white-space:pre-wrap;margin-top:8px" }, m.text)));
    } catch { list.append(h("p", { class: "alert err" }, "The dev inbox is only available when NODE_ENV is not production.")); }
  };
  el.replaceChildren(authPage("Dev inbox", h("p", { class: "note" }, "Emails are logged to the server console and kept here (non-production only). Wire a real provider in src/lib/mailer.ts."),
    h("div", { class: "row" }, h("div", { class: "grow" }, email), h("button", { class: "btn", onclick: load }, "Refresh")), list, h("a", { href: "#/login" }, "Back")));
  load();
}, { auth: false });
