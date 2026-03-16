// Shared helpers: DOM builder, API client, router registry, toasts, formatting.
export const state = { token: null, user: null, locale: undefined, timeZone: undefined, unread: 0, devMail: false };

try { state.token = localStorage.getItem("rivet_token"); } catch { /* storage unavailable */ }
export function setToken(t) {
  state.token = t;
  try { t ? localStorage.setItem("rivet_token", t) : localStorage.removeItem("rivet_token"); } catch { /* ignore */ }
}

/** Tiny hyperscript. Strings become text nodes, so API data can never inject markup. */
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (k === "value" || k === "checked" || k === "disabled" || k === "hidden") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(String(k)));
  return el;
}
export const clear = (el) => { el.textContent = ""; return el; };

export class ApiError extends Error {
  constructor(status, body) { super(body?.error || `Request failed (${status})`); this.status = status; this.code = body?.code; this.body = body; }
}

export async function api(path, { method = "GET", body, auth = true, raw = false } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (auth && state.token) headers.authorization = "Bearer " + state.token;
  const res = await fetch("/api" + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (raw && res.ok) return res;
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && auth && state.token) { setToken(null); state.user = null; location.hash = "#/login"; }
    throw new ApiError(res.status, data);
  }
  return data;
}

export function toast(msg, kind = "") {
  const t = h("div", { class: "toast " + kind, role: kind === "err" ? "alert" : "status" }, msg);
  document.getElementById("toasts").append(t);
  setTimeout(() => t.remove(), kind === "err" ? 6000 : 3500);
}

// ---- formatting (honours the user's locale/timezone settings) ----
const parse = (s) => new Date(String(s).includes("T") ? s : String(s).replace(" ", "T") + "Z");
export function fmtDate(s, withTime = true) {
  if (!s) return "—";
  try {
    return new Intl.DateTimeFormat(state.locale, { timeZone: state.timeZone, dateStyle: "medium", ...(withTime && { timeStyle: "short" }) }).format(parse(s));
  } catch { return parse(s).toLocaleString(); }
}
export function ago(s) {
  const sec = Math.max(0, (Date.now() - parse(s).getTime()) / 1000);
  if (sec < 60) return "just now";
  if (sec < 3600) return Math.floor(sec / 60) + "m ago";
  if (sec < 86400) return Math.floor(sec / 3600) + "h ago";
  return Math.floor(sec / 86400) + "d ago";
}
export const money = (cents) => new Intl.NumberFormat(state.locale, { style: "currency", currency: "USD" }).format(cents / 100);
export const bytes = (n) => n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : n < 1073741824 ? (n / 1048576).toFixed(1) + " MB" : (n / 1073741824).toFixed(1) + " GB";
export const num = (n) => new Intl.NumberFormat(state.locale).format(n ?? 0);

// ---- routing registry ----
export const routes = [];
/** route("/projects/:id", handler, { auth: true|false, nav: "projects" }) */
export function route(pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp("^" + pattern.replace(/:([a-z]+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "/?$");
  routes.push({ re, keys, handler, ...opts });
}
export function parseHash() {
  const raw = location.hash.slice(1) || "/";
  const [path, qs = ""] = raw.split("?");
  return { path, query: Object.fromEntries(new URLSearchParams(qs)) };
}
export const go = (hash) => { if (location.hash === hash) window.dispatchEvent(new HashChangeEvent("hashchange")); else location.hash = hash; };

// ---- shared widgets ----
export function field(label, input, hint) {
  const id = "f" + Math.random().toString(36).slice(2, 8);
  input.id = id;
  return h("div", { class: "field" }, h("label", { for: id }, label), input, hint && h("div", { class: "hint" }, hint));
}
export const input = (props) => h("input", props);
export function errBox() { return h("div", { class: "alert err", role: "alert", hidden: true }); }
export function showErr(box, e) { box.textContent = e instanceof ApiError && e.body?.issues?.length ? e.body.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : e.message; box.hidden = false; }
export function busy(btn, fn) {
  return async (ev) => {
    ev?.preventDefault?.();
    btn.disabled = true;
    try { await fn(); } finally { btn.disabled = false; }
  };
}
export function bars(data, { valueKey = "requests", errKey, labelKey = "day" }) {
  const max = Math.max(1, ...data.map((d) => d[valueKey]));
  const wrap = h("div", { role: "img", "aria-label": data.map((d) => `${d[labelKey]}: ${d[valueKey]}`).join(", ") });
  const box = h("div", { class: "bars" });
  for (const d of data) {
    const b = h("div", { class: "b", title: `${d[labelKey]}: ${d[valueKey]}${errKey && d[errKey] ? ` (${d[errKey]} errors)` : ""}` });
    b.style.height = Math.max(2, (d[valueKey] / max) * 100) + "%";
    box.append(b);
  }
  wrap.append(box, h("div", { class: "bars-x" }, h("span", {}, data[0]?.[labelKey] ?? ""), h("span", {}, data.at(-1)?.[labelKey] ?? "")));
  return wrap;
}
export function meter(used, limit) {
  const m = h("div", { class: "meter" + (used >= limit ? " full" : ""), role: "progressbar", "aria-valuenow": used, "aria-valuemax": limit }, h("i"));
  m.firstChild.style.width = Math.min(100, (used / Math.max(1, limit)) * 100) + "%";
  return m;
}
export function confirmTyped(message) { return window.confirm(message); }
export function download(blob, filename) {
  const a = h("a", { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function applyTheme(theme) {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
}
/** Loads the signed-in user + preferences into `state`. Throws ApiError(401) if the session is dead. */
export async function loadUser() {
  const [me, onb] = await Promise.all([api("/auth/me"), api("/onboarding")]);
  state.user = me.user;
  state.locale = me.user.locale; state.timeZone = me.user.timezone;
  state.prefs = onb.preferences;
  applyTheme(onb.preferences.theme);
  return me.user;
}
