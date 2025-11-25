import { ApiError, ago, api, applyTheme, bars, busy, bytes, clear, download, errBox, fmtDate, field, go, h, input, meter, money, num, route, showErr, state, toast } from "./core.js";

export const page = (title, sub, ...kids) => [h("h1", {}, title), sub && h("p", { class: "sub" }, sub), ...kids].filter(Boolean);
const REGIONS = [["us-east", "US East"], ["us-west", "US West"], ["eu-west", "EU West"], ["ap-south", "Asia Pacific (Mumbai)"]];
const ENVS = ["development", "staging", "production"];
const select = (opts, value) => h("select", {}, opts.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return h("option", { value: v, selected: v === value }, l); }));

export function checklist(steps) {
  return h("ul", { class: "todo" }, steps.map((s) => h("li", { class: s.done ? "done" : "" },
    h("span", { class: "dot", "aria-hidden": "true" }, s.done ? "✓" : ""),
    h("div", {}, h("b", {}, s.title, s.done && h("span", { class: "sr" }, " (done)")), h("div", { class: "note" }, s.description), !s.done && h("a", { href: s.link }, "Do this →")))));
}

// ---------------------------------------------------------------- onboarding
route("/onboarding", async (el) => {
  let o = await api("/onboarding");
  const cat = await api("/catalog", { auth: false });
  let step = 0;
  const draft = { name: o.profile.name ?? state.user.name ?? "", org: o.profile.org, role: o.profile.role, prefs: structuredClone(o.preferences),
    ws: { name: o.workspace?.name ?? "", region: o.workspace?.region ?? "us-east", environment: o.workspace?.environment ?? "production" } };
  const titles = ["Your profile", "Preferences", "Workspace", "Launch checklist"];

  const render = () => {
    const err = errBox();
    const body = h("div", { class: "stack" });
    const next = h("button", { class: "btn btn-primary", type: "button" }, step === 3 ? "Finish onboarding" : "Continue");
    let save = async () => {};
    if (step === 0) {
      const name = input({ value: draft.name, required: true }), org = input({ value: draft.org }), role = input({ value: draft.role, placeholder: "e.g. Founder, Engineer" });
      body.append(field("Your name", name), field("Organization", org), field("Role", role));
      save = async () => { Object.assign(draft, { name: name.value, org: org.value, role: role.value });
        await api("/onboarding", { method: "PUT", body: { profile: { name: draft.name, org: draft.org, role: draft.role } } }); };
    } else if (step === 1) {
      const chips = h("div", { class: "chips", role: "group", "aria-label": "Tech stack" }, cat.stacks.map((s) => {
        const b = h("button", { type: "button", class: "chip", "aria-pressed": String(draft.prefs.stack.includes(s)), onclick: () => {
          const on = !draft.prefs.stack.includes(s); draft.prefs.stack = on ? [...draft.prefs.stack, s] : draft.prefs.stack.filter((x) => x !== s); b.setAttribute("aria-pressed", String(on)); } }, s);
        return b;
      }));
      const theme = select([["system", "Match my system"], ["light", "Light"], ["dark", "Dark"]], draft.prefs.theme);
      theme.onchange = () => applyTheme(theme.value);
      const cb = (k, label) => h("label", { class: "row", style: "font-weight:400" }, h("input", { type: "checkbox", style: "width:auto", checked: draft.prefs.notifications[k], onchange: (e) => { draft.prefs.notifications[k] = e.target.checked; } }), label);
      body.append(h("div", {}, h("label", {}, "Tech stack"), chips), field("Theme", theme), h("div", {}, h("label", {}, "Email notifications"),
        cb("email", "Account and security alerts"), cb("product", "Product updates"), cb("digest", "Weekly usage digest")));
      save = async () => { draft.prefs.theme = theme.value; await api("/onboarding", { method: "PUT", body: { preferences: draft.prefs } }); state.prefs = draft.prefs; };
    } else if (step === 2) {
      const name = input({ value: draft.ws.name, required: true, placeholder: "e.g. Acme" }), region = select(REGIONS, draft.ws.region), env = select(ENVS, draft.ws.environment);
      body.append(field("Workspace name", name), field("Default region", region), field("Default environment", env, "New projects inherit these defaults."));
      save = async () => { if (!name.value.trim()) throw new Error("Give your workspace a name");
        draft.ws = { name: name.value.trim(), region: region.value, environment: env.value };
        o = await api("/onboarding", { method: "PUT", body: { workspace: draft.ws } }); };
    } else {
      body.append(h("p", { class: "muted" }, "Here's how to launch your first project. These tick off automatically as you go — you can come back from the dashboard any time."), checklist(o.steps));
      save = async () => { await api("/onboarding", { method: "PUT", body: { complete: true } }); state.user.onboarded = true; };
    }
    next.onclick = busy(next, async () => {
      err.hidden = true;
      try { await save(); if (step === 3) { toast("You're all set"); return go("#/dashboard"); } if (step === 2) o = await api("/onboarding"); step++; render(); }
      catch (e) { showErr(err, e); }
    });
    el.replaceChildren(...page("Welcome to Rivet", `Step ${step + 1} of 4 · ${titles[step]}`,
      h("div", { class: "steps", "aria-hidden": "true" }, titles.map((_, i) => h("i", { class: i <= step ? "on" : "" }))),
      h("div", { class: "card stack", style: "max-width:560px" }, body, err,
        h("div", { class: "row between" }, step > 0 ? h("button", { class: "btn", type: "button", onclick: () => { step--; render(); } }, "Back") : h("span"), next))));
  };
  render();
});

