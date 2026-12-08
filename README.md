# Crônica: login por e-mail e senha, contas no banco, telas por papel

Requer **Node 20.6+**. Stack: Express, Prisma + SQLite, HTML + Tailwind (CDN) + JS puro.

## Instalar e rodar
    cd rpg-db
    copy .env.example .env        (Windows)   |   cp .env.example .env
    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   -> cole em JWT_SECRET
    npm install
    npm run setup                 (atualiza as tabelas; remove contas antigas do login Google)
    npm start                     -> http://localhost:3000

`.env`: DATABASE_URL, JWT_SECRET (32+ caracteres), BASE_URL (http://localhost:3000), ADMIN_EMAILS (quem se cadastrar com esses e-mails vira admin).

## Estrutura
    prisma/schema.prisma   modelo User + tabelas da Crônica
    src/server.js          Express, helmet, CSRF por Origin, rotas de página, API de dados
    src/auth.js            cadastro, login, logout, recuperação, perfil, admin
    public/                login.html, register.html, forgot.html, reset.html, forms.js, validate.js, panel.js
    views/                 mestre.html, jogador.html, admin.html, app.html (a Crônica, protegida)

## Rotas
| Método e rota | Função |
|---|---|
| POST /auth/register | cria a conta (nome, e-mail, senha forte, confirmação, papel) e abre a sessão |
| POST /auth/login | e-mail + senha; erro único "Credenciais inválidas" |
| POST /auth/logout | apaga o cookie de sessão |
| POST /auth/forgot, /auth/reset | pede o link e define a nova senha |
| GET /api/me, /api/profile | dados da conta logada |
| PATCH /api/profile | nome e e-mail (trocar e-mail exige a senha atual) |
| POST /api/profile/password | troca de senha (exige a senha atual) |
| GET/PATCH /api/admin/users | só admin: listar contas e mudar papéis |

## Segurança
- Senha só como hash bcrypt (custo 12). Regra: 8 a 64 caracteres, com letra, número e símbolo, validada no navegador e no servidor.
- Sessão em JWT num cookie HttpOnly + SameSite=Lax (Secure em https), 7 dias. Trocar ou redefinir a senha derruba os outros dispositivos.
- Força bruta: limite de requisições por IP e bloqueio da conta por 15 min após 5 erros seguidos.
- Login com mensagem única; recuperação responde sempre igual. O token de redefinição vale 30 min e só o hash dele fica no banco.
- SQL injection: Prisma usa consultas parametrizadas. XSS: textos de usuário entram na página com textContent, mais CSP do helmet. CSRF: SameSite + checagem de Origin.

## O que falta para produção
- **E-mail de redefinição:** sem servidor de e-mail, o link aparece no console do servidor. Troque `sendResetEmail` em src/auth.js por nodemailer ou outro serviço.
- **Verificação de e-mail:** não existe. Em servidor público, alguém poderia se cadastrar com o e-mail de um admin antes dele.
- Use HTTPS e ajuste BASE_URL ao publicar.
