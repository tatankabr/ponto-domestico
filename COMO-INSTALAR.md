# Ponto Doméstico: instalação

App web instalável (PWA) para registro de jornada das empregadas domésticas.
Roda num container só, com banco SQLite numa pasta de dados (`/data` dentro do container).
Serve qualquer computador ou NAS com Docker; os exemplos usam `/srv/ponto` como pasta e
Cloudflare Tunnel para o acesso externo com HTTPS (sem HTTPS a digital não funciona).

## 1. Pasta de dados

```bash
sudo mkdir -p /srv/ponto/data
sudo mkdir -p /srv/ponto/documentos
sudo chown 1000:1000 /srv/ponto/data /srv/ponto/documentos   # o mesmo UID/GID de "user:" no compose
```

A imagem `ghcr.io/tatankabr/ponto-domestico:latest` é pública e é gerada pelo
GitHub Actions deste repositório. Se preferir, gere a sua com `docker build -t ponto .`.

## 2. Compose e .env

1. Copie `compose-ponto.yml` para `/srv/ponto/docker-compose.yml` (ou cole o serviço no seu compose).
   Ajuste `TZ_NAME`, `user:` e `ADMIN_LOCAL_NETS` (a faixa da sua rede de casa).
2. Crie `/srv/ponto/.env` (os valores do Access saem do passo 3):

```
DOMINIO=seu-dominio.com.br
PONTO_ADMIN_USER=escolha-um-usuario
PONTO_ADMIN_PASSWORD=uma-senha-forte-de-10-ou-mais
CF_ACCESS_TEAM_DOMAIN=seutime.cloudflareaccess.com
PONTO_ACCESS_AUD=cole-aqui-o-Application-Audience-AUD-Tag
PONTO_ADMIN_EMAILS=seu-email-do-access@exemplo.com
```

`PONTO_ADMIN_USER` e `PONTO_ADMIN_PASSWORD` só valem no primeiro início (criam o
seu login). Depois, troque a senha pela aba Conta.

3. Suba:

```bash
cd /srv/ponto
docker compose pull ponto
docker compose up -d ponto
docker logs ponto
```

O log deve mostrar `Empregador: exige Cloudflare Access (...) ou rede local ...`.
Se aparecer "ATENÇÃO ... aberto a qualquer rede", faltou alguma variável.

## 3. Cloudflare: dois endereços

No Zero Trust › Networks › Tunnels › seu túnel › Public Hostname, crie os dois
apontando para o mesmo serviço `http://ponto:8080`:

| Hostname | Quem usa | Access |
|---|---|---|
| `ponto.SEU-DOMINIO` | empregadas | **sem** Access (se houver política `*.SEU-DOMINIO`, crie um Bypass só para ele) |
| `ponto-admin.SEU-DOMINIO` | você | **com** Access, política OTP só para o seu e-mail |

Na aplicação do Access de `ponto-admin.`, abra Overview e copie o
**Application Audience (AUD) Tag** para `PONTO_ACCESS_AUD`. O nome do time
(`seutime.cloudflareaccess.com`) está em Settings › Custom Pages.

O app confere a assinatura do token do Access em cada requisição do empregador.
Pelo endereço `ponto.` o login de empregador é recusado, mesmo com a senha certa.

Opcional: Security › WAF › Rate limiting rules (o plano gratuito tem uma regra):
para `ponto.SEU-DOMINIO`, 30 requisições a cada 10 s por IP, bloqueio de 1 min.

## 4. Primeiro uso

1. Abra `https://ponto-admin.SEU-DOMINIO`, passe pelo código do Access e entre
   em "Sou o empregador".
2. Aba **Conta**: seu nome (sai no espelho), cidade e regra do saldo negativo.
3. Aba **Empregadas**: cadastre cada uma (admissão e horas previstas por dia).
   Ao salvar, a ficha abre com o botão **Gerar código de ativação**.
4. Com o celular dela na mão: abrir `https://ponto.SEU-DOMINIO` no Chrome ›
   ⋮ › **Adicionar à tela inicial**. Abrir pelo ícone, tocar em "Ativar este
   celular", digitar o código (vale 10 min, uso único) e criar o PIN.
   No iPhone, faça a ativação já dentro do ícone instalado, não no Safari.
5. Em seguida o app oferece **Ativar a digital** (pede o PIN uma vez). Daí em
   diante ela bate o ponto encostando o dedo; o PIN fica como alternativa.
6. Aba **Feriados**: acrescente os estaduais e municipais.

## Segurança

- **Empregadas não têm senha.** O celular recebe uma chave aleatória de 256 bits
  no pareamento; você nunca conhece o PIN dela. Trocar de celular = gerar novo
  código; o aparelho anterior é desativado na hora.
- **Digital (WebAuthn/passkey):** cada batida é assinada pela chave guardada no
  chip do celular, liberada pela digital. A assinatura cobre o horário e o tipo
  da batida, e vale até para batida offline (conferida quando chega).
- **Bloqueio escalonado** (gravado no banco, não zera ao reiniciar): 5 erros
  bloqueiam por 15 min e cada novo erro dobra o tempo, até 24 h. Vale para PIN
  (por celular), digital, código de ativação (por IP e global) e login do
  empregador (por IP e por usuário). Errar o PIN não bloqueia a digital.
  Você desbloqueia o celular dela na ficha. Para o seu próprio login:
  `docker exec ponto node server.js --desbloquear`.
