# App iOS da The Bag Room

O app é o site www.thebagroom.com.br dentro de um app nativo para iPhone (Capacitor).
Qualquer mudança no site aparece no app na hora, sem precisar publicar nova versão.

O que o app tem além do site:
- ícone e abertura (splash) com a marca;
- tela própria "Sem conexão" com a tipografia da marca quando a internet cai;
- pagamento do Mercado Pago dentro do app (volta sozinho para o pedido);
- links de WhatsApp, Instagram e TikTok abrem nos apps correspondentes;
- o site reconhece o app pelo user agent `TheBagRoomApp` (útil no Analytics).

O build é feito num Mac do GitHub, então não precisa ter Mac.

## Passo a passo da primeira publicação

### 1. Conta Apple Developer (uma vez)
- Entrar em developer.apple.com/programs e assinar o Apple Developer Program (US$ 99/ano).
  Como empresa (CNPJ) o nome da loja aparece como vendedora; precisa de número D-U-N-S.
- Anotar o **Team ID** (developer.apple.com > Account > Membership details).

### 2. Registrar o identificador do app
- developer.apple.com > Certificates, Identifiers & Profiles > Identifiers > **+** > App IDs > App.
- Description: `The Bag Room` · Bundle ID (Explicit): `br.com.thebagroom.app`.

### 3. Criar o app na App Store Connect
- appstoreconnect.apple.com > Apps > **+** > New App.
- Plataforma iOS · Nome: `The Bag Room` · Idioma: Português (Brasil) · Bundle ID: `br.com.thebagroom.app` · SKU: `thebagroom-ios`.

### 4. Criar a chave de API (para o GitHub enviar o app)
- App Store Connect > Users and Access > Integrations > App Store Connect API > Team Keys > **+**.
- Nome: `GitHub` · Acesso: **Admin** (precisa ser Admin para criar os certificados automaticamente).
- Baixar o arquivo `AuthKey_XXXXXXXX.p8` (só dá para baixar uma vez) e anotar **Key ID** e **Issuer ID**.

### 5. Colocar os dados no GitHub
GitHub > repositório thebagroom > Settings > Secrets and variables > Actions > New repository secret:

| Nome | Valor |
|---|---|
| `APPLE_TEAM_ID` | Team ID do passo 1 |
| `ASC_KEY_ID` | Key ID do passo 4 |
| `ASC_ISSUER_ID` | Issuer ID do passo 4 |
| `ASC_KEY_P8` | o conteúdo inteiro do arquivo .p8 (abrir no Bloco de Notas e copiar tudo) |

### 6. Gerar o app
- GitHub > Actions > **App iOS (TestFlight)** > Run workflow (versão `1.0.0`).
- Leva uns 10–15 minutos. Depois o build aparece em App Store Connect > TestFlight.
- Para testar no seu iPhone: instalar o app **TestFlight** e se adicionar como testadora interna.

### 7. Enviar para revisão da Apple
Na página do app na App Store Connect, preencher:
- Capturas de tela de iPhone 6,9" (1320 × 2868) — pelo menos 3;
- Descrição, palavras-chave, URL de suporte (`https://www.thebagroom.com.br`) e
  URL da política de privacidade (`https://www.thebagroom.com.br/politica-de-privacidade.html`);
- App Privacy (dados coletados: nome, e-mail, telefone, endereço, documentos, compras);
- Categoria: Compras (Shopping) · Classificação etária: 4+;
- Escolher o build do TestFlight e clicar em **Enviar para revisão**.

### Novas versões
O conteúdo do site atualiza sozinho. Só precisa rodar o workflow de novo (com versão maior, ex.: `1.0.1`)
quando mudar algo do app em si (ícone, splash, configurações).
