# Ponto Doméstico

Controle de jornada de empregadas domésticas (LC 150/2015), como PWA instalável.
Node 22 sem dependências externas, banco SQLite (`node:sqlite`).

- Empregada: celular pareado por código de uso único, PIN próprio e digital (WebAuthn).
- Empregador: espelho mensal, ajustes com motivo (nada é apagado), ocorrências,
  feriados, fechamento do mês com hash SHA-256 e aceite da empregada.
- Cálculo: banco de horas dentro do mês, 100% em repouso e feriado, hora noturna
  reduzida, intervalo não concedido e alertas de interjornada.

## Aviso

Software livre, sem garantia (licença MIT). Não é assessoria jurídica nem
contábil. As regras de cálculo refletem uma escolha de quem o escreveu: banco
de horas compensado dentro do mês, saldo positivo pago como extra a 50% e
negativo desconsiderado (ou descontado, na configuração), domingo e feriados
a 100%. Confira se elas valem para o seu contrato e para a sua convenção antes
de usar o espelho como base de pagamento. O código não foi homologado nem
registrado como REP; avalie você a aplicação da Portaria MTP 671/2021.

Instalação e regras: [COMO-INSTALAR.md](COMO-INSTALAR.md). Compose: [compose-ponto.yml](compose-ponto.yml).

```bash
npm test          # testes do cálculo e do Cloudflare Access
DATA_DIR=/tmp/ponto COOKIE_SECURE=false node server.js   # teste local na porta 8080
```
