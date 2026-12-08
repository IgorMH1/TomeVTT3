import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { PrismaClient } from "@prisma/client";
import { BASE_URL, apiGuard, attachUser, authRouter, homeFor, pageGuard } from "./auth.js";

const db = new PrismaClient();
const AMB = { tavern: "murmúrio de taverna", forest: "vento entre árvores", ruins: "eco grave de caverna" };
const parse = (text, fallback) => { try { return JSON.parse(text) ?? fallback; } catch { return fallback; } };

/* ---------- Repositórios CRUD (assíncronos, um por entidade) ---------- */
const crud = (model) => ({
  list: (parentId) => db[model].findMany({ where: model === "token" ? { sceneId: parentId } : { campaignId: parentId } }),
  get: (id) => db[model].findUniqueOrThrow({ where: { id } }),
  create: (data) => db[model].create({ data }),
  update: (id, data) => db[model].update({ where: { id }, data }),
  remove: (id) => db[model].delete({ where: { id } }),
});
const campaigns = { ...crud("campaign"), list: () => db.campaign.findMany({ orderBy: { createdAt: "asc" } }) };
const children = { sessions: crud("session"), scenes: crud("scene"), entities: crud("entity"), notes: crud("note"), tokens: crud("token") };
const parentOf = { tokens: "scenes" };

/* ---------- Sincronização: partes do app -> tabelas relacionais ---------- */
const setState = (tx, campaignId, key, value) => {
  const data = JSON.stringify(value);
  return tx.campaignState.upsert({ where: { campaignId_key: { campaignId, key } }, update: { data }, create: { campaignId, key, data } });
};
async function replaceByKey(tx, model, campaignId, keyField, rows) {
  await tx[model].deleteMany({ where: { campaignId, NOT: { [keyField]: { in: rows.map((r) => r[keyField]) } } } });
  for (const row of rows) {
    await tx[model].upsert({ where: { [`campaignId_${keyField}`]: { campaignId, [keyField]: row[keyField] } }, update: row, create: { campaignId, ...row } });
  }
}
const PARTS = {
  async campaign(tx, id, d) {
    await replaceByKey(tx, "session", id, "number", (d.sessions ?? []).map((s) => ({ number: s.n, title: s.title, status: s.status ?? "Planejada", date: s.date ?? "" })));
    await replaceByKey(tx, "scene", id, "key", (d.scenes ?? []).map((s, i) => ({ key: s.id, name: s.name, ambience: s.ambience ?? "tavern", position: i })));
    await replaceByKey(tx, "entity", id, "key", (d.entities ?? []).map((e) => ({ key: e.id, kind: e.kind, name: e.name, info: e.info ?? "", secret: e.secret ?? null, maxHp: e.max ?? null })));
    await setState(tx, id, "campaign", { timeline: d.timeline ?? [], quests: d.quests ?? [] });
  },
  async maps(tx, id, d) {
    for (const [key, mapUrl] of Object.entries(d)) {
      await tx.scene.upsert({ where: { campaignId_key: { campaignId: id, key } }, update: { mapUrl }, create: { campaignId: id, key, name: key, mapUrl } });
    }
    await tx.scene.updateMany({ where: { campaignId: id, NOT: { key: { in: Object.keys(d) } } }, data: { mapUrl: null } });
  },
  async notes(tx, id, d) {
    for (const kind of ["gm", "shared"]) {
      const segs = d[kind] ?? [];
      const data = {
        title: kind === "gm" ? "Notas do Mestre" : "Handouts compartilhados",
        content: JSON.stringify(segs),
        markdown: segs.map((s) => (s.t === "m" ? `[[${s.id}]]` : s.v)).join(""),
        tags: [...new Set(segs.filter((s) => s.t === "m").map((s) => s.id))].join(","),
      };
      await tx.note.upsert({ where: { campaignId_kind: { campaignId: id, kind } }, update: data, create: { campaignId: id, kind, ...data } });
    }
  },
  session: (tx, id, d) => setState(tx, id, "session", d),
  async table(tx, id, d) {
    for (const [key, snap] of Object.entries(d.scenes ?? {})) {
      const state = { fog: JSON.stringify(snap.revealed ?? []), initiative: JSON.stringify(snap.init ?? {}) };
      const scene = await tx.scene.upsert({ where: { campaignId_key: { campaignId: id, key } }, update: state, create: { campaignId: id, key, name: key, ...state } });
      await tx.token.deleteMany({ where: { sceneId: scene.id } });
      await tx.token.createMany({ data: (snap.tokens ?? []).map((t) => ({ sceneId: scene.id, key: t.id, entityKey: t.entityId ?? null, name: t.name, x: t.tx, y: t.ty, color: t.color, isPc: !!t.pc, hidden: !!t.hidden, hp: t.hp ?? null, maxHp: t.max ?? null })) });
    }
    await setState(tx, id, "table", { activeSceneId: d.activeSceneId, quests: d.quests ?? {} });
  },
};
async function clearPart(id, part) {
  await db.campaignState.deleteMany({ where: { campaignId: id, key: part } });
  if (part === "notes") await db.note.deleteMany({ where: { campaignId: id } });
  if (part === "maps") await db.scene.updateMany({ where: { campaignId: id }, data: { mapUrl: null } });
  if (part === "table") await db.scene.updateMany({ where: { campaignId: id }, data: { fog: null, initiative: null } });
}

