import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import rateLimit from "express-rate-limit";
import { Router } from "express";

const { JWT_SECRET, ADMIN_EMAILS = "" } = process.env;
export const BASE_URL = process.env.BASE_URL || "http://localhost:3000";
if (!JWT_SECRET || JWT_SECRET.length < 32) throw new Error("Defina JWT_SECRET (mín. 32 caracteres) no .env. Veja o .env.example.");

const COOKIE = { httpOnly: true, sameSite: "lax", secure: BASE_URL.startsWith("https"), path: "/" };
const ROLES = ["mestre", "jogador", "admin"], SELF_ROLES = ["mestre", "jogador"];
const HOME = { admin: "/admin", mestre: "/mestre", jogador: "/jogador" };
export const homeFor = (user) => HOME[user.role] ?? "/jogador";
const BCRYPT_COST = 12, MAX_FAILS = 5, LOCK_MS = 15 * 60e3, RESET_MS = 30 * 60e3;
// Hash falso: comparar contra ele quando o e-mail não existe iguala o tempo de resposta e não revela quem tem conta.
const DUMMY_HASH = bcrypt.hashSync("senha-inexistente-1!", BCRYPT_COST);
const BAD_LOGIN = "Credenciais inválidas. Se errou várias vezes, aguarde alguns minutos antes de tentar de novo.";

/* ---------- Validação (as mesmas regras de public/validate.js) ---------- */
const normEmail = (v) => String(v ?? "").trim().toLowerCase();
const emailOk = (e) => e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
const cleanName = (v) => String(v ?? "").trim().replace(/\s+/g, " ");
const nameOk = (n) => n.length >= 3 && n.length <= 80;
function passwordProblem(p) {
  if (typeof p !== "string") return "Informe a senha.";
  const missing = [];
  if (p.length < 8 || p.length > 64) missing.push("8 a 64 caracteres");
  if (!/\p{L}/u.test(p)) missing.push("uma letra");
  if (!/\d/.test(p)) missing.push("um número");
  if (!/[^\p{L}\d\s]/u.test(p)) missing.push("um símbolo (!@#$…)");
  return missing.length ? `A senha precisa de: ${missing.join(", ")}.` : null;
}
const sha256 = (t) => crypto.createHash("sha256").update(t).digest("hex");
const limiter = (limit, minutes, error) => rateLimit({ windowMs: minutes * 60e3, limit, standardHeaders: true, legacyHeaders: false, message: { error } });
const TOO_MANY = "Muitas tentativas. Aguarde alguns minutos.";

/* ---------- Middlewares ---------- */
/** Lê o JWT do cookie e carrega o usuário (papel e tokenVersion sempre atuais). */
export const attachUser = (db) => async (req, _res, next) => {
  try {
    const { sub, tv } = jwt.verify(req.cookies.session ?? "", JWT_SECRET, { algorithms: ["HS256"] });
    const user = await db.user.findUnique({ where: { id: sub } });
    if (user && user.tokenVersion === tv) req.user = user;
  } catch { /* sem sessão válida */ }
  next();
};
export const pageGuard = (...roles) => (req, res, next) => {
  if (!req.user) return res.redirect("/login.html");
  if (roles.length && !roles.includes(req.user.role)) return res.redirect(homeFor(req.user));
  next();
};
export const apiGuard = (...roles) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: "Não autenticado." });
  if (roles.length && !roles.includes(req.user.role)) return res.status(403).json({ error: "Sem permissão." });
  next();
};

/** Sem servidor de e-mail configurado, o link aparece no console. Para produção, troque por nodemailer/SES/etc. */
async function sendResetEmail(user, link) {
  console.log(`\n[REDEFINIÇÃO DE SENHA] ${user.email}\n${link}\n(válido por 30 minutos)\n`);
}