- **Esqueceu a sua senha:** `docker exec ponto node server.js --redefinir-senha USUARIO NOVASENHA`.

## 5. Backup

O app grava uma cópia consistente do banco por dia em
`data/backups/ponto-AAAA-MM-DD.db` (guarda 60 dias).
Inclua a pasta de dados no seu backup. Para restaurar, pare o
container e troque o `ponto.db` por uma dessas cópias (apague `ponto.db-wal` e
`ponto.db-shm`).

## 6. Atualizar o app

Cada alteração na `main` gera uma imagem nova em ~2 min. No NAS ela só entra com
`docker compose pull ponto && docker compose up -d ponto`, ou pela sua rotina
de atualização (Watchtower, script etc.). Os dados ficam fora da imagem.

## Documentos

Aba **Documentos**. O empregador envia e vê tudo. Cada empregada tem a própria aba
**Documentos** no celular e vê só os arquivos da pasta dela (a pasta é a do nome
curto do cadastro; se trocar o nome, renomeie a pasta também). Cada vez que ela abre
um arquivo fica registrado no Histórico.

Envio (empregador):

- **Recibo do eSocial:** mande o PDF do mês com todas as empregadas. O app lê o
  texto, pega só a "via do empregado" de cada uma e salva em
  `documentos/<empregada>/<ano>/<mês>/eSocial recibo AAAA-MM <empregada>.pdf`.
  Para casar o nome do recibo com a empregada, preencha no cadastro o
  "nome completo, como no eSocial" (sem ele, o app tenta pelas palavras do nome curto).
  Antes de salvar, ele mostra quem achou e deixa trocar.
- **Comprovantes de Pix:** escolha empregada, tipo (salário, férias, 13º...) e
  competência; o arquivo vira `Pix salário AAAA-MM <empregada>.pdf` (ou .jpg/.png).
  Nada é sobrescrito: um segundo arquivo igual ganha " (2)".
- A pasta `documentos` pode ser sincronizada (Syncthing, OneDrive etc.).
- **Importar do Doméstica App (temporário):** para quem migra no meio do mês.
  Mande o espelho em PDF de uma empregada; o app mostra os dias e importa só os
  que ainda não têm marcação no app novo, marcados com ⁱ.

## Salário e valores

No cadastro: salário, divisor (210 para 42 h semanais; 220 para 44 h) e
adicional de hora extra (50% salvo contrato). O espelho do empregador mostra
salário-hora, extras, **reflexo no DSR** (extras ÷ dias úteis do mês × domingos e
feriados do mês), repouso/feriado trabalhado em dobro, adicional noturno e
intervalo não concedido. A empregada não vê os valores.

## Feriados trabalhados

O cadastro do feriado não define pagamento. Se ela trabalhar num feriado, o
espelho pede a escolha **pago em dobro** (horas a 100%) ou **compensado** (o dia
conta como dia normal; lance a folga compensatória no dia em que ela folgar).
Enquanto houver feriado trabalhado sem escolha, essas horas ficam fora dos
totais e o mês não fecha.

## Regras de cálculo (resumo)

- **Saldo do dia** = trabalhado − previsto. O banco é compensado dentro do mês:
  saldo positivo no fim do mês = horas extras a 50%; negativo é desconsiderado
  (ou descontado, se você mudar na Conta). Nada passa para o mês seguinte.
- **100%**: trabalho no repouso semanal (domingo, configurável) e em feriado
  marcado como "pago em dobro". Sábado na 5x2 entra no banco (50%).
- **Noturno**: 22h às 5h, com hora reduzida de 52min30s; o espelho mostra as
  horas já reduzidas para o adicional de 20%.
- **Intervalo**: acima de 6h exige o mínimo configurado (60 min, ou 30 com acordo
  escrito); de 4h a 6h, 15 min. O que faltar aparece como intervalo não concedido.
- **Alertas**: batida ímpar, dia útil sem marcação, interjornada < 11h, jornada
  > 10h, intervalo acima do máximo (240 min para quem dorme no emprego).
- **Ocorrências**: folga, atestado, férias, abono e licença zeram o previsto do
  dia; falta mantém o previsto (fica negativo).
- O dia de hoje sem saída aparece "em andamento" e fica fora dos totais.

## Prova

- Nenhuma marcação é apagada. Correção = a original fica anulada (com autor,
  data e motivo) e uma nova é lançada marcada com `*`. As anuladas aparecem no
  rodapé do espelho.
- Marcações feitas sem internet ficam no celular e são enviadas depois,
  marcadas com `°` (horário do celular, limite de 7 dias).
- Cada marcação guarda IP e navegador; tudo vai para o Histórico.
- **Fechar mês** congela o espelho com um código SHA‑256. A empregada vê e
  responde "concordo" ou "discordo" com comentário; a resposta fica gravada
  com data e IP. Para mudar um mês fechado é preciso reabrir com motivo, o
  que gera nova versão.
- Imprimir / salvar PDF gera o espelho em A4 com campos de assinatura.