/* ---------- Banco -> formato que o app lê ao iniciar ---------- */
async function exportAll() {
  const out = {}, all = await db.campaign.findMany({ orderBy: { createdAt: "asc" }, include: { sessions: true, scenes: { include: { tokens: true }, orderBy: { position: "asc" } }, entities: true, notes: true, state: true } });
  out["vtt.hub"] = JSON.stringify({ campaigns: all.map((c) => ({ id: c.id, name: c.name, system: c.system, desc: c.description, cover: c.cover ?? undefined, hue: c.hue })) });
  for (const c of all) {
    const pre = c.id === "coroa" ? "vtt." : `vtt.c.${c.id}.`, st = Object.fromEntries(c.state.map((s) => [s.key, parse(s.data, {})]));
    if (st.campaign) out[`${pre}campaign`] = JSON.stringify({ v: 1, timeline: st.campaign.timeline, quests: st.campaign.quests,
      sessions: [...c.sessions].sort((a, b) => a.number - b.number).map((s) => ({ n: s.number, title: s.title, status: s.status, date: s.date })),
      scenes: c.scenes.map((s) => ({ id: s.key, name: s.name, ambience: s.ambience, label: AMB[s.ambience] })),
      entities: c.entities.map((e) => ({ id: e.key, kind: e.kind, name: e.name, info: e.info, secret: e.secret ?? undefined, max: e.maxHp ?? undefined })) });
    const maps = Object.fromEntries(c.scenes.filter((s) => s.mapUrl).map((s) => [s.key, s.mapUrl]));
    if (Object.keys(maps).length) out[`${pre}maps`] = JSON.stringify(maps);
    if (c.notes.length === 2) out[`${pre}notes`] = JSON.stringify(Object.fromEntries(c.notes.map((n) => [n.kind, parse(n.content, [])])));
    if (st.session) out[`${pre}session`] = JSON.stringify(st.session);
    if (st.table) out[`${pre}table`] = JSON.stringify({ version: 1, activeSceneId: st.table.activeSceneId, quests: st.table.quests,
      scenes: Object.fromEntries(c.scenes.filter((s) => s.fog !== null).map((s) => [s.key, {
        tokens: s.tokens.map((t) => ({ id: t.key, entityId: t.entityKey ?? undefined, name: t.name, tx: t.x, ty: t.y, color: t.color, pc: t.isPc, hidden: t.hidden, ...(t.maxHp != null ? { hp: t.hp, max: t.maxHp } : {}) })),
        revealed: parse(s.fog, []), init: parse(s.initiative, {}) }])) });
  }
  return out;
}

/* ---------- HTTP ---------- */
const app = express(), h = (fn) => (req, res, next) => fn(req, res).catch(next);
app.set("trust proxy", 1); // o Render fica na frente do app: o IP real vem no cabeçalho do proxy
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: { directives: {
  defaultSrc: ["'self'"], scriptSrc: ["'self'", "https://cdn.tailwindcss.com"], styleSrc: ["'self'", "'unsafe-inline'"],
  imgSrc: ["'self'", "data:", "https://*.googleusercontent.com"], connectSrc: ["'self'"], formAction: ["'self'"], frameAncestors: ["'none'"], upgradeInsecureRequests: null } } }));