/* ---------- Rotas ---------- */
export function authRouter(db) {
  const r = Router();
  const admins = ADMIN_EMAILS.split(",").map(normEmail).filter(Boolean);
  const startSession = (res, user) => res.cookie("session", jwt.sign({ sub: user.id, tv: user.tokenVersion }, JWT_SECRET, { expiresIn: "7d", algorithm: "HS256" }), { ...COOKIE, maxAge: 7 * 864e5 });
  const fail = (res, status, error, fields) => res.status(status).json({ error, fields });
  const async_ = (fn) => (req, res, next) => fn(req, res).catch(next);

  /** Cadastro: valida, grava só o hash bcrypt e já abre a sessão. */
  r.post("/auth/register", limiter(10, 60, TOO_MANY), async_(async (req, res) => {
    const { password, confirm, role } = req.body ?? {}, name = cleanName(req.body?.name), email = normEmail(req.body?.email), fields = {};
    if (!nameOk(name)) fields.name = "Informe o nome completo (3 a 80 caracteres).";
    if (!emailOk(email)) fields.email = "Informe um e-mail válido.";
    const pp = passwordProblem(password);
    if (pp) fields.password = pp; else if (password !== confirm) fields.confirm = "As senhas não conferem.";
    if (!SELF_ROLES.includes(role)) fields.role = "Escolha Mestre ou Jogador.";
    if (Object.keys(fields).length) return fail(res, 400, "Corrija os campos destacados.", fields);
    if (await db.user.findUnique({ where: { email } })) return fail(res, 409, "Este e-mail já está cadastrado.", { email: "Este e-mail já está cadastrado." });
    const user = await db.user.create({ data: { name, email, passwordHash: await bcrypt.hash(password, BCRYPT_COST), role: admins.includes(email) ? "admin" : role, lastLoginAt: new Date() } });
    startSession(res, user); res.status(201).json({ home: homeFor(user) });
  }));

  /** Login: mensagem única de erro, bloqueio temporário após 5 falhas seguidas. */
  r.post("/auth/login", limiter(15, 15, TOO_MANY), async_(async (req, res) => {
    const email = normEmail(req.body?.email), password = String(req.body?.password ?? "");
    const user = emailOk(email) ? await db.user.findUnique({ where: { email } }) : null;
    const locked = !!user?.lockedUntil && user.lockedUntil > new Date();
    const match = await bcrypt.compare(password.slice(0, 72), user?.passwordHash || DUMMY_HASH);
    if (!user || locked || !match) {
      if (user && !locked) {
        const { failedLogins } = await db.user.update({ where: { id: user.id }, data: { failedLogins: { increment: 1 } } });
        if (failedLogins >= MAX_FAILS) await db.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MS) } });
      }
      return fail(res, 401, BAD_LOGIN);
    }
    const ok = await db.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });
    startSession(res, ok); res.json({ home: homeFor(ok) });
  }));

  r.post("/auth/logout", (_req, res) => { res.clearCookie("session", COOKIE); res.json({ ok: true }); });

  /** Pede redefinição: responde sempre igual, exista o e-mail ou não. */
  r.post("/auth/forgot", limiter(5, 60, TOO_MANY), async_(async (req, res) => {
    const email = normEmail(req.body?.email), user = emailOk(email) ? await db.user.findUnique({ where: { email } }) : null;
    if (user) {
      const token = crypto.randomBytes(32).toString("hex");
      await db.user.update({ where: { id: user.id }, data: { resetTokenHash: sha256(token), resetExpires: new Date(Date.now() + RESET_MS) } });
      await sendResetEmail(user, `${BASE_URL}/reset.html?token=${token}`);
    }
    res.json({ message: "Se o e-mail estiver cadastrado, enviamos as instruções para redefinir a senha." });
  }));

  r.post("/auth/reset", limiter(10, 60, TOO_MANY), async_(async (req, res) => {
    const { token, password, confirm } = req.body ?? {}, pp = passwordProblem(password);
    if (pp) return fail(res, 400, pp, { password: pp });
    if (password !== confirm) return fail(res, 400, "As senhas não conferem.", { confirm: "As senhas não conferem." });
    const user = typeof token === "string" ? await db.user.findFirst({ where: { resetTokenHash: sha256(token), resetExpires: { gt: new Date() } } }) : null;
    if (!user) return fail(res, 400, "Link inválido ou expirado. Peça um novo.");
    await db.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(password, BCRYPT_COST), resetTokenHash: null, resetExpires: null, failedLogins: 0, lockedUntil: null, tokenVersion: { increment: 1 } } });
    res.json({ ok: true });
  }));

  /* ----- Perfil (precisa estar logado) ----- */
  const me = (req, res) => {
    const { id, name, email, role, createdAt, lastLoginAt } = req.user;
    res.json({ id, name, email, role, createdAt, lastLoginAt, home: homeFor(req.user) });
  };
  r.get("/api/me", apiGuard(), me);
  r.get("/api/profile", apiGuard(), me);
  const profileLimit = limiter(10, 15, TOO_MANY);

  r.patch("/api/profile", apiGuard(), profileLimit, async_(async (req, res) => {
    const name = cleanName(req.body?.name), email = normEmail(req.body?.email), fields = {};
    if (!nameOk(name)) fields.name = "Informe o nome completo (3 a 80 caracteres).";
    if (!emailOk(email)) fields.email = "Informe um e-mail válido.";
    if (Object.keys(fields).length) return fail(res, 400, "Corrija os campos destacados.", fields);
    if (email !== req.user.email) { // trocar o e-mail exige a senha atual
      if (!(await bcrypt.compare(String(req.body?.currentPassword ?? "").slice(0, 72), req.user.passwordHash))) return fail(res, 403, "Senha atual incorreta.", { currentPassword: "Senha atual incorreta." });
      if (await db.user.findUnique({ where: { email } })) return fail(res, 409, "Este e-mail já está em uso.", { email: "Este e-mail já está em uso." });
    }
    await db.user.update({ where: { id: req.user.id }, data: { name, email } });
    res.json({ ok: true });
  }));

  r.post("/api/profile/password", apiGuard(), profileLimit, async_(async (req, res) => {
    const { currentPassword, password, confirm } = req.body ?? {}, pp = passwordProblem(password);
    if (!(await bcrypt.compare(String(currentPassword ?? "").slice(0, 72), req.user.passwordHash))) return fail(res, 403, "Senha atual incorreta.", { currentPassword: "Senha atual incorreta." });
    if (pp) return fail(res, 400, pp, { password: pp });
    if (password !== confirm) return fail(res, 400, "As senhas não conferem.", { confirm: "As senhas não conferem." });
    const user = await db.user.update({ where: { id: req.user.id }, data: { passwordHash: await bcrypt.hash(password, BCRYPT_COST), tokenVersion: { increment: 1 } } });
    startSession(res, user); // esta sessão continua; as outras caem
    res.json({ ok: true });
  }));

  /* ----- Administração ----- */
  r.get("/api/admin/users", apiGuard("admin"), async_(async (_req, res) =>
    res.json(await db.user.findMany({ orderBy: { createdAt: "asc" }, select: { id: true, name: true, email: true, role: true, lastLoginAt: true } }))));
  r.patch("/api/admin/users/:id/role", apiGuard("admin"), async_(async (req, res) => {
    if (!ROLES.includes(req.body?.role)) return fail(res, 400, "Papel inválido.");
    if (req.params.id === req.user.id) return fail(res, 400, "Você não pode alterar o próprio papel.");
    await db.user.update({ where: { id: req.params.id }, data: { role: req.body.role } });
    res.sendStatus(204);
  }));
  return r;
}
