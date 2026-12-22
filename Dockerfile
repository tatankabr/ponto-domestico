FROM node:22-alpine
# poppler-utils: ler e separar os PDFs (recibo do eSocial, espelho do Doméstica App)
RUN apk add --no-cache poppler-utils
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data DOCS_DIR=/docs TZ_NAME=America/Fortaleza
WORKDIR /app
COPY package.json calc.js db.js docs.js espelho-pdf.js server.js ./
COPY public ./public
RUN mkdir -p /data /docs && chown node:node /data /docs
USER node
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:8080/api/health >/dev/null || exit 1
CMD ["node", "server.js"]