// ---------------------------------------------------------------- dashboard
route("/dashboard", async (el) => {
  const [d, onb] = await Promise.all([api("/dashboard"), api("/onboarding")]);
  const pending = onb.steps.filter((s) => !s.done);
  const kpi = (v, l) => h("div", { class: "kpi" }, h("b", {}, v), h("span", {}, l));
  el.replaceChildren(...page(`Welcome back${state.user.name ? ", " + state.user.name.split(" ")[0] : ""}`, `${d.plan.name} plan · ${d.usage.workspaces} workspace${d.usage.workspaces === 1 ? "" : "s"}`,
    h("div", { class: "kpis" }, kpi(num(d.usage.projects), "Active projects"), kpi(num(d.requests_7d), "API requests (7d)"), kpi(num(d.deployments_7d), "Deployments (7d)"),
      kpi(num(d.unread_notifications), "Unread notifications"), kpi(num(d.open_threads), "Open conversations")),
    h("div", { class: "row", style: "margin-bottom:20px" },
      h("a", { class: "btn btn-primary", href: "#/projects?new=1" }, "New project"), h("a", { class: "btn", href: "#/explore" }, "Browse templates"),
      h("a", { class: "btn", href: "#/security" }, "Create API key"), h("a", { class: "btn", href: "#/help" }, "Get help")),
    h("div", { class: "cols" },
      pending.length ? h("div", { class: "card" }, h("h2", {}, `Get started (${onb.steps.length - pending.length}/${onb.steps.length})`), checklist(onb.steps)) : null,
      h("div", { class: "card" }, h("h2", {}, "Plan usage"),
        ...[["Projects", d.usage.projects, d.plan.limits.projects], ["API keys", d.usage.api_keys, d.plan.limits.api_keys], ["Workspaces", d.usage.workspaces, d.plan.limits.workspaces]]
          .map(([l, u, m]) => h("div", { style: "margin-bottom:12px" }, h("div", { class: "row between" }, h("span", {}, l), h("span", { class: "note" }, `${u} / ${m}`)), meter(u, m))),
        h("div", { style: "margin-bottom:8px" }, h("div", { class: "row between" }, h("span", {}, "Storage"), h("span", { class: "note" }, `${bytes(d.usage.storage_bytes)} / ${d.plan.limits.storage_mb} MB`)), meter(d.usage.storage_bytes, d.plan.limits.storage_mb * 1048576)),
        d.plan.id !== "team" && h("a", { href: "#/billing" }, "Upgrade for more →")),
      h("div", { class: "card" }, h("h2", {}, "Recent activity"),
        d.recent_activity.length ? h("ul", { class: "list" }, d.recent_activity.map((a) => h("li", {}, h("span", {}, a.message), h("span", { class: "note" }, ago(a.created_at))))) : h("p", { class: "empty" }, "Nothing yet."),
        h("a", { href: "#/profile" }, "View all activity →")))));
});

