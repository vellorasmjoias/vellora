# Vellora Semijoias · Neon Free (Postgres + Neon Object Storage 5 GB)

Projeto completo da loja Vellora Semijoias migrado do Supabase para **Neon Free** (sem cartão de crédito e sem pausa de 7 dias por inatividade):
- **Banco de dados:** Neon Postgres (1 GB grátis)
- **Fotos das peças e vídeos até 50 MB:** Neon Object Storage (5 GB grátis, dentro do mesmo projeto Neon)
- **Site + API:** hospedagem grátis na Vercel (ou local com `npm start`)

## Passo a passo resumido

1. Crie um projeto gratuito em https://console.neon.tech selecionando a região **AWS US East (N. Virginia - us-east-1)** ou **Ohio (us-east-2)** (regiões compatíveis com Neon Object Storage).
2. Clique em **Connect** e copie a `DATABASE_URL` (com `-pooler`).
3. No menu lateral do Neon, clique em **Object storage** → **Create bucket**, crie o bucket `produtos` com acesso **public_read**.
4. Volte em **Connect → Storage**, gere a credencial (permissões `storage:read` e `storage:write`) e copie `AWS_ENDPOINT_URL_S3`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` e `AWS_REGION`.
5. Preencha essas variáveis no `.env` (para rodar local) ou nas **Environment Variables** da Vercel (junto com `JWT_SECRET`, `ADMIN_EMAIL` e `ADMIN_PASSWORD`).
6. Rode `npm install && npm run db:init && npm start` (local) ou faça **Deploy** na Vercel.
