import { ApiError, ago, api, applyTheme, bars, busy, bytes, clear, errBox, field, fmtDate, go, h, input, loadUser, meter, money, num, route, setToken, showErr, state, toast } from "./core.js";
import { page } from "./pages-a.js";

const tabs = (items, current) => h("nav", { class: "tabs", "aria-label": "Section" }, items.map(([href, label]) => h("a", { href, "aria-current": href === current ? "page" : null }, label)));

// ---------------------------------------------------------------- analytics
route("/analytics", async (el, { query }) => {
  const days = Number(query.days) || 14;
  const a = await api("/analytics?days=" + days);
  const kpi = (v, l) => h("div", { class: "kpi" }, h("b", {}, v), h("span", {}, l));
  const errRate = a.api.totals.requests ? ((a.api.totals.errors / a.api.totals.requests) * 100).toFixed(1) + "%" : "—";
  const range = h("select", { "aria-label": "Range", onchange: (e) => go("#/analytics?days=" + e.target.value) }, [7, 14, 30, 90].map((d) => h("option", { value: d, selected: d === days }, `Last ${d} days`)));
  el.replaceChildren(...page("Analytics", "API usage, deployment health and request logs.", h("div", { style: "max-width:200px;margin-bottom:16px" }, range),
    h("div", { class: "kpis" }, kpi(num(a.api.totals.requests), "API requests"), kpi(errRate, "Error rate"), kpi(a.api.totals.avg_ms != null ? a.api.totals.avg_ms + " ms" : "—", "Avg latency"),
      kpi(num(a.deployments.total), "Deployments"), kpi(a.deployments.total ? Math.round((a.deployments.success / a.deployments.total) * 100) + "%" : "—", "Deploy success"), kpi(bytes(a.storage.bytes), "Storage used")),
    h("div", { class: "cols" },
      h("div", { class: "card" }, h("h2", {}, "API requests per day"), a.api.daily.length ? bars(a.api.daily, { errKey: "errors" }) : h("p", { class: "empty" }, "No API traffic yet. Create an API key in Security and call /v1.")),
      h("div", { class: "card" }, h("h2", {}, "Deployments per day"), a.deployments.daily.length ? bars(a.deployments.daily, { valueKey: "total" }) : h("p", { class: "empty" }, "No deployments recorded. Report them from CI — see a project's page."))),
    h("div", { class: "cols" },
      h("div", { class: "card" }, h("h2", {}, "Top endpoints"), a.api.top_endpoints.length ? h("div", { class: "tablewrap" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, ["Endpoint", "Requests", "Errors", "Avg ms"].map((x) => h("th", {}, x)))),
        h("tbody", {}, a.api.top_endpoints.map((e) => h("tr", {}, h("td", { class: "mono" }, e.endpoint), h("td", {}, e.requests), h("td", {}, e.errors), h("td", {}, e.avg_ms ?? "—")))))) : h("p", { class: "empty" }, "—")),
      h("div", { class: "card" }, h("h2", {}, "Performance log"), a.api.recent.length ? h("div", { class: "tablewrap" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, ["When", "Key", "Request", "Status", "ms"].map((x) => h("th", {}, x)))),
        h("tbody", {}, a.api.recent.map((r) => h("tr", {}, h("td", {}, fmtDate(r.created_at)), h("td", {}, r.key_name), h("td", { class: "mono" }, r.endpoint), h("td", {}, h("span", { class: "pill " + (r.status < 400 ? "ok" : "err") }, r.status)), h("td", {}, r.duration_ms ?? "—")))))) : h("p", { class: "empty" }, "—")))));
});

// ---------------------------------------------------------------- notifications
route("/notifications", async (el) => {
  const { notifications, unread } = await api("/notifications");
  state.unread = unread; window.dispatchEvent(new Event("rivet:unread"));
  const markAll = h("button", { class: "btn btn-sm", disabled: !unread, onclick: async () => { await api("/notifications/read", { method: "POST", body: {} }); state.unread = 0; go("#/notifications"); } }, "Mark all read");
  el.replaceChildren(...page("Notifications", unread ? `${unread} unread` : "You're all caught up.", h("div", { style: "margin-bottom:14px" }, markAll),
    h("div", { class: "card" }, notifications.length ? h("ul", { class: "list" }, notifications.map((n) => h("li", {}, h("div", {}, h("div", { class: n.read_at ? "" : "unread" }, n.title), n.body && h("div", { class: "note" }, n.body)),
      h("span", { class: "note", title: fmtDate(n.created_at) }, ago(n.created_at))))) : h("p", { class: "empty" }, "No notifications yet."))));
});

