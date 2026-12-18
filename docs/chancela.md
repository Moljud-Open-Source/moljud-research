# Login do Research pelo Chancela

O Research não guarda usuários, senhas nem sessões: quem entra é identificado pelo [Chancela](https://github.com/NEWMOLJUD/Chancela), o cadastro de usuários da Moljud. Este documento é para quem publica o Research e para quem administra o Chancela.

**Sem esta configuração o Research já funciona para leitura pública.** O que depende dela é entrar, criar e editar buckets, e usar tokens de API.

O papel de cada pessoa vem da prop `role` do Chancela:

| `role` | Pode |
|---|---|
| sem login, `visitante` ou `aprovador` | Ler e pesquisar buckets públicos |
| `funcionario` | O anterior, criar buckets e editar os seus |
| `administrador` | Ver, criar e editar qualquer bucket; manter o catálogo de tags |

`role: administrador` é independente de ser administrador do painel do Chancela. O Research só lê a prop, nunca a escreve.

## As variáveis de ambiente

| Nome | Tipo | Obrigatória | O que é |
|---|---|---|---|
| `CHANCELA_URL` | Secret | sim | O endereço do Chancela, como `https://chancela.suaempresa.com`. Só o endereço, sem caminho. Precisa começar com `https://` |
| `CHANCELA_API_KEY` | Secret | sim | A credencial deste app no Chancela. Começa com `chk_` e é mostrada **uma única vez**, quando o administrador cria o app lá |
| `PUBLIC_ORIGIN` | Secret | não | O endereço que as pessoas abrem no navegador, como `https://research.suaempresa.com`. Veja [Um domínio que só encaminha](#um-domínio-que-só-encaminha) |

Os valores nunca vão para o repositório, para um commit, para um chat ou para a linha de comando: só para os lugares descritos no passo 4.

## Passo a passo

### 1. Ligue o R2 e publique o Worker

O Research guarda os arquivos no R2. Na conta da Cloudflare, abra **R2** no painel e conclua a ativação (uma vez só). Sem isso a publicação falha.

Depois publique, de um dos dois jeitos (os detalhes estão em [redoma/README.md](../redoma/README.md#5-publish-to-cloudflare)):

- **Pelo Git:** no painel da Cloudflare, em **Workers & Pages → Create application → GitHub**, escolha este repositório. No nome do projeto, escreva `research` (o nome que está em `wrangler.jsonc`). Deixe o comando de build vazio e, no comando de deploy, `npm run deploy`. A partir daí, cada push na `main` publica.
- **Pelo terminal:** `npm run deploy`, no seu computador.

Ao terminar, a Cloudflare mostra o endereço do Worker, como `https://research.SUA-CONTA.workers.dev`. Um domínio próprio é configurado no painel da Cloudflare; se for usar um, é ele que entra no passo 3.

### 2. No Chancela, cadastre o Research como app

Quem administra o Chancela, no painel: **Apps → Criar app**. Dê o nome "Research".

O painel mostra a **credencial** (`chk_…`) uma única vez: copie e guarde num lugar seguro até o passo 4. Se ela se perder, use **Rotacionar credencial** e refaça o passo 4.

### 3. Dê ao app o que ele precisa

Na tela do app, no Chancela:

- **Sites deste app:** o endereço do Research, só a origem, sem caminho (`https://research.SUA-CONTA.workers.dev`). Cadastre todos os endereços pelos quais ele é aberto. Para rodar no computador com `npm run dev`, cadastre também `http://localhost:3000`.
- **Permissões por prop:** marque **leitura** em `role`. Nenhuma escrita.
- **Permitir tokens de API pessoais para este app:** marque. É como o blog, os scripts e os agentes de IA usam a API.
- **Poderes extras** (listar, criar, desativar e remover usuários): nenhum.

### 4. Cadastre as variáveis no Worker

| Onde o Research roda | Como cadastrar |
|---|---|
| Cloudflare, publicado pelo Git | No painel: **Workers & Pages** → o Worker → **Settings** → **Variables and Secrets** → **Add** → tipo **Secret** → nome e valor → **Deploy**. Uma vez para cada variável |
| Cloudflare, publicado pelo terminal | `npm run secret set CHANCELA_URL` e `npm run secret set CHANCELA_API_KEY`, no terminal logado na Cloudflare. O valor é digitado num campo oculto e o comando diz para onde foi |
| No seu computador (`npm run dev`) | Os mesmos dois comandos. O valor fica só em `.dev.vars`, que não entra no git |

O que é cadastrado no painel continua lá a cada novo deploy.

#### Um domínio que só encaminha

Se as pessoas abrem o Research por um domínio que só **encaminha** para o Worker, o Worker enxerga o próprio endereço como `…workers.dev`, e é esse que ele informaria ao Chancela: depois do login, a pessoa seria devolvida ao endereço errado. Nesse caso cadastre também `PUBLIC_ORIGIN`, com o endereço que aparece no navegador (só o site, sem nada depois). É ele que deve estar em *Sites deste app*.

Um domínio ligado direto no Worker (**Settings → Domains & Routes**) não precisa disso.

### 5. Confira

Abra o Research numa janela anônima e clique em **Entrar**. O esperado:

1. você é levado ao Chancela e entra com a conta Google;
2. volta para a mesma página do Research, com seu e-mail no topo;
3. o endereço fica limpo, sem `chancela_code`;
4. se o seu `role` for `funcionario` ou `administrador`, aparece **Novo bucket**.

## Tokens de API

Cada pessoa cria os seus no próprio perfil do Chancela (`/me`), para o app Research. O token (`cht_…`) vai no cabeçalho `Authorization: Bearer cht_…` e vale o que vale o `role` do dono. O rodapé do Research tem o link para essa página quando você está logado.

## Um Worker chamando outro

O Research e o Chancela são dois Workers, em geral na mesma conta da Cloudflare. Por padrão, a Cloudflare **bloqueia** a chamada de um Worker a outro da mesma conta pelo endereço público (erro 1042).

Por isso o Worker é publicado com a opção `global_fetch_strictly_public`. Ela está em `wrangler.jsonc`, em `compatibility_flags`, e quem a escreve lá é `engine/tools/config.ts`.

> [!WARNING]
> `npm run update` troca a pasta `engine/` pela versão mais nova do Redoma, que não tem essa opção. Depois de um update, confira que `compatibility_flags` continua em `wrangler.jsonc`; se sumiu, recoloque as linhas em `engine/tools/config.ts` (o `git diff` mostra quais) antes de publicar.

## Sair e tirar o acesso

- **Sair:** o link **Sair** encerra o acesso ao Research neste navegador. A sessão no Chancela continua aberta: num computador compartilhado, saia também de lá.
- **Tirar o acesso de alguém:** desative a pessoa no Chancela, ou mude o `role` dela. Vale na requisição seguinte: o Research pergunta ao Chancela toda vez.
- **Trocar a credencial:** em **Rotacionar credencial**, no Chancela. A antiga para de valer na hora; refaça o passo 4 com a nova.

## Quando algo não funciona

| O que aparece | Causa | O que fazer |
|---|---|---|
| **O login não está disponível**, com "Falta configurar: …" | A variável citada não existe no Worker, ou o valor não tem a forma esperada (`CHANCELA_URL` sem `https://`, `CHANCELA_API_KEY` que não começa com `chk_`) | Passo 4 |
| **O login não está disponível**, com "O Chancela recusou este app" | A credencial está errada, foi rotacionada ou revogada; ou o endereço do Research não está nos **Sites deste app** | Passos 3 e 4 |
| **O login não está disponível**, com "O Chancela não respondeu" | O Chancela está fora do ar, ou o Research não consegue chamá-lo | Abra o endereço do Chancela. Se ele abre e o Research não fala com ele, veja "Um Worker chamando outro" |
| Entrei, mas não vejo **Novo bucket** | Seu `role` é `visitante` ou `aprovador`, ou o app não tem leitura na prop `role` | Passo 3, ou peça a mudança do seu perfil |
| A API responde `401 invalid_token` | O token expirou, foi revogado, é de outro app, ou tokens pessoais estão desligados para o Research | Passo 3; crie outro token no perfil do Chancela |
| A API responde `503 auth_unavailable` | O Research não conseguiu perguntar ao Chancela | As três primeiras linhas desta tabela |
| Uma página do Chancela: "Muitas entradas em pouco tempo" | O navegador está recusando cookies | Permita cookies para o endereço do Research |

O log do Worker (painel da Cloudflare → o Worker → **Logs**) registra o motivo de cada recusa do Chancela, sem nunca registrar a credencial.
