# Research

Servidor web que guarda **buckets** (pastas com quaisquer arquivos) classificados por **temas** (tags de um catálogo mantido por administradores). É o backend da área de pesquisa e do blog institucional: o blog consome a API, e o próprio Research tem um painel de pesquisa e de edição.

O Research não sabe o que é um "post". Um blog é só conteúdo guardado em buckets; quem monta as páginas é o blog, buscando buckets pela API.

- **Login:** pelo [Chancela](https://github.com/NEWMOLJUD/Chancela). A configuração está em **[docs/chancela.md](docs/chancela.md)**.
- **Base:** [Redoma](https://github.com/Moljud-Open-Source/Redoma), TypeScript sem dependências de runtime, publicado em Cloudflare Workers. O manual dos comandos está em [redoma/README.md](redoma/README.md).

## Rodar

```bash
npm install
```

```bash
npm run dev
```

```bash
npm run test
```

Sem os segredos do Chancela o Research roda e serve a leitura pública; para entrar e criar buckets, siga [docs/chancela.md](docs/chancela.md).

## Quem pode o quê

| Quem | Pode |
|---|---|
| Sem login, ou `role` = `visitante` ou `aprovador` | Ler e pesquisar buckets públicos. Quem entrou, com qualquer `role`, também salva as suas buscas |
| `role` = `funcionario` | O anterior, criar buckets e editar os seus |
| `role` = `administrador` | Ver, editar e criar qualquer bucket; adicionar e remover tags do catálogo, e dizer se cada uma é pública ou privada |

Toda listagem e busca é filtrada no servidor. Um bucket privado de outra pessoa responde `404`, como se não existisse.

**Tags públicas e privadas.** Uma tag pública aparece para qualquer pessoa. Uma tag privada só existe para a equipe (`funcionario` e `administrador`): para quem é de fora ela não está no catálogo, não aparece nos buckets (mesmo nos públicos) e uma busca por ela não encontra nada. Toda tag nasce pública, a não ser que o administrador a crie privada.

## Painel

| Endereço | Tela |
|---|---|
| `/` | Início, no estilo de um buscador. Com `?q=`, `?tag=` e os outros filtros, vira a busca de buckets: é a única tela que lista buckets. Filtra por texto, temas (todas as tags do catálogo que a pessoa pode ver), quem pode ver, autor ("só os meus") e datas |
| `/b/:slug` | O bucket: dados, tags e arquivos. Para quem pode editar, envio por arrastar e soltar |
| `/novo`, `/b/:slug/editar` | Criar, editar e remover bucket, e escolher a imagem opcional que o identifica (o painel a reduz antes de enviar) |
| `/tags` | Catálogo de tags (administrador): criar, remover e tornar pública ou privada |
| `/entrar`, `/sair` | Entrar pelo Chancela e sair |

**Buscas customizadas.** Quem entrou pode dar um nome a uma busca (o texto e os filtros do momento) com **Salvar esta busca**. As buscas salvas ficam no menu **Buscas customizadas**, na barra do topo, e na página inicial; cada pessoa vê só as suas. Uma busca salva guarda os filtros, não os resultados: abrir é buscar de novo. Salvar com um nome já usado troca a busca antiga.

## API

Base: `/api/v1`. **Tudo vai na URL**, como trecho do caminho ou como query param, inclusive em `POST` e `PATCH`. A credencial é a exceção: vai no cabeçalho, nunca na URL. O corpo só é usado no `PUT` de arquivo, com os bytes do arquivo.

### Credencial

```bash
curl "https://SEU-RESEARCH/api/v1/buckets?tag=blog" -H "Authorization: Bearer $RESEARCH_TOKEN"
```

O token é um token pessoal do Chancela (`cht_…`), criado no perfil de cada pessoa, e vale o `role` do dono. Sem credencial, a API responde só o que é público. O painel, no navegador, usa o cookie de sessão; por isso toda escrita feita com cookie exige o cabeçalho `X-Vault-Request: 1` (proteção contra CSRF). Com token esse cabeçalho não é necessário.

A API não responde CORS: o blog chama do servidor dele. Imagens de buckets públicos funcionam direto em um `<img src="…">` de qualquer site.

### Rotas

| Rota | Faz |
|---|---|
| `GET /buckets` | Busca de buckets. Filtros: `q` (título, descrição e nome de arquivo, sem diferenciar maiúsculas e acentos), `tag` (repetível; `tag_mode=all` ou `any`), `owner` (e-mail, ou `me`), `author` (e-mail, ou `me`), `vault` (só para a equipe), `visibility`, `created_from`, `created_to`, `updated_from`, `updated_to` |
| `GET /buckets/:id` | Um bucket. `:id` é o `id` ou o `slug` |
| `POST /buckets` | Cria. Campos: `title` (obrigatório, até 200), `description` (até 2000), `visibility` (`public` ou `private`; padrão `private`), `tag` (repetível), `author` (e-mail, ou `me`; padrão: quem cria), `created_at` (padrão: agora), `slug` (padrão: tirado do título) e `vault`. Com `slug`, o bucket nasce com esse slug ou não nasce: se já existe, responde `409 slug_taken` |
| `PATCH /buckets/:id` | Edita os campos enviados. Enviar `tag` troca todas as tags; `tag=` vazio tira todas. `author=` vazio devolve a autoria ao dono; `vault=` vazio tira o bucket do vault. O `slug` não muda |
| `DELETE /buckets/:id` | Remove o bucket e os arquivos, em definitivo |
| `GET /buckets/:id/image` | Serve a imagem do bucket (a fotinha que o identifica nas listagens). 404 se não tiver |
| `PUT /buckets/:id/image` | Define ou troca a imagem (corpo = bytes). PNG, JPEG, WebP, GIF ou AVIF, até 2 MB. Não conta como arquivo do bucket |
| `DELETE /buckets/:id/image` | Tira a imagem |
| `GET /buckets/:id/files` | Arquivos do bucket. Filtros: `q` (nome), `prefix` (subpasta), `content_type` (`image/` pega todas as imagens) |
| `GET /buckets/:id/files/*path` | Serve o arquivo no seu formato. `?download=1` força o download |
| `GET /buckets/:id/sha/*path` | Os dados do arquivo, com o `sha256` do conteúdo, sem o conteúdo. Para envio em lote: compare com o SHA local e envie só o que mudou |
| `PUT /buckets/:id/files/*path` | Envia o arquivo (corpo = bytes, tipo no `Content-Type`). Até 50 MB. Substitui se já existir |
| `DELETE /buckets/:id/files/*path` | Remove o arquivo |
| `GET /tags` | Catálogo das tags que quem pergunta pode ver, cada uma com `name`, `visibility` e `buckets` (a contagem dos buckets visíveis a quem pergunta); filtros `q` e `visibility` |
| `POST /tags/:name` | Adiciona a tag (só `administrador`). `visibility`: `public` (padrão) ou `private`. Se a tag já existe, nada muda |
| `PATCH /tags/:name` | Troca a `visibility` da tag (só `administrador`) |
| `DELETE /tags/:name` | Remove a tag (só `administrador`) e a tira de todos os buckets |
| `GET /searches` | As buscas salvas de quem pergunta (exige credencial). Cada uma tem `id`, `name`, `query` (os filtros, prontos para `GET /buckets?…`) e `url` (a busca no painel) |
| `POST /searches` | Salva uma busca: `name` (obrigatório, até 60) e os filtros de `GET /buckets`, mais `sort` e `order`. Com um nome que a pessoa já usou, troca a busca (`200`); senão cria (`201`). Até 50 por pessoa |
| `DELETE /searches/:id` | Remove uma busca salva |
| `GET /me` | Quem é o dono da credencial e o que pode fazer |

Datas dos filtros: `2026-12-31` ou ISO completo (`2026-12-31T15:00:00Z`).

### Paginação

Igual em todas as listagens.

- Parâmetros: `page` (a partir de 1), `page_size` (padrão 20, máximo 100), `sort` e `order` (`asc` ou `desc`).
- `sort` aceita, em buckets: `created_at`, `updated_at`, `title`, `size`. Em arquivos: `path`, `name`, `size`, `created_at`. Em tags: `name`, `count`, `created_at`.
- Resposta: `{ "items": [...], "page", "page_size", "total", "total_pages" }`.
- `GET /buckets?include=files&files_page_size=N` devolve, em cada bucket, os primeiros N arquivos em `files` (o total está em `files_total`), para listar posts sem uma chamada por bucket.

### Formatos

```json
{
  "id": "k3x9ab7xq2mn", "slug": "relatorio-anual", "title": "Relatório Anual", "description": "…",
  "visibility": "public", "owner_email": "ana@empresa.com", "author_email": "bia@empresa.com", "vault": null, "tags": ["financeiro"],
  "created_at": "2026-12-07T12:00:00.000Z", "updated_at": "2026-12-07T12:30:00.000Z",
  "files_total": 3, "files_size": 48213, "url": "https://SEU-RESEARCH/b/relatorio-anual",
  "image_url": "https://SEU-RESEARCH/api/v1/buckets/k3x9ab7xq2mn/image?v=1796646600000",
  "image_sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08", "can_edit": false
}
```

- **`owner_email` e `author_email`.** O dono é quem criou o bucket e quem pode editá-lo. O autor é só o nome de quem escreveu o conteúdo: é o dono, a não ser que um administrador indique outra pessoa com `author`. Só administradores definem um autor diferente de si mesmos.
- **`created_at`** é a data de criação: a do envio, ou a que foi dita em `created_at` (`2026-12-31` ou ISO completo).
- **`image_sha256`** é o SHA-256 da imagem do bucket, ou `null` se ele não tem imagem.
- **`vault`** é explicado em [Vaults](#vaults). Só a equipe (`funcionario` e `administrador`) o vê: para os outros vem `null`.

```json
{ "path": "imagens/capa.png", "name": "capa.png", "size": 20480, "content_type": "image/png",
  "created_at": "2026-12-07T12:30:00.000Z", "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  "url": "https://SEU-RESEARCH/api/v1/buckets/k3x9ab7xq2mn/files/imagens/capa.png" }
```

`sha256` é o SHA-256 do conteúdo, em hexadecimal: o mesmo que `sha256sum arquivo` mostra. Vem em toda listagem de arquivos e na resposta do `PUT`, então um envio em lote confere um bucket inteiro com uma chamada. Arquivos enviados antes de o campo existir aparecem com `sha256: null` até alguém pedir `GET /buckets/:id/sha/*path`, que calcula e guarda.

```json
{ "name": "financeiro", "visibility": "public", "buckets": 4, "created_at": "2026-12-07T12:00:00.000Z" }
```

Erros: `{ "error": "codigo", "message": "…" }`. Os códigos: `invalid_param`, `invalid_path`, `invalid_image`, `unknown_tag`, `slug_taken`, `too_many_searches`, `unauthorized`, `invalid_token`, `forbidden`, `csrf`, `not_found`, `file_too_large`, `auth_unavailable`.

### Vaults

Um **vault** é um repositório git que guarda buckets em pastas e os envia para o Research a cada push, mandando só os arquivos que mudaram. O modelo é o [git-research-vault-template](https://github.com/NEWMOLJUD/git-research-vault-template). Para o Research, um vault é só um nome que o repositório dá a si mesmo (`area/repositorio`), guardado no campo `vault` de cada bucket que ele envia. O que um vault usa da API:

- `POST /buckets?slug=…&vault=…`: o nome da pasta vira o slug, e é por ele que o vault reencontra o bucket.
- `GET /buckets?vault=…&include=files&files_page_size=100`: todos os buckets do vault com o `sha256` de cada arquivo, em poucas chamadas.
- `sha256` dos arquivos e `image_sha256` do bucket: o que é igual ao que está no repositório não é enviado de novo.

Quem cria um bucket pode marcá-lo com um `vault`. Em um bucket que já existe, só um administrador marca (é dizer que aquele repositório pode trocar os arquivos dele); o dono pode desmarcar com `vault=` vazio. Um bucket feito pelo painel tem `vault: null` e nenhum vault mexe nele.

### Arquivos servidos pelo formato

Cada arquivo é entregue com o `Content-Type` do envio (a extensão é a reserva): HTML abre como site, PDF abre no leitor do navegador, imagem, áudio e vídeo são exibidos, e o resto é baixado. Caminhos relativos funcionam: um HTML pode referenciar CSS, JS e imagens do mesmo bucket.

Como HTML enviado por um usuário executa script, HTML, SVG e XML são servidos com `Content-Security-Policy: sandbox allow-scripts`, para não agirem com a sessão de quem abre.

## Onde ficam os dados

- **Um banco central** (`research`, SQLite): os dados dos buckets, as tags, o índice de todos os arquivos de todos os buckets e as buscas salvas de cada pessoa. Toda busca é uma consulta a esse banco.
- **Armazenamento de arquivos** (R2 na Cloudflare, `.data/` no computador): o conteúdo, em `buckets/<id>/<caminho>`, e a imagem de cada bucket, em `images/<id>`.

## Limites conhecidos

- **HTML em bucket privado** abre, mas não carrega CSS, JS e imagens relativos: o isolamento que protege a sessão de quem abre também impede o envio do cookie. Em bucket público funciona.
- **Vídeo e áudio** são entregues inteiros, sem suporte a saltar para um ponto do arquivo antes de ele carregar.
- **Remover bucket** apaga os arquivos em definitivo; não há lixeira nem versões. O conteúdo some do armazenamento em até alguns minutos (40 arquivos por minuto).
- **Arquivos públicos** podem ficar até 60 segundos no cache do navegador depois de alterados ou de o bucket virar privado.
- **Com o Chancela fora do ar**, só a leitura pública funciona.
- Não há compartilhamento de bucket privado com pessoas específicas, nem busca dentro do conteúdo dos arquivos.
- O app usa R2 (precisa estar ligado na conta da Cloudflare) e um dos cinco Cron Triggers da conta.
