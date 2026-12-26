import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { validateTag, requireAbsent, releaseRecord } from "./component-release.mjs";

const config = JSON.parse(
  await readFile(resolve(import.meta.dirname, "../release/component.json"), "utf8"),
);
const webConfig = JSON.parse(
  await readFile(resolve(import.meta.dirname, "../release/web.json"), "utf8"),
);

test("component releases accept only their own explicit semantic version tags", () => {
  assert.equal(
    validateTag(config, config.tagPrefix + "1.2.3"),
    config.image + ":" + config.tagPrefix + "1.2.3",
  );
  assert.equal(
    validateTag(webConfig, webConfig.tagPrefix + "1.2.3"),
    webConfig.image + ":" + webConfig.tagPrefix + "1.2.3",
  );
  for (const value of [
    "v1.2.3",
    "latest",
    "main",
    config.tagPrefix + "1.2",
    config.tagPrefix + "1.2.3;echo bad",
    webConfig.tagPrefix + "1.2.3",
  ]) {
    assert.throws(() => validateTag(config, value));
  }
  assert.throws(() => validateTag(webConfig, config.tagPrefix + "1.2.3"));
});

test("immutable publish refuses existing tags and registry or authentication failures", () => {
  assert.doesNotThrow(() =>
    requireAbsent({ status: 1, stderr: "ERROR: registry/image:version: not found" }),
  );
  assert.throws(() => requireAbsent({ status: 0, stderr: "" }), /already exists/);
  for (const stderr of [
    "unauthorized: 404",
    "connection refused",
    "context deadline exceeded",
    "forbidden",
    "404 no such host",
  ]) {
    assert.throws(() => requireAbsent({ status: 1, stderr }));
  }
  assert.throws(() => requireAbsent({ error: new Error("no Docker") }));
});

test("release records pin one component with source, account contract, and migration metadata", () => {
  const record = releaseRecord(
    config,
    config.tagPrefix + "1.2.3",
    "a".repeat(40),
    "sha256:" + "b".repeat(64),
  );
  assert.equal(record.image, config.image + "@sha256:" + "b".repeat(64));
  assert.equal(record.accountsContract, 1);
  assert.equal(record.component, "blackjack-game");
  assert.equal(record.schemaRevision, "blackjack_001");
  assert.deepEqual(record.migrationCommand, [
    "python",
    "-m",
    "blackjack_server.schema",
    "upgrade",
  ]);
  assert.throws(() => releaseRecord(config, config.tagPrefix + "1.2.3", "main", "latest"));

  const webRecord = releaseRecord(
    webConfig,
    webConfig.tagPrefix + "1.2.3",
    "c".repeat(40),
    "sha256:" + "d".repeat(64),
  );
  assert.equal(webRecord.image, "ghcr.io/shmemcat/blackjack-web@sha256:" + "d".repeat(64));
  assert.equal(webRecord.component, "blackjack-web");
  assert.equal(webRecord.schemaRevision, null);
  assert.deepEqual(webRecord.migrationCommand, []);
});