// ---------------------------------------------------------------- explore (templates/modules)
route("/explore", async (el) => {
  const cat = await api("/catalog", { auth: false });
  const q = input({ type: "search", placeholder: "Search templates, modules and add-ons…", "aria-label": "Search" });
  const out = h("div", { class: "stack" });
  const draw = () => {
    const t = q.value.toLowerCase().trim();
    const hit = (x) => !t || `${x.name} ${x.description} ${(x.tags || []).join(" ")} ${x.category || ""}`.toLowerCase().includes(t);
    const grid = (items, render) => items.length ? h("div", { class: "grid" }, items.map(render)) : h("p", { class: "empty" }, "No matches.");
    out.replaceChildren(
      h("h2", {}, "Templates"), grid(cat.templates.filter(hit), (x) => h("div", { class: "card" }, h("h3", {}, x.name), h("p", { class: "muted" }, x.description),
        h("p", {}, x.tags.map((g) => h("span", { class: "tag" }, g))), h("p", { class: "note" }, `${x.modules.length} modules`), h("a", { class: "btn btn-sm btn-primary", href: "#/projects?new=1&template=" + x.slug }, "Use template"))),
      h("h2", { style: "margin-top:24px" }, "Core modules"), grid(cat.modules.filter(hit), (x) => h("div", { class: "card" }, h("span", { class: "tag" }, x.category), h("h3", {}, x.name), h("p", { class: "muted" }, x.description))),
      h("h2", { style: "margin-top:24px" }, "Add-ons"), grid(cat.addons.filter(hit), (x) => h("div", { class: "card" }, h("span", { class: "tag" }, x.category), h("h3", {}, x.name), h("p", { class: "muted" }, x.description),
        h("p", { class: "note" }, `Requires ${x.min_plan === "free" ? "any plan" : x.min_plan[0].toUpperCase() + x.min_plan.slice(1)}`), h("a", { class: "btn btn-sm", href: "#/products" }, "Manage in Products"))));
  };
  q.oninput = draw;
  el.replaceChildren(...page("Explore", "Templates, modules and add-ons you can mix into a project.", q, h("div", { style: "height:16px" }), out));
  draw();
});

// ---------------------------------------------------------------- products
route("/products", async (el) => {
  const d = await api("/products");
  const act = (fn) => async () => { try { await fn(); go("#/products"); } catch (e) { toast(e.message, "err"); } };
  el.replaceChildren(...page("Products", `Starter kits and add-ons available on your ${d.plan} plan.`,
    h("h2", {}, "Starter kits"),
    h("div", { class: "grid" }, d.templates.map((t) => h("div", { class: "card" }, h("h3", {}, t.name), h("p", { class: "muted" }, t.description),
      h("p", { class: "note" }, `${t.modules.length} modules · ${t.projects} of your projects`), h("a", { class: "btn btn-sm btn-primary", href: "#/projects?new=1&template=" + t.slug }, "Create project")))),
    h("h2", { style: "margin-top:24px" }, "Add-ons"),
    h("div", { class: "grid" }, d.products.map((p) => h("div", { class: "card" }, h("div", { class: "row between" }, h("span", { class: "tag" }, p.category),
      p.installed ? h("span", { class: "pill ok" }, "Enabled") : p.locked ? h("span", { class: "pill mut" }, `${p.min_plan} plan`) : null),
      h("h3", {}, p.name), h("p", { class: "muted" }, p.description),
      p.installed ? h("button", { class: "btn btn-sm", onclick: act(() => api("/products/" + p.slug, { method: "DELETE" })) }, "Disable")
        : p.locked ? h("a", { class: "btn btn-sm", href: "#/billing" }, "Upgrade to enable")
        : h("button", { class: "btn btn-sm btn-primary", onclick: act(() => api(`/products/${p.slug}/install`, { method: "POST" })) }, "Enable"))))));
});

