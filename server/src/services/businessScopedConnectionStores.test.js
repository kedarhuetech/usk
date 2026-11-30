import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runWithBusinessContext } from "../utils/businessContext.js";
import { getMetaConnection, setMetaConnection } from "./metaConnectionStore.js";

test("Meta credentials and selections are isolated to each business context", async () => {
  const suffix = randomUUID();
  const businessA = `test-business-a-${suffix}`;
  const businessB = `test-business-b-${suffix}`;

  await runWithBusinessContext(businessA, async () => {
    setMetaConnection({ token: { accessToken: "tenant-a-token" }, user: { id: "tenant-a-user" } });
    await Promise.resolve();
    assert.equal(getMetaConnection().token.accessToken, "tenant-a-token");
  });

  await runWithBusinessContext(businessB, async () => {
    assert.equal(getMetaConnection().connected, false);
    assert.equal(getMetaConnection().token, null);
    assert.equal(getMetaConnection().user, null);
  });
});
