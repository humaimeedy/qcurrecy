import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

test("contains the complete localhost protocol runner", async () => {
  const [page, layout, packageJson] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
  ]);

  assert.match(page, /Q-Currency/);
  assert.match(page, /http:\/\/127\.0\.0\.1:8765/);
  assert.match(page, /\/prepare/);
  assert.match(page, /\/present/);
  assert.match(page, /\/route/);
  assert.match(page, /\/verify\/local/);
  assert.match(page, /Run live protocol/);
  assert.match(page, /ibm_marrakesh/);
  assert.match(layout, /Q-Currency Protocol Observatory/);
  assert.match(layout, /\/og\.png/);
  assert.match(packageJson, /"qcurrency-protocol-observatory"/);
  assert.match(packageJson, /"dev": "next dev"/);
  assert.doesNotMatch(
    packageJson,
    /vinext|wrangler|cloudflare|drizzle|react-loading-skeleton/i,
  );
});

test("retains the research figures and excludes hosting scaffolding", async () => {
  await access(new URL("../public/og.png", import.meta.url));
  await access(new URL("../public/protocol_evaluation.png", import.meta.url));
  await access(new URL("../public/system_performance.png", import.meta.url));
  await assert.rejects(access(new URL("../.openai/hosting.json", import.meta.url)));
  await assert.rejects(access(new URL("../vite.config.ts", import.meta.url)));
  await assert.rejects(access(new URL("../worker/index.ts", import.meta.url)));
  await assert.rejects(access(new URL("../db/index.ts", import.meta.url)));
  await assert.rejects(access(new URL("../drizzle.config.ts", import.meta.url)));
  await assert.rejects(
    access(new URL("../examples/d1/app/api/notes/route.ts", import.meta.url)),
  );
});