// ---------------------------------------------------------------- projects & workspaces
route("/projects", async (el, { query }) => {
  const [{ projects }, { workspaces }, cat] = await Promise.all([api("/projects"), api("/workspaces"), api("/catalog", { auth: false })]);
  const refresh = () => go("#/projects");

  const err = errBox();
  const wsSel = select(workspaces.map((w) => [w.id, w.name]), workspaces[0]?.id);
  const name = input({ required: true, placeholder: "Project name" });
  const tpl = select([["", "Blank (choose modules)"], ...cat.templates.map((t) => [t.slug, t.name])], query.template ?? "");
  const mods = new Set();
  const modBox = h("div", { class: "chips" });
  const drawMods = () => modBox.replaceChildren(...cat.modules.map((m) => h("button", { type: "button", class: "chip", "aria-pressed": String(mods.has(m.slug)), title: m.description,
    onclick: () => { mods.has(m.slug) ? mods.delete(m.slug) : mods.add(m.slug); drawMods(); } }, m.name)));
  const applyTpl = () => { mods.clear(); (cat.templates.find((t) => t.slug === tpl.value)?.modules ?? ["auth", "rest-api"]).forEach((m) => mods.add(m)); drawMods(); };
  tpl.onchange = applyTpl; applyTpl();
  const create = h("button", { class: "btn btn-primary", type: "submit" }, "Create project");
  const form = h("form", { class: "card stack", id: "new", onsubmit: busy(create, async () => {
    err.hidden = true;
    try { const r = await api("/projects", { method: "POST", body: { workspace_id: Number(wsSel.value), name: name.value, template_slug: tpl.value || undefined, modules: [...mods] } });
      toast("Project created"); go("#/projects/" + r.project.id); } catch (e) { showErr(err, e); if (e.code === "plan_limit") err.append(" ", h("a", { href: "#/billing" }, "See plans")); }
  }) }, h("h2", {}, "New project"),
    workspaces.length ? h("div", { class: "row" }, h("div", { class: "grow" }, field("Workspace", wsSel)), h("div", { class: "grow" }, field("Name", name)), h("div", { class: "grow" }, field("Template", tpl)))
      : h("p", { class: "alert info" }, "Create a workspace first (below)."),
    h("div", {}, h("label", {}, "Modules"), modBox), err, create);
  form.hidden = !query.new;

  const wsErr = errBox();
  const wsName = input({ placeholder: "New workspace name", "aria-label": "Workspace name" });
  const wsAdd = h("button", { class: "btn", type: "submit" }, "Add workspace");
  el.replaceChildren(...page("Projects", "Organize and configure your SaaS builds.",
    h("div", { class: "row", style: "margin-bottom:16px" }, h("button", { class: "btn btn-primary", onclick: () => { form.hidden = !form.hidden; if (!form.hidden) name.focus(); } }, "New project")), form,
    h("div", { class: "card", style: "margin-top:16px" }, h("h2", {}, "All projects"),
      projects.length ? h("div", { class: "tablewrap" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, ["Name", "Workspace", "Template", "Status", "Deploys", ""].map((x) => h("th", {}, x)))),
        h("tbody", {}, projects.map((p) => h("tr", {}, h("td", {}, h("a", { href: "#/projects/" + p.id }, p.name)), h("td", {}, p.workspace_name), h("td", {}, p.template_slug ?? "custom"),
          h("td", {}, h("span", { class: "pill " + (p.status === "active" ? "ok" : "mut") }, p.status)), h("td", {}, p.deployments), h("td", {}, h("a", { href: "#/projects/" + p.id }, "Open"))))))) : h("p", { class: "empty" }, "No projects yet — create your first one.")),
    h("div", { class: "card", style: "margin-top:16px" }, h("h2", {}, "Workspaces"),
      h("ul", { class: "list" }, workspaces.map((w) => h("li", {}, h("div", {}, h("b", {}, w.name), h("div", { class: "note" }, `${w.region} · ${w.environment} · ${w.projects} project${w.projects === 1 ? "" : "s"}`)),
        h("div", { class: "row" },
          h("button", { class: "btn btn-sm", onclick: async () => { const n = prompt("Rename workspace", w.name); if (n?.trim()) { try { await api("/workspaces/" + w.id, { method: "PATCH", body: { name: n.trim() } }); refresh(); } catch (e) { toast(e.message, "err"); } } } }, "Rename"),
          h("button", { class: "btn btn-sm btn-danger", onclick: async () => { if (confirm(`Delete workspace "${w.name}" and its ${w.projects} project(s)? This cannot be undone.`)) { await api("/workspaces/" + w.id, { method: "DELETE" }); refresh(); } } }, "Delete"))))),
      h("form", { class: "row", onsubmit: busy(wsAdd, async () => { wsErr.hidden = true; try { await api("/workspaces", { method: "POST", body: { name: wsName.value } }); refresh(); } catch (e) { showErr(wsErr, e); } }) },
        h("div", { class: "grow" }, wsName), wsAdd), wsErr)));
  if (query.new) form.scrollIntoView?.({ block: "nearest" });
});