// ---------------------------------------------------------------- inbox
const THREAD_TABS = [["#/inbox", "Inbox"], ["#/help", "Help & support"]];
route("/inbox", async (el) => {
  const { threads } = await api("/inbox/threads");
  const err = errBox(); const subject = input({ required: true, maxlength: 150 }); const body = h("textarea", { rows: 4, required: true, maxlength: 5000 });
  const send = h("button", { class: "btn btn-primary", type: "submit" }, "Send");
  const form = h("form", { class: "card stack", hidden: true, onsubmit: busy(send, async () => { err.hidden = true; try { const r = await api("/inbox/threads", { method: "POST", body: { subject: subject.value, body: body.value } }); go("#/inbox/" + r.id); } catch (e) { showErr(err, e); } }) },
    h("h2", {}, "New conversation"), field("Subject", subject), field("Message", body), err, send);
  el.replaceChildren(...page("Messages", "Support threads and conversations with the Rivet team.", tabs(THREAD_TABS, "#/inbox"),
    h("div", { style: "margin-bottom:14px" }, h("button", { class: "btn btn-primary", onclick: () => { form.hidden = !form.hidden; } }, "New message")), form,
    h("div", { class: "card", style: "margin-top:14px" }, threads.length ? h("ul", { class: "list" }, threads.map((t) => h("li", {}, h("div", { style: "min-width:0" }, h("a", { href: "#/inbox/" + t.id }, h("b", {}, t.subject)), h("div", { class: "note", style: "overflow-wrap:anywhere" }, t.last_message)),
      h("div", { style: "text-align:right;flex:none" }, h("span", { class: "pill " + (t.status === "open" ? "ok" : "mut") }, t.status), h("div", { class: "note" }, ago(t.updated_at)))))) : h("p", { class: "empty" }, "No conversations yet."))));
});

route("/inbox/:id", async (el, { params }) => {
  const { thread, messages } = await api(`/inbox/threads/${params.id}/messages`);
  const log = h("div", { class: "msgs", role: "log" }, messages.map((m) => h("div", { class: "msg " + m.sender }, m.body, h("small", {}, `${m.sender === "user" ? "You" : "Rivet"} · ${fmtDate(m.created_at)}`))));
  const body = h("textarea", { rows: 3, required: true, maxlength: 5000, "aria-label": "Reply" }); const err = errBox(); const send = h("button", { class: "btn btn-primary", type: "submit" }, "Send reply");
  el.replaceChildren(...page(thread.subject, h("span", {}, h("a", { href: "#/inbox" }, "← Messages"), "  ·  ", h("span", { class: "pill " + (thread.status === "open" ? "ok" : "mut") }, thread.status)), log,
    thread.status === "open" ? h("form", { class: "stack", onsubmit: busy(send, async () => { err.hidden = true; try { await api(`/inbox/threads/${params.id}/messages`, { method: "POST", body: { body: body.value } }); go("#/inbox/" + params.id); } catch (e) { showErr(err, e); } }) }, body, err,
      h("div", { class: "row" }, send, h("button", { class: "btn", type: "button", onclick: async () => { await api("/inbox/threads/" + params.id, { method: "PATCH", body: { status: "closed" } }); go("#/inbox/" + params.id); } }, "Close conversation")))
      : h("button", { class: "btn", onclick: async () => { await api("/inbox/threads/" + params.id, { method: "PATCH", body: { status: "open" } }); go("#/inbox/" + params.id); } }, "Reopen")));
});

