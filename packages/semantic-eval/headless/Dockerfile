FROM node:24.13.1-bookworm-slim
WORKDIR /runtime
COPY package.json package-lock.json ./
COPY packages/semantic-core/package.json packages/semantic-core/package.json
COPY packages/semantic-eval/package.json packages/semantic-eval/package.json
COPY packages/semantic-fullpage/package.json packages/semantic-fullpage/package.json
COPY packages/semantic-plugin/package.json packages/semantic-plugin/package.json
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY packages/semantic-core/src packages/semantic-core/src
COPY packages/semantic-core/schema packages/semantic-core/schema
COPY packages/semantic-plugin/src/sqlite-host.ts packages/semantic-plugin/src/sqlite-host.ts
COPY packages/semantic-eval/headless/*.mjs packages/semantic-eval/headless/
COPY packages/semantic-eval/headless/sqlite.ts packages/semantic-eval/headless/sqlite.ts
COPY packages/semantic-eval/headless/descriptions.ts packages/semantic-eval/headless/descriptions.ts
COPY packages/semantic-eval/headless/query-reference.ts packages/semantic-eval/headless/query-reference.ts
USER 65532:65532
ENTRYPOINT ["node", "/runtime/packages/semantic-eval/headless/runner.mjs"]
