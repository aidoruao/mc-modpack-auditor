import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { auditForensics } from "../src/5_forensics_auditor.ts";

// Death Backup 5.0 (1.21.1 NeoForge) writes backups to
//   saves/<world>/data/deathbackup/<lowercase player>/<YYYYMMDDHHMMSS>.txt
// (observed live 2026-12-27: saves/11A ACTIVE/data/deathbackup/nonobo472/20261227191751.txt).
// Older builds write saves/<world>/deathbackup/*.txt. Stage 5 must see both and pick the newest
// by the YYYYMMDDHHMMSS filename timestamp, not by path.

function makeInstance(extra?: (saveDir: string) => void): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-forensics-deathbackup-"));
  const save = path.join(root, "saves", "11A ACTIVE");
  mkdirSync(path.join(save, "data", "deathbackup", "nonobo472"), { recursive: true });
  writeFileSync(
    path.join(save, "data", "deathbackup", "nonobo472", "20261227191751.txt"),
    "'0' : '{count:1,id:\"minecraft:torch\"}',\ndeathbackup:experience=113\n",
  );
  mkdirSync(path.join(root, "logs"), { recursive: true });
  writeFileSync(path.join(root, "logs", "latest.log"), "");
  if (extra) extra(save);
  return root;
}

test("Stage 5 finds Death Backup 5.0 files under data/deathbackup/<player>/*.txt", () => {
  const instance = makeInstance();
  const report = auditForensics(instance, { includeArchived: false });
  const save = report.saves.find((s) => s.save === "11A ACTIVE");
  assert.ok(save);
  assert.equal(save.has_deathbackup, true);
  assert.equal(save.deathbackup_file_count, 1);
  assert.equal(save.latest_backup?.file, "data/deathbackup/nonobo472/20261227191751.txt");
  const expectedBytes = Buffer.byteLength("'0' : '{count:1,id:\"minecraft:torch\"}',\ndeathbackup:experience=113\n");
  assert.equal(save.latest_backup?.bytes, expectedBytes);
  assert.equal(report.notes.some((n) => n.startsWith("No deathbackup")), false);
});

test("Stage 5 picks the newest timestamp even when a legacy deathbackup/ file is newer than data/", () => {
  const instance = makeInstance((save) => {
    mkdirSync(path.join(save, "deathbackup"), { recursive: true });
    writeFileSync(path.join(save, "deathbackup", "20261227191752.txt"), "legacy");
  });
  const report = auditForensics(instance, { includeArchived: false });
  const save = report.saves.find((s) => s.save === "11A ACTIVE");
  assert.ok(save);
  assert.equal(save.deathbackup_file_count, 2);
  assert.equal(save.latest_backup?.file, "deathbackup/20261227191752.txt");
  assert.equal(save.latest_backup?.bytes, 6);
});

test("Stage 5 picks the newer data/ backup over an older legacy deathbackup/ file", () => {
  const instance = makeInstance((save) => {
    mkdirSync(path.join(save, "deathbackup"), { recursive: true });
    writeFileSync(path.join(save, "deathbackup", "20261224120000.txt"), "older legacy");
  });
  const report = auditForensics(instance, { includeArchived: false });
  const save = report.saves.find((s) => s.save === "11A ACTIVE");
  assert.ok(save);
  assert.equal(save.deathbackup_file_count, 2);
  assert.equal(save.latest_backup?.file, "data/deathbackup/nonobo472/20261227191751.txt");
});

test("Stage 5 picks the newest backup across multiple player directories", () => {
  const instance = makeInstance((save) => {
    const other = path.join(save, "data", "deathbackup", "aa_other");
    mkdirSync(other, { recursive: true });
    writeFileSync(path.join(other, "20261231000000.txt"), "newer other player");
  });
  const report = auditForensics(instance, { includeArchived: false });
  const save = report.saves.find((s) => s.save === "11A ACTIVE");
  assert.ok(save);
  assert.equal(save.deathbackup_file_count, 2);
  assert.equal(save.latest_backup?.file, "data/deathbackup/aa_other/20261231000000.txt");
});

test("Stage 5 reports the no-deathbackup note when neither location exists", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-forensics-deathbackup-none-"));
  mkdirSync(path.join(root, "saves", "EMPTY"), { recursive: true });
  mkdirSync(path.join(root, "logs"), { recursive: true });
  writeFileSync(path.join(root, "logs", "latest.log"), "");
  const report = auditForensics(root, { includeArchived: false });
  assert.equal(report.saves[0]?.has_deathbackup, false);
  assert.equal(report.notes.some((n) => n.startsWith("No deathbackup")), true);
});
