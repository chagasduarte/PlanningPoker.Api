# Planning Poker API

Express + socket.io + Postgres, com login OAuth (Google e GitHub).

## Rodando localmente

```bash
docker compose up -d          # Postgres em localhost:5432
cp .env.example .env          # preencha as variáveis (veja abaixo)
set -a && source .env && set +a
npm install && npm start      # porta 3000 (ou PORT)
```

## Criando os apps OAuth

URL de callback (ajuste `API_URL` em produção):

- **GitHub**: Settings → Developer settings → OAuth Apps → New. Callback: `http://localhost:3000/auth/github/callback`
- **Google**: Google Cloud Console → APIs & Services → Credentials → OAuth client ID (Web). Redirect URI: `http://localhost:3000/auth/google/callback`

Copie client ID/secret para `GITHUB_CLIENT_*` / `GOOGLE_CLIENT_*`. Provedor sem credenciais fica desabilitado e some da tela de login.

## Endpoints

| Rota | Descrição |
|---|---|
| `GET /auth/providers` | provedores habilitados |
| `GET /auth/:provider` | inicia o login OAuth |
| `GET /auth/:provider/callback` | callback; redireciona ao frontend com `#token=<jwt>` |
| `GET /auth/me/profile` | conta logada (Bearer) |
| `GET /auth/me/activity` | log de atividades do usuário (Bearer) |
| `POST /auth/logout` | registra o logout (Bearer) |

Socket.io exige `auth: { token }`. Atividades registradas: `login`, `logout`, `join_room`, `leave_room`, `vote`, `reveal`, `reset`, `throw_ball`.

## Produção (Render)

Defina `DATABASE_URL` (Postgres do Render), `JWT_SECRET`, `API_URL` (URL pública da API), `FRONTEND_URL` (origem exata do frontend, usada no CORS) e as credenciais OAuth.

## Salas

Cada usuário pode criar salas, **públicas** (qualquer logado entra) ou **privadas** (exigem a senha definida na criação; o dono entra sem senha). A senha é guardada com scrypt + salt.

| Rota (Bearer) | Descrição |
|---|---|
| `GET /rooms` | `{ public, mine }` — salas públicas e as do usuário, com contagem online |
| `POST /rooms` | `{ name, isPublic, password? }` (senha de 4 a 100 caracteres se privada) |
| `GET /rooms/:id` | metadados da sala (sem a senha) |
| `DELETE /rooms/:id` | apenas o dono; expulsa quem está na sala |

Socket: `join` com `{ roomId, role, password? }` e ack `{ ok } | { ok:false, error }` (`not_found`, `wrong_password`, `already_joined`, `server_error`). Eventos de votação são isolados por sala. `leave` sai da sala sem desconectar. Novas atividades: `create_room`, `delete_room`.
