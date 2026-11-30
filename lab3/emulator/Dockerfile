FROM node:24.21.0-slim

WORKDIR /app

COPY package.json ./
COPY src ./src

USER node

CMD ["node", "src/index.ts"]
