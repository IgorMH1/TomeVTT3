/* Código compartilhado das telas logadas (mestre, jogador, admin). */
const $ = (q) => document.querySelector(q);
const ROLE = { mestre: "Mestre", jogador: "Jogador", admin: "Administrador" };
const INPUT = "mt-1 w-full rounded-lg border border-[#3c3d4a] bg-[#2f303a] px-3 py-2 text-[#f2eff8] outline-none focus:border-[#c9b8ff]";
const BTN_MAIN = "rounded-lg bg-[#c9b8ff] px-4 py-2 font-semibold text-[#261c42] disabled:opacity-50";
const BTN_SIDE = "rounded-lg border border-[#3c3d4a] px-4 py-2";

async function api(url, opts = {}) {
  const res = await fetch(url, { credentials: "same-origin", ...opts, headers: { "Content-Type": "application/json", ...opts.headers } });
  if (res.status === 401) { location.replace("/login.html"); throw new Error("Sessão expirada."); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Erro ${res.status}`), { fields: data.fields });
  return data;
}

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
function overlay(box) {
  const wrap = el("div", "fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/60 p-4");
  wrap.setAttribute("role", "dialog"); wrap.setAttribute("aria-modal", "true"); wrap.append(box); document.body.append(wrap); return wrap;
}

/** Modal próprio (no lugar de alert/confirm). Resolve com o índice do botão clicado. */
function dialog(title, message, buttons = ["OK"]) {
  return new Promise((resolve) => {
    const box = el("div", "w-full max-w-sm rounded-xl border border-[#3c3d4a] bg-[#26262f] p-5 shadow-2xl"), row = el("div", "mt-5 flex justify-end gap-2");
    const wrap = overlay(box);
    buttons.forEach((label, i) => { const b = el("button", i === buttons.length - 1 ? BTN_MAIN : BTN_SIDE, label); b.onclick = () => { wrap.remove(); resolve(i); }; row.append(b); });
    box.append(el("h2", "text-lg font-semibold text-[#e4bd79]", title), el("p", "mt-2 text-sm text-[#b8b5c8]", message), row); row.lastChild.focus();
  });
}

/** Formulário em modal com validação em tempo real. fields: [{name,label,type,value,autocomplete,check}] */
function formDialog(title, fields, submitLabel, onSubmit) {
  const form = el("form", "w-full max-w-sm rounded-xl border border-[#3c3d4a] bg-[#26262f] p-5 shadow-2xl"), top = el("p", "mt-2 hidden rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-200");
  form.noValidate = true; top.setAttribute("role", "alert"); form.append(el("h2", "text-lg font-semibold text-[#e4bd79]", title), top);
  const wrap = overlay(form), errs = {};
  const setErr = (n, t) => { errs[n].textContent = t; errs[n].classList.toggle("hidden", !t); };
  for (const f of fields) {
    const label = el("label", "mt-3 block text-sm text-[#b8b5c8]", f.label), input = el("input", INPUT);
    input.name = f.name; input.type = f.type || "text"; input.value = f.value || ""; input.autocomplete = f.autocomplete || "off";
    errs[f.name] = el("p", "mt-1 hidden text-sm text-red-300");
    input.oninput = () => setErr(f.name, f.check ? f.check(input.value, form) : "");
    label.append(input); form.append(label, errs[f.name]);
  }
  const row = el("div", "mt-5 flex justify-end gap-2"), cancel = el("button", BTN_SIDE, "Cancelar"), ok = el("button", BTN_MAIN, submitLabel);
  cancel.type = "button"; cancel.onclick = () => wrap.remove(); ok.type = "submit"; row.append(cancel, ok); form.append(row);
  form.onsubmit = async (e) => {
    e.preventDefault(); const vals = Object.fromEntries(new FormData(form)); let bad = false;
    for (const f of fields) { const t = f.check ? f.check(vals[f.name], form) : ""; setErr(f.name, t); bad ||= !!t; }
    if (bad) return; ok.disabled = true; top.classList.add("hidden");
    try { await onSubmit(vals); wrap.remove(); }
    catch (err) { top.textContent = err.message; top.classList.remove("hidden"); Object.entries(err.fields ?? {}).forEach(([n, t]) => errs[n] && setErr(n, t)); }
    finally { ok.disabled = false; }
  };
  form.querySelector("input")?.focus();
}

function renderProfile(me, host) {
  host.innerHTML = `<div class="flex items-center gap-4"><div id="av" class="grid h-16 w-16 shrink-0 place-items-center rounded-full bg-[#37304b] text-2xl font-bold text-[#c9b8ff]"></div>
    <div class="min-w-0"><p id="pn" class="truncate text-xl font-semibold"></p><p id="pe" class="truncate text-sm text-[#b8b5c8]"></p></div></div>
    <dl class="mt-5 grid gap-4 text-sm sm:grid-cols-3"><div><dt class="text-[#b8b5c8]">Papel</dt><dd id="pr" class="font-semibold text-[#c9b8ff]"></dd></div>
    <div><dt class="text-[#b8b5c8]">Último login</dt><dd id="pl"></dd></div><div><dt class="text-[#b8b5c8]">Conta criada em</dt><dd id="pc"></dd></div></dl>
    <div class="mt-5 flex flex-wrap gap-2"><button id="b-edit" type="button" class="${BTN_SIDE} text-sm hover:border-[#c9b8ff]">Editar perfil</button><button id="b-pass" type="button" class="${BTN_SIDE} text-sm hover:border-[#c9b8ff]">Alterar senha</button></div>`;
  const fmt = (d) => (d ? new Date(d).toLocaleString("pt-BR") : "—");
  $("#av").textContent = (me.name[0] || "?").toUpperCase(); $("#pn").textContent = me.name; $("#pe").textContent = me.email;
  $("#pr").textContent = ROLE[me.role] ?? "—"; $("#pl").textContent = fmt(me.lastLoginAt); $("#pc").textContent = fmt(me.createdAt);
  $("#b-edit").onclick = () => formDialog("Editar perfil", [
    { name: "name", label: "Nome completo", value: me.name, autocomplete: "name", check: V.name },
    { name: "email", label: "E-mail", type: "email", value: me.email, autocomplete: "email", check: V.email },
    { name: "currentPassword", label: "Senha atual (só se for trocar o e-mail)", type: "password", autocomplete: "current-password" },
  ], "Salvar", async (v) => { await api("/api/profile", { method: "PATCH", body: JSON.stringify(v) }); location.reload(); });
  $("#b-pass").onclick = () => formDialog("Alterar senha", [
    { name: "currentPassword", label: "Senha atual", type: "password", autocomplete: "current-password", check: (v) => (v ? "" : "Informe a senha atual.") },
    { name: "password", label: "Nova senha", type: "password", autocomplete: "new-password", check: V.password },
    { name: "confirm", label: "Confirmar nova senha", type: "password", autocomplete: "new-password", check: (v, f) => (v === f.elements.password.value ? "" : "As senhas não conferem.") },
  ], "Alterar", async (v) => { await api("/api/profile/password", { method: "POST", body: JSON.stringify(v) }); dialog("Senha alterada", "Sua senha foi atualizada. Os outros dispositivos foram desconectados."); });
}

async function initAdmin(me) {
  const body = $("#users");
  const load = async () => {
    const users = await api("/api/admin/users");
    body.replaceChildren(...users.map((u) => {
      const tr = el("tr", "border-t border-[#3c3d4a]");
      [u.name, u.email, u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString("pt-BR") : "—"].forEach((t) => tr.append(el("td", "px-3 py-2", t)));
      const sel = el("select", "rounded-md border border-[#3c3d4a] bg-[#2f303a] px-2 py-1"), td = el("td", "px-3 py-2");
      sel.setAttribute("aria-label", `Papel de ${u.name}`);
      Object.entries(ROLE).forEach(([v, t]) => sel.add(new Option(t, v)));
      sel.value = u.role ?? "jogador"; sel.disabled = u.id === me.id; td.append(sel); tr.append(td);
      sel.onchange = async () => {
        if ((await dialog("Alterar papel", `Mudar ${u.name} para ${ROLE[sel.value]}?`, ["Cancelar", "Confirmar"])) === 1) {
          try { await api(`/api/admin/users/${u.id}/role`, { method: "PATCH", body: JSON.stringify({ role: sel.value }) }); }
          catch (err) { await dialog("Erro", err.message); }
        }
        load();
      };
      return tr;
    }));
  };
  await load();
}

(async () => {
  const page = document.body.dataset.page, me = await api("/api/me");
  $("#logout").onclick = async () => { await api("/auth/logout", { method: "POST", body: "{}" }); location.replace("/login.html"); };
  renderProfile(me, $("#profile"));
  if (page === "admin") await initAdmin(me);
})().catch((err) => dialog("Algo deu errado", err.message));
