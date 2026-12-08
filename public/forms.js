/* Telas públicas: login, cadastro, esqueci a senha e redefinição. Validação em tempo real. */
const page = document.body.dataset.page, form = document.getElementById("f"), msg = document.getElementById("msg"), rulesBox = document.getElementById("rules");
const get = (n) => form.elements[n]?.value ?? "";
const RULES = {
  name: (v) => V.name(v), email: (v) => V.email(v),
  password: (v) => (page === "login" ? (v ? "" : "Informe a senha.") : V.password(v)),
  confirm: (v) => (v === get("password") ? "" : "As senhas não conferem."),
  role: () => (get("role") ? "" : "Escolha Mestre ou Jogador."),
};
const names = [...new Set([...form.elements].map((e) => e.name).filter((n) => n in RULES))];

function show(name, text) {
  const p = form.querySelector(`[data-for="${name}"]`), el = form.elements[name];
  if (p) { p.textContent = text; p.classList.toggle("hidden", !text); }
  if (el?.setAttribute && el.type !== "radio") el.setAttribute("aria-invalid", text ? "true" : "false");
}
const check = (name) => { const t = RULES[name](get(name)); show(name, t); return !t; };
function banner(text, ok = false) {
  msg.textContent = text; msg.classList.toggle("hidden", !text);
  msg.className = `mt-5 rounded-lg border px-4 py-3 text-sm ${ok ? "border-emerald-400/40 bg-emerald-500/10 text-emerald-200" : "border-red-400/40 bg-red-500/10 text-red-200"}${text ? "" : " hidden"}`;
}
function paintRules() {
  if (!rulesBox) return;
  rulesBox.replaceChildren(...V.checks(get("password")).map(([t, ok]) => {
    const li = document.createElement("li"); li.textContent = `${ok ? "✓" : "○"} ${t}`; li.className = ok ? "text-emerald-300" : "text-[#b8b5c8]"; return li;
  }));
}
paintRules();
form.addEventListener("input", (e) => {
  const n = e.target.name; if (!(n in RULES)) return;
  if (e.target.value || n === "role") check(n);
  if (n === "password") { paintRules(); if (get("confirm")) check("confirm"); }
});
form.addEventListener("focusout", (e) => { if (e.target.name in RULES && e.target.type !== "radio") check(e.target.name); });

async function post(url, body) {
  const res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Erro ${res.status}`), { fields: data.fields });
  return data;
}
const token = new URLSearchParams(location.search).get("token");
if (page === "reset") { history.replaceState(null, "", "/reset.html"); if (!token) { banner("Link de redefinição inválido. Peça um novo."); form.hidden = true; } }
if (page === "login" || page === "register") fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then((me) => { if (me) location.replace(me.home); });

form.addEventListener("submit", async (e) => {
  e.preventDefault(); banner("");
  const bad = names.filter((n) => !check(n));
  if (bad.length) { form.elements[bad[0]].focus?.(); return; }
  const btn = form.querySelector("[type=submit]"), body = Object.fromEntries(new FormData(form)); btn.disabled = true;
  try {
    if (page === "login") location.replace((await post("/auth/login", body)).home);
    else if (page === "register") location.replace((await post("/auth/register", body)).home);
    else if (page === "forgot") { banner((await post("/auth/forgot", body)).message, true); form.reset(); }
    else { await post("/auth/reset", { ...body, token }); banner("Senha alterada! Você já pode entrar.", true); form.hidden = true; document.getElementById("after").classList.remove("hidden"); }
  } catch (err) {
    Object.entries(err.fields ?? {}).forEach(([n, t]) => show(n, t)); banner(err.message);
  } finally { btn.disabled = false; }
});
