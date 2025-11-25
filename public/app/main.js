import { api, applyTheme, clear, go, h, loadUser, parseHash, routes, setToken, state, toast } from "./core.js";
import "./auth.js";
import "./pages-a.js";
import "./pages-b.js";

const root = document.getElementById("root");
const NAV = [
  ["Workspace", [["#/dashboard", "Dashboard"], ["#/projects", "Projects"], ["#/explore", "Explore"], ["#/products", "Products"], ["#/analytics", "Analytics"], ["#/files", "Files"]]],
  ["Communication", [["#/notifications", "Notifications", "unread"], ["#/inbox", "Messages"], ["#/help", "Help & support"]]],
  ["Account", [["#/profile", "Profile"], ["#/settings", "Settings"], ["#/billing", "Billing"], ["#/security", "Security"]]],
];

let shell = null, stream = null;

function buildShell() {
  const side = h("aside", { class: "side", id: "side", "aria-label": "Primary" },
    h("a", { class: "brand", href: "#/dashboard" }, h("span", { class: "brand-mark" }), "Rivet"),
    h("nav", {}, NAV.flatMap(([group, links]) => [h("div", { class: "grp" }, group), ...links.map(([href, label, flag]) =>
      h("a", { href, "data-nav": href.split("?")[0] }, label, flag === "unread" && h("span", { class: "count", id: "unread", hidden: !state.unread }, state.unread)))])));
  const email = h("span", { class: "note", id: "who" }, state.user.email);
  const bell = h("a", { class: "btn btn-sm", href: "#/notifications", "aria-label": "Notifications" }, "Alerts ", h("span", { class: "count", id: "unread2", hidden: !state.unread }, state.unread));
  const top = h("header", { class: "top" },
    h("button", { class: "btn btn-sm menu-btn", "aria-label": "Menu", "aria-controls": "side", onclick: () => side.classList.toggle("open") }, "☰"),
    h("span", { class: "grow" }), h("div", { class: "right" }, bell, email,
      h("button", { class: "btn btn-sm", onclick: logout }, "Log out")));
  const banner = h("div", { id: "banner" });
  const page = h("main", { id: "main", class: "page", tabindex: "-1" });
  const el = h("div", { class: "shell" }, side, h("div", { class: "main-col" }, top, banner, page));
  return { el, side, page, banner };
}

async function logout() {
  try { await api("/auth/logout", { method: "POST" }); } catch { /* session may already be gone */ }
  endSession();
  go("#/login");
}
function endSession() {
  setToken(null); state.user = null; shell = null; stream?.abort(); stream = null; applyTheme("system");
}

function updateBanner() {
  if (!shell) return;
  const u = state.user;
  clear(shell.banner);
  if (u && !u.email_verified) {
    shell.banner.append(h("div", { class: "banner" }, h("span", {}, "Please verify your email address — check your inbox."),
      h("button", { class: "btn btn-sm", onclick: async () => { await api("/auth/resend-verification", { method: "POST" }); toast(state.devMail ? "Sent — open the dev inbox" : "Verification email sent"); } }, "Resend"),
      state.devMail && h("a", { href: "#/devmail" }, "Dev inbox")));
  }
}
function updateUnread() {
  for (const id of ["unread", "unread2"]) { const c = document.getElementById(id); if (c) { c.textContent = state.unread; c.hidden = !state.unread; } }
}
window.addEventListener("rivet:unread", updateUnread);
window.addEventListener("rivet:user", () => { updateBanner(); const w = document.getElementById("who"); if (w && state.user) w.textContent = state.user.email; });

/** Live notifications over SSE (fetch-based so the bearer token stays in a header, not the URL). */
async function startStream() {
  stream?.abort();
  const ctl = (stream = new AbortController());
  try {
    const res = await fetch("/api/notifications/stream", { headers: { authorization: "Bearer " + state.token }, signal: ctl.signal });
    if (!res.ok || !res.body) return;
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const evt = buf.slice(0, i); buf = buf.slice(i + 2);
        const data = /^data: (.*)$/m.exec(evt);
        if (/^event: notification/m.test(evt) && data) {
          const n = JSON.parse(data[1]);
          state.unread++; updateUnread(); toast(n.title);
          if (parseHash().path === "/notifications") route();
        }
      }
    }
  } catch { /* aborted or network drop */ }
  if (!ctl.signal.aborted && state.token) setTimeout(() => state.token && startStream(), 5000);
}

let seq = 0;
async function route() {
  const my = ++seq;
  const { path, query } = parseHash();
  if (path === "/") return go(state.token ? "#/dashboard" : "#/login");
  let match = null, params = {};
  for (const r of routes) { const m = r.re.exec(path); if (m) { match = r; r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1]))); break; } }
  if (!match) return go(state.token ? "#/dashboard" : "#/login");

  if (match.auth === false) {
    if (state.token && !state.user) { try { await loadUser(); } catch { setToken(null); } }
    if (state.token && state.user && ["/login", "/signup"].includes(path)) return go("#/dashboard");
    shell = null;
    return match.handler(root, { params, query });
  }
  if (!state.token) { sessionStorage.setItem("rivet_next", location.hash); return go("#/login"); }
  if (!state.user) {
    try { await loadUser(); } catch { setToken(null); return go("#/login"); }
    if (my !== seq) return;
  }
  if (!state.user.onboarded && path !== "/onboarding") return go("#/onboarding");

  if (!shell || !root.contains(shell.el)) {
    shell = buildShell(); root.replaceChildren(shell.el); updateBanner();
    api("/notifications").then((n) => { state.unread = n.unread; updateUnread(); }).catch(() => {});
    startStream();
  }
  shell.side.classList.remove("open");
  for (const a of shell.side.querySelectorAll("a[data-nav]")) a.toggleAttribute("aria-current", false), a.getAttribute("data-nav") === "#" + path.replace(/^(\/[a-z]+).*$/, "$1") && a.setAttribute("aria-current", "page");
  // Each navigation renders into its own container so a slow, stale handler can't overwrite a newer page.
  const fresh = h("div");
  shell.page.replaceChildren(h("p", { class: "muted" }, "Loading…"));
  try {
    await match.handler(fresh, { params, query });
    if (my !== seq) return;
    shell.page.replaceChildren(fresh);
    shell.page.focus({ preventScroll: true });
    document.title = (fresh.querySelector("h1")?.textContent || "Rivet") + " · Rivet";
    window.scrollTo(0, 0);
  } catch (e) {
    if (my !== seq) return;
    shell.page.replaceChildren(h("div", { class: "alert err", role: "alert" }, e.message || "Something went wrong"), h("p", {}, h("a", { href: "#/dashboard" }, "Back to dashboard")));
  }
}

window.addEventListener("hashchange", route);
// Is the dev inbox available (non-production)? Used only to show helpful links.
fetch("/api/dev/outbox?to=_probe_").then((r) => { state.devMail = r.ok; }).catch(() => {}).finally(route);