// ---------------------------------------------------------------- help & support
route("/help", async (el) => {
  const q = input({ type: "search", placeholder: "Search the knowledge base…", "aria-label": "Search articles" });
  const list = h("div", { class: "stack" });
  const load = async () => {
    const { articles } = await api("/support/articles?q=" + encodeURIComponent(q.value));
    list.replaceChildren(...(articles.length ? articles.map((a) => h("details", { class: "card" }, h("summary", {}, h("b", {}, a.title), " ", h("span", { class: "tag" }, a.category)), h("p", { style: "margin-top:10px" }, a.body))) : [h("p", { class: "empty" }, "No articles match. Open a ticket below.")]));
  };
  let t; q.oninput = () => { clearTimeout(t); t = setTimeout(load, 200); };
  const err = errBox(); const subject = input({ required: true, maxlength: 150 }); const body = h("textarea", { rows: 4, required: true, maxlength: 5000 });
  const kind = h("select", {}, h("option", { value: "support" }, "Support ticket"), h("option", { value: "chat" }, "Live chat request"));
  const send = h("button", { class: "btn btn-primary", type: "submit" }, "Submit");
  el.replaceChildren(...page("Help & support", "Search guides or reach out.", tabs(THREAD_TABS, "#/help"), q, h("div", { style: "height:12px" }), list,
    h("form", { class: "card stack", style: "margin-top:20px", onsubmit: busy(send, async () => { err.hidden = true; try { const r = await api("/inbox/threads", { method: "POST", body: { subject: subject.value, body: body.value, kind: kind.value } }); toast("Sent — track it in Messages"); go("#/inbox/" + r.id); } catch (e) { showErr(err, e); } }) },
      h("h2", {}, "Contact support"), h("p", { class: "note" }, "Live chat is not staffed in this deployment: chat requests are saved to your inbox and answered by email."),
      field("Type", kind), field("Subject", subject), field("How can we help?", body), err, send)));
  load();
});

// ---------------------------------------------------------------- profile
route("/profile", async (el, { query }) => {
  const [{ user, connected_accounts, plan }, { activity }] = await Promise.all([api("/account"), api("/account/activity?limit=50")]);
  el.replaceChildren(...page("Profile", user.email, tabs([["#/profile", "Profile"], ["#/settings", "Settings"]], "#/profile"),
    h("div", { class: "cols" },
      h("div", { class: "card" }, h("h2", {}, "Personal info"), h("dl", { class: "stack", style: "margin:0" },
        ...[["Name", user.name || "—"], ["Email", user.email + (user.email_verified ? "" : " (unverified)")], ["Plan", plan], ["Member since", fmtDate(user.created_at, false)], ["Two-factor", user.mfa_method ? (user.mfa_method === "totp" ? "Authenticator app" : "Email code") : "Off"]]
          .map(([k, v]) => h("div", {}, h("dt", { class: "note" }, k), h("dd", { style: "margin:0;font-weight:600" }, v)))),
        h("p", { style: "margin-top:14px" }, h("a", { href: "#/settings" }, "Edit in settings →"))),
      h("div", { class: "card" }, h("h2", {}, "Connected accounts"),
        connected_accounts.length ? h("ul", { class: "list" }, connected_accounts.map((c) => h("li", {}, h("span", {}, h("b", {}, c.provider[0].toUpperCase() + c.provider.slice(1)), " · ", c.email), h("span", { class: "note" }, fmtDate(c.created_at, false))))) : h("p", { class: "empty" }, "No connected accounts."),
        h("p", { class: "note" }, "Sign in with Google or GitHub on the login page using the same verified email to link it automatically."))),
    h("div", { class: "card" }, h("h2", {}, "Activity history"),
      activity.length ? h("ul", { class: "list" }, activity.map((a) => h("li", {}, h("span", {}, h("span", { class: "pill mut", style: "margin-right:8px" }, a.type), a.message), h("span", { class: "note" }, fmtDate(a.created_at))))) : h("p", { class: "empty" }, "No activity."))));
});