app.use(cookieParser());
app.use(express.json({ limit: "50mb" }));
app.use((req, res, next) => { // CSRF: pedidos que alteram dados só valem vindos da nossa própria origem
  if (["GET", "HEAD", "OPTIONS"].includes(req.method) || req.get("origin") === BASE_URL) return next();
  res.status(403).json({ error: "Origem não permitida." });
});
app.use(attachUser(db));
app.use(authRouter(db));
app.use("/api", apiGuard("mestre", "admin")); // dados da campanha: só Mestre e Admin

const view = (name) => (_q, s) => s.sendFile(path.join(root, "views", name));
app.get("/", (q, s) => s.redirect(q.user ? homeFor(q.user) : "/login.html"));
app.get("/mestre", pageGuard("mestre"), view("mestre.html"));
app.get("/jogador", pageGuard("jogador"), view("jogador.html"));
app.get("/admin", pageGuard("admin"), view("admin.html"));
app.get("/app", pageGuard("mestre", "admin"), (_q, s) => { // o app usa scripts inline: CSP própria só nesta rota
  s.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'");
  s.sendFile(path.join(root, "views", "app.html"));
});
app.use(express.static(path.join(root, "public")));

// Dados da campanha: sincronização em lote
app.get("/api/health", (_q, s) => s.json({ ok: true }));
app.get("/api/export", h(async (_q, s) => s.json(await exportAll())));
app.put("/api/hub", h(async (q, s) => {
  const list = q.body.campaigns ?? [];
  await db.$transaction(async (tx) => {
    await tx.campaign.deleteMany({ where: { id: { notIn: list.map((c) => c.id) } } });
    for (const c of list) {
      const data = { name: c.name, system: c.system, description: c.desc ?? "", cover: c.cover ?? null, hue: c.hue ?? 0 };
      await tx.campaign.upsert({ where: { id: c.id }, update: data, create: { id: c.id, ...data } });
    }
  });
  s.sendStatus(204);
}));
app.put("/api/campaigns/:id/:part", h(async (q, s) => {
  const sync = PARTS[q.params.part];
  if (!sync || !(await db.campaign.findUnique({ where: { id: q.params.id } }))) return s.sendStatus(404);
  await db.$transaction((tx) => sync(tx, q.params.id, q.body), { timeout: 30000 });
  s.sendStatus(204);
}));
app.delete("/api/campaigns/:id/:part", h(async (q, s) => { await clearPart(q.params.id, q.params.part); s.sendStatus(204); }));

// CRUD REST
app.get("/api/campaigns", h(async (_q, s) => s.json(await campaigns.list())));
app.post("/api/campaigns", h(async (q, s) => s.status(201).json(await campaigns.create(q.body))));
app.get("/api/campaigns/:id", h(async (q, s) => s.json(await campaigns.get(q.params.id))));
app.patch("/api/campaigns/:id", h(async (q, s) => s.json(await campaigns.update(q.params.id, q.body))));
app.delete("/api/campaigns/:id", h(async (q, s) => { await campaigns.remove(q.params.id); s.sendStatus(204); }));
for (const [name, repo] of Object.entries(children)) {
  const parent = parentOf[name] ?? "campaigns", fk = parent === "scenes" ? "sceneId" : "campaignId";
  app.get(`/api/${parent}/:pid/${name}`, h(async (q, s) => s.json(await repo.list(q.params.pid))));
  app.post(`/api/${parent}/:pid/${name}`, h(async (q, s) => s.status(201).json(await repo.create({ ...q.body, [fk]: q.params.pid }))));
  app.get(`/api/${name}/:id`, h(async (q, s) => s.json(await repo.get(q.params.id))));
  app.patch(`/api/${name}/:id`, h(async (q, s) => s.json(await repo.update(q.params.id, q.body))));
  app.delete(`/api/${name}/:id`, h(async (q, s) => { await repo.remove(q.params.id); s.sendStatus(204); }));
}

app.use((err, _q, s, _n) => {
  console.error(err);
  const status = err.code === "P2025" ? 404 : err.code === "P2002" ? 409 : err.status ?? 500;
  s.status(status).json({ error: { 404: "Não encontrado.", 409: "Registro duplicado.", 400: "Requisição inválida." }[status] ?? "Erro interno. Tente novamente." }); // nunca expõe detalhes internos
});

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || (process.env.RENDER ? "0.0.0.0" : "127.0.0.1");
app.listen(PORT, HOST, () => console.log(`Crônica em http://${HOST}:${PORT}`));