route("/projects/:id", async (el, { params }) => {
  const id = params.id;
  const [{ project: p }, { deployments }, cat] = await Promise.all([api("/projects/" + id), api(`/projects/${id}/deployments`), api("/catalog", { auth: false })]);
  const name = input({ value: p.name }); const mods = new Set(p.modules);
  const modBox = h("div", { class: "chips" });
  const drawMods = () => modBox.replaceChildren(...cat.modules.map((m) => h("button", { type: "button", class: "chip", "aria-pressed": String(mods.has(m.slug)), title: m.description, onclick: () => { mods.has(m.slug) ? mods.delete(m.slug) : mods.add(m.slug); drawMods(); } }, m.name)));
  drawMods();
  const err = errBox();
  const saveBtn = h("button", { class: "btn btn-primary", type: "submit" }, "Save changes");
  const genBtn = h("button", { class: "btn btn-primary" }, "Generate & download kit");
  genBtn.onclick = busy(genBtn, async () => {
    try { const res = await api(`/projects/${id}/generate`, { raw: true }); download(await res.blob(), (res.headers.get("content-disposition")?.match(/filename="(.+)"/) ?? [])[1] || "starter-kit.zip"); toast("Kit downloaded"); }
    catch (e) { toast(e.message, "err"); }
  });
  const env = select(ENVS, "production"), status = select([["success", "Success"], ["failed", "Failed"]], "success"), dur = input({ type: "number", min: 0, placeholder: "ms" }), commit = input({ placeholder: "commit sha (optional)" });
  const depErr = errBox(); const depBtn = h("button", { class: "btn", type: "submit" }, "Record deployment");
  const curl = `curl -X POST ${location.origin}/v1/projects/${id}/deployments \\\n  -H "x-api-key: $RIVET_API_KEY" -H "content-type: application/json" \\\n  -d '{"environment":"production","status":"success","duration_ms":42000,"commit":"'$GITHUB_SHA'"}'`;
  el.replaceChildren(...page(p.name, h("span", {}, h("a", { href: "#/projects" }, "← Projects"), "  ·  ", p.template_slug ? `Template: ${p.template_slug}` : "Custom modules", "  ·  ", h("span", { class: "pill " + (p.status === "active" ? "ok" : "mut") }, p.status)),
    h("div", { class: "cols" },
      h("form", { class: "card stack", onsubmit: busy(saveBtn, async () => { err.hidden = true; try { await api("/projects/" + id, { method: "PATCH", body: { name: name.value, modules: [...mods] } }); toast("Saved"); go("#/projects/" + id); } catch (e) { showErr(err, e); } }) },
        h("h2", {}, "Configuration"), field("Name", name), h("div", {}, h("label", {}, "Modules"), modBox), err,
        h("div", { class: "row" }, saveBtn, h("button", { class: "btn", type: "button", onclick: async () => { try { await api("/projects/" + id, { method: "PATCH", body: { status: p.status === "active" ? "archived" : "active" } }); go("#/projects/" + id); } catch (e) { toast(e.message, "err"); } } }, p.status === "active" ? "Archive" : "Unarchive"),
          h("button", { class: "btn btn-danger", type: "button", onclick: async () => { if (confirm(`Delete "${p.name}"?`)) { await api("/projects/" + id, { method: "DELETE" }); go("#/projects"); } } }, "Delete"))),
      h("div", { class: "card stack" }, h("h2", {}, "Generate"), h("p", { class: "muted" }, "Download a zip with rivet.config.json, package.json, .env.example and the Docker/CI files for the modules you selected. Save your changes first."), genBtn)),
    h("div", { class: "cols" },
      h("div", { class: "card" }, h("h2", {}, "Deployments"),
        deployments.length ? h("div", { class: "tablewrap" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, ["When", "Env", "Status", "Duration", "Commit"].map((x) => h("th", {}, x)))),
          h("tbody", {}, deployments.map((d) => h("tr", {}, h("td", {}, fmtDate(d.created_at)), h("td", {}, d.environment), h("td", {}, h("span", { class: "pill " + (d.status === "success" ? "ok" : "err") }, d.status)),
            h("td", {}, d.duration_ms != null ? (d.duration_ms / 1000).toFixed(1) + "s" : "—"), h("td", { class: "mono" }, d.commit_sha ?? "—")))))) : h("p", { class: "empty" }, "No deployments recorded yet.")),
      h("div", { class: "card stack" }, h("h2", {}, "Record a deployment"),
        h("form", { class: "stack", onsubmit: busy(depBtn, async () => { depErr.hidden = true; try { await api(`/projects/${id}/deployments`, { method: "POST", body: { environment: env.value, status: status.value, duration_ms: dur.value ? Number(dur.value) : undefined, commit: commit.value || undefined } }); toast("Recorded"); go("#/projects/" + id); } catch (e) { showErr(depErr, e); } }) },
          h("div", { class: "row" }, h("div", { class: "grow" }, field("Environment", env)), h("div", { class: "grow" }, field("Status", status))),
          h("div", { class: "row" }, h("div", { class: "grow" }, field("Duration (ms)", dur)), h("div", { class: "grow" }, field("Commit", commit))), depErr, depBtn),
        h("p", { class: "note" }, "From CI, report deployments with an API key:"), h("pre", {}, curl)))));
});