// ---------------------------------------------------------------- settings (+ lifecycle)
route("/settings", async (el) => {
  const { user } = await api("/account");
  const prefs = (await api("/onboarding")).preferences;
  const err = errBox(); const name = input({ value: user.name ?? "" });
  const locales = [["en", "English"], ["en-GB", "English (UK)"], ["fr-FR", "Français"], ["de-DE", "Deutsch"], ["es-ES", "Español"], ["pt-BR", "Português (Brasil)"], ["ja-JP", "日本語"]];
  const locale = h("select", {}, locales.map(([v, l]) => h("option", { value: v, selected: v === user.locale }, l)));
  const zones = [...new Set([user.timezone, "UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? ["America/New_York", "Europe/London", "Asia/Kolkata"])])];
  const tz = h("select", {}, zones.map((z) => h("option", { value: z, selected: z === user.timezone }, z)));
  const theme = h("select", {}, [["system", "Match my system"], ["light", "Light"], ["dark", "Dark"]].map(([v, l]) => h("option", { value: v, selected: v === prefs.theme }, l)));
  const notif = Object.fromEntries(Object.entries(prefs.notifications).map(([k, v]) => [k, v]));
  const nb = (k, label) => h("label", { class: "row", style: "font-weight:400" }, h("input", { type: "checkbox", style: "width:auto", checked: notif[k], onchange: (e) => { notif[k] = e.target.checked; } }), label);
  const save = h("button", { class: "btn btn-primary", type: "submit" }, "Save settings");
  const ws = (await api("/workspaces")).workspaces;

  // lifecycle
  const delErr = errBox(); const delPw = input({ type: "password", placeholder: user.has_password ? "Your password" : "Type your email to confirm", autocomplete: "current-password" });
  const confirmBody = () => user.has_password ? { password: delPw.value } : { confirm: delPw.value };
  const deact = h("button", { class: "btn" }, "Deactivate account"), del = h("button", { class: "btn btn-danger" }, "Delete account permanently");
  deact.onclick = busy(deact, async () => {
    delErr.hidden = true;
    if (!confirm("Deactivate your account? You'll be signed out everywhere and your API keys stop working until you log in again.")) return;
    try { await api("/account/deactivate", { method: "POST", body: confirmBody() }); setToken(null); state.user = null; toast("Account deactivated. Log in any time to reactivate."); go("#/login"); } catch (e) { showErr(delErr, e); }
  });
  del.onclick = busy(del, async () => {
    delErr.hidden = true;
    if (!confirm("Permanently delete your account, projects, files and API keys? This cannot be undone.")) return;
    try { await api("/account", { method: "DELETE", body: confirmBody() }); setToken(null); state.user = null; toast("Account deleted"); go("#/login"); } catch (e) { showErr(delErr, e); }
  });

  el.replaceChildren(...page("Settings", "Profile, locale and workspace preferences.", tabs([["#/profile", "Profile"], ["#/settings", "Settings"]], "#/settings"),
    h("form", { class: "card stack", style: "max-width:620px", onsubmit: busy(save, async () => {
      err.hidden = true;
      try {
        await api("/account", { method: "PATCH", body: { name: name.value, locale: locale.value, timezone: tz.value } });
        await api("/onboarding", { method: "PUT", body: { preferences: { theme: theme.value, notifications: notif } } });
        applyTheme(theme.value); await loadUser(); window.dispatchEvent(new Event("rivet:user")); toast("Settings saved");
      } catch (e) { showErr(err, e); }
    }) }, h("h2", {}, "General"), field("Display name", name), h("div", { class: "row" }, h("div", { class: "grow" }, field("Language / locale", locale, "Controls date and number formats.")), h("div", { class: "grow" }, field("Time zone", tz))),
      field("Theme", theme), h("div", {}, h("label", {}, "Email notifications"), nb("email", "Account and security alerts"), nb("product", "Product updates"), nb("digest", "Weekly usage digest")), err, save),
    h("div", { class: "card", style: "max-width:620px;margin-top:16px" }, h("h2", {}, "Workspaces"), h("ul", { class: "list" }, ws.map((w) => h("li", {}, h("span", {}, h("b", {}, w.name), h("span", { class: "note" }, ` · ${w.region} · ${w.environment}`)), h("a", { href: "#/projects" }, "Manage")))), h("p", { class: "note" }, "Rename or add workspaces from Projects.")),
    h("div", { class: "card danger stack", style: "max-width:620px;margin-top:16px" }, h("h2", {}, "Deactivate or delete"),
      h("p", { class: "muted" }, h("b", {}, "Deactivate"), " suspends sign-in and API keys but keeps all your data; log in again to reactivate. ", h("b", {}, "Delete"), " permanently removes your account and everything in it."),
      field(user.has_password ? "Confirm with your password" : "Confirm your email", delPw), delErr, h("div", { class: "row" }, deact, del))));
});

// ---------------------------------------------------------------- billing
const luhn = (n) => { let s = 0, alt = false; for (let i = n.length - 1; i >= 0; i--) { let d = +n[i]; if (alt) { d *= 2; if (d > 9) d -= 9; } s += d; alt = !alt; } return n.length >= 12 && s % 10 === 0; };
const brandOf = (n) => /^4/.test(n) ? "visa" : /^(5[1-5]|2[2-7])/.test(n) ? "mastercard" : /^3[47]/.test(n) ? "amex" : /^6/.test(n) ? "discover" : "other";
const cap = (s) => s[0].toUpperCase() + s.slice(1);

route("/billing", async (el, { query }) => {
  const tabKey = query.tab === "invoices" ? "invoices" : "plan";
  const [b, inv] = await Promise.all([api("/billing"), api("/billing/invoices")]);
  const sub = b.subscription;
  const act = (fn, msg) => async () => { try { await fn(); if (msg) toast(msg); go("#/billing" + (tabKey === "invoices" ? "?tab=invoices" : "")); } catch (e) { toast(e.message, "err"); if (e.code === "payment_method_required") document.getElementById("card-form")?.scrollIntoView(); } };

  const planCards = h("div", { class: "grid" }, b.plans.map((p) => {
    const cur = p.id === sub.plan;
    return h("div", { class: "card" + (cur ? " featured" : "") }, h("div", { class: "row between" }, h("h3", {}, p.name), cur && h("span", { class: "pill" }, "Current")),
      h("div", { class: "price" }, money(p.price_cents), h("small", {}, "/mo")), h("p", { class: "muted" }, p.tagline), h("ul", { class: "check" }, p.features.map((f) => h("li", {}, f))),
      cur ? (sub.cancel_at_period_end && p.id !== "free" ? h("button", { class: "btn btn-sm", onclick: act(() => api("/billing/subscription/resume", { method: "POST" }), "Subscription resumed") }, "Resume") : h("button", { class: "btn btn-sm", disabled: true }, "Current plan"))
        : h("button", { class: "btn btn-sm btn-primary", onclick: act(() => api("/billing/subscription", { method: "POST", body: { plan: p.id } }), p.id === "free" ? "Downgrade scheduled for period end" : `Switched to ${p.name}`) },
          p.id === "free" ? "Downgrade" : ["free", "pro", "team"].indexOf(p.id) > ["free", "pro", "team"].indexOf(sub.plan) ? "Upgrade" : "Downgrade"));
  }));

  // card form: tokenised in the browser — only brand/last4/expiry are ever sent
  const cErr = errBox(); const num_ = input({ inputmode: "numeric", autocomplete: "cc-number", placeholder: "4242 4242 4242 4242" }); const exp = input({ autocomplete: "cc-exp", placeholder: "MM / YY" });
  const addBtn = h("button", { class: "btn btn-primary", type: "submit" }, "Add card");
  const cardForm = h("form", { id: "card-form", class: "stack", onsubmit: busy(addBtn, async () => {
    cErr.hidden = true;
    const n = num_.value.replace(/\D/g, ""); const m = exp.value.match(/^\s*(\d{1,2})\s*\/\s*(\d{2}|\d{4})\s*$/);
    try {
      if (!luhn(n)) throw new Error("That card number looks invalid");
      if (!m) throw new Error("Enter expiry as MM/YY");
      await api("/billing/payment-methods", { method: "POST", body: { brand: brandOf(n), last4: n.slice(-4), exp_month: +m[1], exp_year: m[2].length === 2 ? 2000 + +m[2] : +m[2] } });
      toast("Card added"); go("#/billing");
    } catch (e) { showErr(cErr, e); }
  }) }, h("div", { class: "row" }, h("div", { class: "grow" }, field("Card number", num_)), h("div", { class: "grow" }, field("Expiry", exp))), cErr,
    h("p", { class: "note" }, "Demo billing: no charges are made. Use any Luhn-valid test number such as 4242 4242 4242 4242. Only the brand, last 4 digits and expiry are sent to the server."), addBtn);

  const cards = h("div", { class: "card" }, h("h2", {}, "Payment methods"), b.payment_methods.length ? h("ul", { class: "list" }, b.payment_methods.map((c) => h("li", {}, h("span", {}, h("b", {}, cap(c.brand)), ` •••• ${c.last4} · ${String(c.exp_month).padStart(2, "0")}/${c.exp_year}`, c.is_default ? h("span", { class: "pill", style: "margin-left:8px" }, "Default") : null),
    h("span", { class: "row" }, !c.is_default && h("button", { class: "btn btn-sm", onclick: act(() => api(`/billing/payment-methods/${c.id}/default`, { method: "POST" })) }, "Make default"),
      h("button", { class: "btn btn-sm", onclick: act(() => api("/billing/payment-methods/" + c.id, { method: "DELETE" }), "Card removed") }, "Remove"))))) : h("p", { class: "empty" }, "No payment method on file."), cardForm);

  const invoices = h("div", { class: "card" }, h("h2", {}, "Invoices & transactions"), inv.invoices.length ? h("div", { class: "tablewrap" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, ["Invoice", "Date", "Description", "Amount", "Status"].map((x) => h("th", {}, x)))),
    h("tbody", {}, inv.invoices.map((i) => h("tr", {}, h("td", { class: "mono" }, i.number), h("td", {}, fmtDate(i.created_at, false)), h("td", {}, i.description), h("td", {}, money(i.amount_cents)), h("td", {}, h("span", { class: "pill ok" }, i.status))))))) : h("p", { class: "empty" }, "No invoices yet."));

  const summary = h("div", { class: "card", style: "margin-bottom:16px" }, h("div", { class: "row between" }, h("div", {}, h("b", {}, `${b.plan.name} plan`), h("div", { class: "note" }, sub.plan === "free" ? "Free forever" : sub.cancel_at_period_end ? `Ends ${fmtDate(sub.current_period_end, false)}` : `Renews ${fmtDate(sub.current_period_end, false)}`)),
    sub.plan !== "free" && !sub.cancel_at_period_end && h("button", { class: "btn btn-sm", onclick: async () => { if (confirm("Cancel at the end of the billing period?")) await act(() => api("/billing/subscription/cancel", { method: "POST" }), "Cancellation scheduled")(); } }, "Cancel subscription")),
    h("div", { class: "cols", style: "margin:14px 0 0" }, ...[["Projects", b.usage.projects, b.plan.limits.projects], ["API keys", b.usage.api_keys, b.plan.limits.api_keys], ["Workspaces", b.usage.workspaces, b.plan.limits.workspaces]]
      .map(([l, u, m]) => h("div", {}, h("div", { class: "row between" }, h("span", {}, l), h("span", { class: "note" }, `${u}/${m}`)), meter(u, m)))));

  el.replaceChildren(...page("Billing", "Plan, payment methods and invoices.", tabs([["#/billing", "Plan & payment"], ["#/billing?tab=invoices", "Invoices"]], tabKey === "plan" ? "#/billing" : "#/billing?tab=invoices"),
    summary, ...(tabKey === "plan" ? [planCards, h("div", { style: "height:16px" }), cards] : [invoices])));
});

// ---------------------------------------------------------------- security
route("/security", async (el) => {
  const [s, { keys }, { daily }] = await Promise.all([api("/security"), api("/keys"), api("/keys/usage/summary")]);
  const reload = () => go("#/security");

  // email verification
  const verify = !s.email_verified && h("div", { class: "alert info row between" }, h("span", {}, "Your email is not verified. Verify it to create API keys and enable email codes."),
    h("button", { class: "btn btn-sm", onclick: async () => { await api("/auth/resend-verification", { method: "POST" }); toast(state.devMail ? "Sent — open the dev inbox" : "Verification email sent"); } }, "Resend email"));

  // 2FA
  const twofa = h("div", { class: "card stack" }, h("h2", {}, "Two-factor authentication"));
  const codesBox = h("div", { hidden: true });
  const showCodes = (codes) => { codesBox.hidden = false; codesBox.replaceChildren(h("div", { class: "alert info" }, h("b", {}, "Save your recovery codes now. "), "Each works once if you lose your device; they won't be shown again."),
    h("div", { class: "secret", style: "margin-top:8px;white-space:pre-line" }, codes.join("\n")), h("button", { class: "btn btn-sm", style: "margin-top:8px", onclick: reload }, "I've saved them")); };
  if (s.mfa_method) {
    const pw = input({ type: "password", placeholder: s.has_password ? "Password" : "Type your email", autocomplete: "current-password" }); const err = errBox();
    twofa.append(h("p", {}, h("span", { class: "pill ok" }, "On"), ` ${s.mfa_method === "totp" ? "Authenticator app" : "Email code"} · ${s.recovery_codes_remaining} recovery codes left`),
      h("div", { class: "row" }, h("div", { class: "grow" }, pw), h("button", { class: "btn btn-danger", onclick: async () => { err.hidden = true; try { await api("/security/mfa/disable", { method: "POST", body: s.has_password ? { password: pw.value } : { confirm: pw.value } }); toast("Two-factor disabled"); reload(); } catch (e) { showErr(err, e); } } }, "Disable")), err);
  } else {
    const area = h("div", { class: "stack" }); const err = errBox();
    twofa.append(h("p", { class: "muted" }, "Add a second step at sign-in."), h("div", { class: "row" },
      h("button", { class: "btn", onclick: async () => {
        err.hidden = true;
        try {
          const r = await api("/security/totp/setup", { method: "POST" });
          const code = input({ inputmode: "numeric", maxlength: 6, placeholder: "6-digit code", autocomplete: "one-time-code" });
          area.replaceChildren(h("p", {}, "Add this key to your authenticator app (Google Authenticator, 1Password, Authy…), then enter the code it shows."), h("div", { class: "secret" }, r.secret),
            h("p", { class: "note" }, "Or open this link on your phone: ", h("a", { href: r.otpauth_uri }, "otpauth link")),
            h("div", { class: "row" }, h("div", { class: "grow" }, code), h("button", { class: "btn btn-primary", onclick: async () => { try { const e = await api("/security/totp/enable", { method: "POST", body: { code: code.value } }); area.replaceChildren(); twofa.querySelector(".row")?.remove(); showCodes(e.recovery_codes); } catch (x) { showErr(err, x); } } }, "Enable")));
        } catch (e) { showErr(err, e); }
      } }, "Authenticator app"),
      h("button", { class: "btn", onclick: async () => {
        err.hidden = true;
        try {
          await api("/security/email-otp/enable", { method: "POST" });
          const code = input({ inputmode: "numeric", maxlength: 6, placeholder: "6-digit code", autocomplete: "one-time-code" });
          area.replaceChildren(h("p", {}, "We emailed you a code.", state.devMail && " (Dev mode: see the dev inbox.)"), h("div", { class: "row" }, h("div", { class: "grow" }, code),
            h("button", { class: "btn btn-primary", onclick: async () => { try { const e = await api("/security/email-otp/confirm", { method: "POST", body: { code: code.value } }); area.replaceChildren(); twofa.querySelector(".row")?.remove(); showCodes(e.recovery_codes); } catch (x) { showErr(err, x); } } }, "Confirm")));
        } catch (e) { showErr(err, e); }
      } }, "Email code")), area, err);
  }
  twofa.append(codesBox);

  // password
  const pErr = errBox(); const cur = input({ type: "password", autocomplete: "current-password" }), nw = input({ type: "password", minlength: 8, autocomplete: "new-password" });
  const pBtn = h("button", { class: "btn", type: "submit" }, s.has_password ? "Change password" : "Set password");
  const pwForm = h("form", { class: "card stack", onsubmit: busy(pBtn, async () => { pErr.hidden = true; try { await api("/security/password", { method: "POST", body: { current_password: cur.value || undefined, new_password: nw.value } }); toast("Password updated. Other sessions were signed out."); reload(); } catch (e) { showErr(pErr, e); } }) },
    h("h2", {}, "Password"), s.has_password && field("Current password", cur), field("New password", nw), pErr, pBtn);

  // sessions
  const sessions = h("div", { class: "card" }, h("div", { class: "row between" }, h("h2", {}, "Active sessions"), s.sessions.length > 1 && h("button", { class: "btn btn-sm", onclick: async () => { await api("/security/sessions", { method: "DELETE" }); toast("Signed out other sessions"); reload(); } }, "Sign out all others")),
    h("ul", { class: "list" }, s.sessions.map((x) => h("li", {}, h("div", { style: "min-width:0" }, h("div", { style: "overflow-wrap:anywhere" }, x.user_agent || "Unknown device", x.current && h("span", { class: "pill", style: "margin-left:8px" }, "This device")), h("div", { class: "note" }, `${x.ip || "unknown IP"} · last active ${ago(x.last_seen_at)} · signed in ${fmtDate(x.created_at)}`)),
      !x.current && h("button", { class: "btn btn-sm", onclick: async () => { await api("/security/sessions/" + x.id, { method: "DELETE" }); reload(); } }, "Revoke")))));

  // API keys
  const kErr = errBox(); const kName = input({ placeholder: "Key name, e.g. production", maxlength: 60 }); const newKey = h("div", { hidden: true });
  const kBtn = h("button", { class: "btn btn-primary", type: "submit" }, "Create key");
  const keyForm = h("form", { class: "row", onsubmit: busy(kBtn, async () => { kErr.hidden = true; try { const k = await api("/keys", { method: "POST", body: { name: kName.value || "default" } });
    newKey.hidden = false; newKey.replaceChildren(h("div", { class: "alert info" }, h("b", {}, "Copy your key now — it won't be shown again.")), h("div", { class: "secret", style: "margin-top:8px" }, k.key)); kName.value = ""; } catch (e) { showErr(kErr, e); } }) }, h("div", { class: "grow" }, kName), kBtn);
  const apiKeys = h("div", { class: "card stack" }, h("h2", {}, "API keys"), h("p", { class: "muted" }, "Send a key as the ", h("code", {}, "x-api-key"), " header to ", h("code", {}, "/v1"), " endpoints."), keyForm, kErr, newKey,
    keys.length ? h("div", { class: "tablewrap" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, ["Name", "Key", "Requests", "Last used", ""].map((x) => h("th", {}, x)))),
      h("tbody", {}, keys.map((k) => h("tr", {}, h("td", {}, k.name), h("td", { class: "mono" }, k.prefix + "…"), h("td", {}, k.requests), h("td", {}, k.last_used_at ? ago(k.last_used_at) : "never"),
        h("td", {}, k.revoked_at ? h("span", { class: "pill mut" }, "revoked") : h("button", { class: "btn btn-sm", onclick: async () => { if (confirm(`Revoke "${k.name}"? Apps using it will stop working.`)) { await api("/keys/" + k.id, { method: "DELETE" }); reload(); } } }, "Revoke"))))))) : h("p", { class: "empty" }, "No keys yet."),
    daily.length ? h("div", {}, h("h3", {}, "Requests (14 days)"), bars(daily, { errKey: "errors" })) : null);

  el.replaceChildren(...page("Security", "Two-factor, sessions, password and API keys.", verify, h("div", { class: "stack" }, twofa, pwForm, sessions, apiKeys)));
});

