import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

test("contains the complete localhost protocol runner", async () => {
  const [page, layout, packageJson, settlementRoute] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../package.json", import.meta.url), "utf8"),
    readFile(new URL("../app/api/settlement/route.ts", import.meta.url), "utf8"),
  ]);

  assert.match(page, /Q-Currency/);
  assert.match(page, /http:\/\/127\.0\.0\.1:8765/);
  assert.match(page, /\/prepare/);
  assert.match(page, /\/present/);
  assert.match(page, /\/route/);
  assert.match(page, /\/verify\/local/);
  assert.match(page, /How many possible recipients/);
  assert.match(page, /Prepare and lock Q-token/);
  assert.match(page, /Route, verify, and settle/);
  assert.match(page, /recipientCount.*2/);
  assert.match(page, /256/);
  assert.match(page, /multi_recipient_security\.png/);
  assert.match(page, /multi_recipient_scaling\.png/);
  assert.match(page, /4\.105 ms/);
  assert.match(page, /\/api\/settlement/);
  assert.match(page, /ibm_marrakesh/);
  assert.match(settlementRoute, /http:\/\/127\.0\.0\.1:8545/);
  assert.match(settlementRoute, /action: "prepare"/);
  assert.match(settlementRoute, /action: "redeem"/);
  assert.match(settlementRoute, /allAlternativesRejected/);
  assert.match(settlementRoute, /QCurrencySettlement\.json/);
  assert.match(layout, /Q-Currency Protocol Observatory/);
  assert.match(layout, /\/og\.png/);
  assert.match(packageJson, /"qcurrency-protocol-observatory"/);
  assert.match(packageJson, /"ethers"/);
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
  await access(new URL("../public/multi_recipient_security.png", import.meta.url));
  await access(new URL("../public/multi_recipient_scaling.png", import.meta.url));
  await assert.rejects(access(new URL("../.openai/hosting.json", import.meta.url)));
  await assert.rejects(access(new URL("../vite.config.ts", import.meta.url)));
  await assert.rejects(access(new URL("../worker/index.ts", import.meta.url)));
  await assert.rejects(access(new URL("../db/index.ts", import.meta.url)));
  await assert.rejects(access(new URL("../drizzle.config.ts", import.meta.url)));
  await assert.rejects(
    access(new URL("../examples/d1/app/api/notes/route.ts", import.meta.url)),
  );
});
