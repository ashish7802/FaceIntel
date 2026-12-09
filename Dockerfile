FROM node:22-slim

WORKDIR /app

# Install dependencies reproducibly from package-lock.json
COPY package.json package-lock.json ./
RUN npm ci

# Copy source and build production frontend bundle
COPY . .
RUN npm run build && npm prune --omit=dev

ENV NODE_ENV=production
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npx", "tsx", "server.ts"]