// ---------------------------------------------------------------- files
route("/files", async (el) => {
  const { files } = await api("/files");
  const fileIn = h("input", { type: "file", "aria-label": "Choose a file" }); const err = errBox();
  const up = h("button", { class: "btn btn-primary", type: "submit" }, "Upload");
  const dl = async (f) => { const res = await fetch(`/api/files/${f.id}/download`, { headers: { authorization: "Bearer " + state.token } }); const blob = await res.blob(); const a = h("a", { href: URL.createObjectURL(blob), download: f.name }); document.body.append(a); a.click(); a.remove(); };
  el.replaceChildren(...page("Files", "Private uploads, limited by your plan's storage.",
    h("form", { class: "card row", onsubmit: busy(up, async () => {
      err.hidden = true; if (!fileIn.files[0]) return;
      const fd = new FormData(); fd.append("file", fileIn.files[0]);
      try { const r = await fetch("/api/files", { method: "POST", headers: { authorization: "Bearer " + state.token }, body: fd }); if (!r.ok) throw new ApiError(r.status, await r.json().catch(() => null)); toast("Uploaded"); go("#/files"); } catch (e) { showErr(err, e); }
    }) }, h("div", { class: "grow" }, fileIn), up), err,
    h("div", { class: "card", style: "margin-top:16px" }, files.length ? h("div", { class: "tablewrap" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, ["Name", "Size", "Uploaded", ""].map((x) => h("th", {}, x)))),
      h("tbody", {}, files.map((f) => h("tr", {}, h("td", {}, f.name), h("td", {}, bytes(f.size)), h("td", {}, fmtDate(f.created_at)), h("td", { class: "row" },
        h("button", { class: "btn btn-sm", onclick: () => dl(f) }, "Download"), h("button", { class: "btn btn-sm", onclick: async () => { if (confirm("Delete " + f.name + "?")) { await api("/files/" + f.id, { method: "DELETE" }); go("#/files"); } } }, "Delete"))))))) : h("p", { class: "empty" }, "No files yet."))));
});
