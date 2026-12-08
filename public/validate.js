/* Regras de validação do navegador (o servidor aplica as mesmas, em src/auth.js). */
const V = {
  name: (v) => (v.trim().length >= 3 && v.trim().length <= 80 ? "" : "Informe o nome completo (3 a 80 caracteres)."),
  email: (v) => (v.trim().length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim()) ? "" : "Informe um e-mail válido."),
  checks: (p) => [["8 a 64 caracteres", p.length >= 8 && p.length <= 64], ["uma letra", /\p{L}/u.test(p)], ["um número", /\d/.test(p)], ["um símbolo (!@#$…)", /[^\p{L}\d\s]/u.test(p)]],
  password: (p) => { const bad = V.checks(p).filter(([, ok]) => !ok); return bad.length ? `A senha precisa de: ${bad.map(([t]) => t).join(", ")}.` : ""; },
};
