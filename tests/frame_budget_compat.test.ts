import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CLI = path.join(REPO, "fixes-and-resolutions", "apply_resolutions.ts");
const JAR = path.join(REPO, "fixes-and-resolutions", "patches", "frame-budget-compat", "build", "frame-budget-compat-1.0.0.jar");

function sha(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function makeInstance(withMods = true): { instance: string; report: string; state: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), "mc-fbc-"));
  const instance = path.join(root, "instance");
  mkdirSync(path.join(instance, "mods"), { recursive: true });
  if (withMods) {
    writeFileSync(path.join(instance, "mods", "chunkanimatorneoforge-1.21.1-1.2.0.jar"), "ca");
    writeFileSync(path.join(instance, "mods", "spatial-gui-1.13.3-1.21.1-neoforge.jar"), "sg");
    writeFileSync(path.join(instance, "mods", "turbofps-1.9.0.jar"), "tf");
  }
  const report = path.join(root, "audit-report.json");
  writeFileSync(report, JSON.stringify({ schema_version: "1.7.0", instance: { path: instance }, shader_pipeline: {} }));
  return { instance, report, state: path.join(root, "state.json") };
}

function run(args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

test("frame-budget-compat: dry-run is applicable when the three target mods are enabled", () => {
  const f = makeInstance();
  const r = run(["--audit-report", f.report, "--state", f.state]);
  assert.equal(r.status, 0, r.out);
  assert.ok(r.out.includes("[6/6] frame-budget-compat"), r.out);
  assert.ok(r.out.includes("status: APPLICABLE"), r.out);
  assert.equal(existsSync(path.join(f.instance, "mods", "frame-budget-compat-1.0.0.jar")), false);
});

test("frame-budget-compat: apply installs the registry-sha jar and revert removes it", () => {
  const f = makeInstance();
  const a = run(["--audit-report", f.report, "--state", f.state, "--apply"]);
  assert.equal(a.status, 0, a.out);
  const target = path.join(f.instance, "mods", "frame-budget-compat-1.0.0.jar");
  assert.equal(existsSync(target), true);
  assert.equal(sha(target), sha(JAR));
  const rv = run(["--revert", "--state", f.state]);
  assert.equal(rv.status, 0, rv.out);
  assert.equal(existsSync(target), false);
});

test("frame-budget-compat: refused when a target mod is missing", () => {
  const f = makeInstance(false);
  const r = run(["--audit-report", f.report, "--state", f.state]);
  assert.ok(r.out.includes("status: REFUSED"), r.out);
  assert.ok(r.out.includes("no ChunkAnimator jar in mods/"), r.out);
});

test("frame-budget-compat: jar sha matches registry and carries the governor + item/XP cadence + refill gate + client cadence mixins (v1.7.0)", (t) => {
  assert.ok(existsSync(JAR), `built jar missing: ${JAR}`);
  const registry = JSON.parse(readFileSync(path.join(REPO, "fixes-and-resolutions", "registry.json"), "utf8")) as {
    fixes: Array<{ id: string; jar_sha256?: string }>;
  };
  const entry = registry.fixes.find((f) => f.id === "frame-budget-compat");
  assert.ok(entry !== undefined, "registry entry frame-budget-compat missing");
  assert.equal(sha(JAR), entry.jar_sha256);
  const listing = spawnSync("unzip", ["-Z1", JAR], { encoding: "utf8" });
  assert.equal(listing.status, 0, listing.stderr);
  assert.ok(listing.stdout.split(/\r?\n/).includes("framebudgetcompat/mixin/FluidTickGovernorMixin.class"), "jar must contain FluidTickGovernorMixin.class");
  const mixinsJson = spawnSync("unzip", ["-p", JAR, "framebudgetcompat.mixins.json"], { encoding: "utf8" });
  assert.equal(mixinsJson.status, 0, mixinsJson.stderr);
  assert.ok(mixinsJson.stdout.includes('"FluidTickGovernorMixin"'), "mixins.json must list FluidTickGovernorMixin");
  assert.ok(listing.stdout.split(/\r?\n/).includes("framebudgetcompat/mixin/GoalSelectorTickCadenceMixin.class"), "jar must contain GoalSelectorTickCadenceMixin.class");
  assert.ok(mixinsJson.stdout.includes('"GoalSelectorTickCadenceMixin"'), "mixins.json must list GoalSelectorTickCadenceMixin");
  assert.ok(listing.stdout.split(/\r?\n/).includes("framebudgetcompat/mixin/LevelChunkSectionMetaMixin.class"), "jar must contain LevelChunkSectionMetaMixin.class");
  assert.ok(mixinsJson.stdout.includes('"LevelChunkSectionMetaMixin"'), "mixins.json must list LevelChunkSectionMetaMixin");
  assert.ok(listing.stdout.split(/\r?\n/).includes("framebudgetcompat/mixin/TurboCullingMetaSolidMixin.class"), "jar must contain TurboCullingMetaSolidMixin.class");
  assert.ok(mixinsJson.stdout.includes('"TurboCullingMetaSolidMixin"'), "mixins.json must list TurboCullingMetaSolidMixin");
  for (const c of ["framebudgetcompat/section/FbcSectionMeta.class", "framebudgetcompat/section/MetaClassifier.class", "framebudgetcompat/section/FbcWorkerPool.class"]) assert.ok(listing.stdout.split(/\r?\n/).includes(c), `jar must contain ${c}`);
  assert.ok(listing.stdout.split(/\r?\n/).includes("framebudgetcompat/mixin/ItemTickCadenceMixin.class"), "jar must contain ItemTickCadenceMixin.class");
  assert.ok(listing.stdout.split(/\r?\n/).includes("framebudgetcompat/mixin/XpOrbTickCadenceMixin.class"), "jar must contain XpOrbTickCadenceMixin.class");
  assert.ok(mixinsJson.stdout.includes('"ItemTickCadenceMixin"'), "mixins.json must list ItemTickCadenceMixin");
  assert.ok(mixinsJson.stdout.includes('"XpOrbTickCadenceMixin"'), "mixins.json must list XpOrbTickCadenceMixin");
  assert.ok(listing.stdout.split(/\r?\n/).includes("framebudgetcompat/mixin/InfiniteBiomeRefillGateMixin.class"), "jar must contain InfiniteBiomeRefillGateMixin.class");
  assert.ok(mixinsJson.stdout.includes('"InfiniteBiomeRefillGateMixin"'), "mixins.json must list InfiniteBiomeRefillGateMixin");
  for (const name of [
    "ClientEntityTickCadenceMixin",
    "BetterBreakingTickCadenceMixin",
    "AstralFxTickCadenceMixin",
    "AdpotherSmogCadenceMixin",
    "Weather2TickCadenceMixin",
    "VetturaDynamicLightsGridCadenceMixin",
    "SporeParticleTickCadenceMixin",
    "BloodParticleTickCadenceMixin",
  ]) {
    assert.ok(listing.stdout.split(/\r?\n/).includes(`framebudgetcompat/mixin/${name}.class`), `jar must contain ${name}.class`);
    assert.ok(mixinsJson.stdout.includes(`"${name}"`), `mixins.json must list ${name}`);
  }
  const modsToml = spawnSync("unzip", ["-p", JAR, "META-INF/neoforge.mods.toml"], { encoding: "utf8" });
  assert.equal(modsToml.status, 0, modsToml.stderr);
  assert.ok(modsToml.stdout.includes(`version="2.1.0"`), "mods.toml must declare version 2.1.0");
  const jp = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.FluidTickGovernorMixin"], { encoding: "utf8" });
  if (jp.error !== undefined && (jp.error as NodeJS.ErrnoException).code === "ENOENT") {
    t.skip("javap not on PATH");
    return;
  }
  assert.equal(jp.status, 0, jp.stderr);
  const text = jp.stdout;
  assert.ok(text.includes('method=["tickFluid(Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/material/Fluid;)V"]'), "must target ServerLevel#tickFluid(BlockPos, Fluid)");
  assert.ok(text.includes('value="HEAD"') && text.includes("cancellable=true"), "HEAD inject must be cancellable");
  assert.ok(text.includes('value="RETURN"'), "RETURN inject must measure elapsed time");
  assert.ok(text.includes("ConstantValue: long 4000000l"), "budget constant must be 4 ms (4000000 ns)");
  assert.ok(text.includes("scheduleTick:(Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/material/Fluid;I)V"), "deferred ticks must be re-scheduled via scheduleTick");
  assert.ok(text.includes("getTickDelay:"), "reschedule delay must come from Fluid#getTickDelay");
  assert.ok(text.includes("java/lang/Throwable"), "fail-open catch must be present");
});

test("frame-budget-compat: ItemEntity and ExperienceOrb cadence mixins (1 tick in 4, counters compensated)", (t) => {
  const jp = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.ItemTickCadenceMixin"], { encoding: "utf8" });
  if (jp.error !== undefined && (jp.error as NodeJS.ErrnoException).code === "ENOENT") {
    t.skip("javap not on PATH");
    return;
  }
  assert.equal(jp.status, 0, jp.stderr);
  const item = jp.stdout;
  assert.ok(item.includes('value=[class Lnet/minecraft/world/entity/item/ItemEntity;]'), "ItemTickCadenceMixin must target ItemEntity");
  assert.ok(item.includes('method=["tick()V"]'), "must inject into tick()V");
  assert.ok(item.includes('value="HEAD"') && item.includes("cancellable=true"), "HEAD inject must be cancellable");
  assert.ok(item.includes("ConstantValue: int 4"), "cadence constant must be 4 (one tick in four)");
  assert.ok(item.includes("framebudgetcompat/mixin/ItemTickCadenceMixin.age:I"), "must shadow age");
  assert.ok(item.includes("framebudgetcompat/mixin/ItemTickCadenceMixin.pickupDelay:I"), "must shadow pickupDelay");
  assert.ok(item.includes("net/minecraft/world/entity/Entity.tickCount:I"), "must read Entity.tickCount (superclass field)");
  assert.ok(!item.includes("framebudgetcompat/mixin/ItemTickCadenceMixin.tickCount:I"), "must NOT @Shadow tickCount (fails to apply: not declared on ItemEntity; crash 2026-12-30 04:50)");
  assert.ok(item.includes("java/lang/Throwable"), "fail-open catch must be present");
  const xp = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.XpOrbTickCadenceMixin"], { encoding: "utf8" });
  assert.equal(xp.status, 0, xp.stderr);
  const orb = xp.stdout;
  assert.ok(orb.includes('value=[class Lnet/minecraft/world/entity/ExperienceOrb;]'), "XpOrbTickCadenceMixin must target ExperienceOrb");
  assert.ok(orb.includes('method=["tick()V"]'), "must inject into tick()V");
  assert.ok(orb.includes('value="HEAD"') && orb.includes("cancellable=true"), "HEAD inject must be cancellable");
  assert.ok(orb.includes("ConstantValue: int 4"), "cadence constant must be 4");
  assert.ok(orb.includes("framebudgetcompat/mixin/XpOrbTickCadenceMixin.age:I"), "must shadow age");
  assert.ok(orb.includes("net/minecraft/world/entity/Entity.tickCount:I"), "must read Entity.tickCount (superclass field)");
  assert.ok(!orb.includes("framebudgetcompat/mixin/XpOrbTickCadenceMixin.tickCount:I"), "must NOT @Shadow tickCount (not declared on ExperienceOrb)");
  assert.ok(orb.includes("java/lang/Throwable"), "fail-open catch must be present");
});

test("frame-budget-compat: InfiniteBiomeRefillGateMixin gates infinite-biome refill to oceans at sea level (v1.6.4)", (t) => {
  const jp = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.InfiniteBiomeRefillGateMixin"], { encoding: "utf8" });
  if (jp.error !== undefined && (jp.error as NodeJS.ErrnoException).code === "ENOENT") {
    t.skip("javap not on PATH");
    return;
  }
  assert.equal(jp.status, 0, jp.stderr);
  const text = jp.stdout;
  assert.ok(text.includes("traben.flowing_fluids.FFFluidUtils"), "must target FFFluidUtils");
  assert.ok(text.includes('method=["matchInfiniteBiomes(Lnet/minecraft/core/Holder;)Z"]'), "must inject into matchInfiniteBiomes(Holder)Z");
  assert.ok(text.includes('method=["isWithinInfiniteBiomeHeights(II)Z"]'), "must inject into isWithinInfiniteBiomeHeights(II)Z");
  assert.ok((text.match(/value="RETURN"/g) ?? []).length >= 2, "both handlers must inject at RETURN");
  assert.ok(text.includes("cancellable=true"), "RETURN injects must be cancellable to change the return value");
  assert.ok(text.includes("net/minecraft/tags/BiomeTags.IS_OCEAN"), "ocean-only check must use BiomeTags.IS_OCEAN");
  assert.ok(text.includes("net/minecraft/core/Holder.is:(Lnet/minecraft/tags/TagKey;)Z"), "must call Holder.is(TagKey)");
  assert.ok(text.includes("java/lang/Throwable"), "fail-open catch must be present");
  assert.ok(!text.includes("net/minecraft/tags/BiomeTags.IS_RIVER"), "rivers must not be accepted");
  assert.ok(!text.includes("net/minecraft/tags/BiomeTags.IS_BEACH"), "beaches must not be accepted");
});

test("frame-budget-compat: client cadence mixins (v1.7.0) target the verified methods with HEAD cancellable + fail-open", (t) => {
  const specs: Array<{ cls: string; target: string; method: string; uniqueField?: string }> = [
    { cls: "ClientEntityTickCadenceMixin", target: "net/minecraft/client/multiplayer/ClientLevel", method: "tickNonPassenger(Lnet/minecraft/world/entity/Entity;)V" },
    { cls: "BetterBreakingTickCadenceMixin", target: "dev.fallingcloud.betterbreaking.fx.EffectManager", method: "tick()V", uniqueField: "fbc$bbCalls:J" },
    { cls: "AstralFxTickCadenceMixin", target: "com.astralrealms.client.fx.ElementSpellRenderer", method: "clientTick(Lnet/minecraft/client/Minecraft;)V", uniqueField: "fbc$astralCalls:J" },
    { cls: "AdpotherSmogCadenceMixin", target: "com.endertech.minecraft.mods.adpother.renderers.Smog", method: "onAmbientParticleTick(Lnet/minecraft/client/multiplayer/ClientLevel;Lnet/minecraft/util/RandomSource;Lnet/minecraft/core/BlockPos;)V", uniqueField: "fbc$smogCalls:J" },
    { cls: "Weather2TickCadenceMixin", target: "weather2.ClientTickHandler", method: "tick(Lnet/neoforged/neoforge/client/event/ClientTickEvent$Pre;)V", uniqueField: "fbc$weatherCalls:J" },
    { cls: "VetturaDynamicLightsGridCadenceMixin", target: "com.antaurora.vettura.client.light.OccupancyGrid", method: "update(Lnet/minecraft/client/multiplayer/ClientLevel;DDDZ)V", uniqueField: "fbc$gridCalls:J" },
  ];
  for (const spec of specs) {
    const jp = spawnSync("javap", ["-p", "-v", "-cp", JAR, `framebudgetcompat.mixin.${spec.cls}`], { encoding: "utf8" });
    if (jp.error !== undefined && (jp.error as NodeJS.ErrnoException).code === "ENOENT") {
      t.skip("javap not on PATH");
      return;
    }
    assert.equal(jp.status, 0, jp.stderr);
    const text = jp.stdout;
    assert.ok(text.includes(spec.target), `${spec.cls} must target ${spec.target}`);
    assert.ok(text.includes(`method=["${spec.method}"]`), `${spec.cls} must inject into ${spec.method}`);
    assert.ok(text.includes('value="HEAD"') && text.includes("cancellable=true"), `${spec.cls} HEAD inject must be cancellable`);
    assert.ok(text.includes("java/lang/Throwable"), `${spec.cls} must catch Throwable (fail-open)`);
    if (spec.uniqueField !== undefined) {
      assert.ok(text.includes(spec.uniqueField), `${spec.cls} must keep a @Unique call counter ${spec.uniqueField}`);
    }
  }
  const lvl = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.ClientEntityTickCadenceMixin"], { encoding: "utf8" });
  assert.equal(lvl.status, 0, lvl.stderr);
  assert.ok(lvl.stdout.includes("net/minecraft/world/entity/Entity.distanceToSqr"), "client cadence must use Entity.distanceToSqr");
  assert.ok(lvl.stdout.includes("net/minecraft/world/entity/Entity.tickCount:I"), "client cadence must read Entity.tickCount");
  assert.ok(lvl.stdout.includes("net/minecraft/world/entity/player/Player"), "client cadence must exempt Player instances");
});

test("frame-budget-compat: v1.8.0 items — TurboCulling cap 150->48, fluid budget 4 ms, BetterBreaking 1-in-3, GoalSelector 1-in-2, Spore particles 1-in-2", (t) => {
  const jp = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.TurboCullingRecheckMixin"], { encoding: "utf8" });
  if (jp.error !== undefined && (jp.error as NodeJS.ErrnoException).code === "ENOENT") {
    t.skip("javap not on PATH");
    return;
  }
  assert.equal(jp.status, 0, jp.stderr);
  const turbo = jp.stdout;
  assert.ok(turbo.includes("intValue=150"), "TurboCullingRecheckMixin must modify the 150 constant");
  assert.ok(turbo.includes("bipush        48"), "the 150 constant must become 48");
  assert.ok(turbo.includes("intValue=6") && turbo.includes("bipush        12"), "the existing 6 -> 12 recheck patch stays");
  const bj = spawnSync("javap", ["-p", "-c", "-cp", JAR, "framebudgetcompat.mixin.BetterBreakingTickCadenceMixin"], { encoding: "utf8" });
  assert.equal(bj.status, 0, bj.stderr);
  assert.ok(bj.stdout.includes("long 3l") && bj.stdout.includes("lrem"), "BetterBreaking cadence must be 1-in-3 (lrem 3)");
  const gs = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.GoalSelectorTickCadenceMixin"], { encoding: "utf8" });
  assert.equal(gs.status, 0, gs.stderr);
  assert.ok(gs.stdout.includes("net/minecraft/world/entity/ai/goal/GoalSelector"), "GoalSelector mixin must target GoalSelector");
  assert.ok(gs.stdout.includes('method=["tick()V"]') && gs.stdout.includes("cancellable=true"), "GoalSelector tick must be HEAD cancellable");
  assert.ok(gs.stdout.includes("fbc$gsCalls:J"), "GoalSelector mixin must keep its @Unique counter");
  for (const [cls, target] of [["SporeParticleTickCadenceMixin", "com.Harbinger.Spore.Particles.SporeParticle"], ["BloodParticleTickCadenceMixin", "com.Harbinger.Spore.Particles.BloodParticle"]] as const) {
    const pj = spawnSync("javap", ["-p", "-v", "-cp", JAR, `framebudgetcompat.mixin.${cls}`], { encoding: "utf8" });
    assert.equal(pj.status, 0, pj.stderr);
    assert.ok(pj.stdout.includes(target), `${cls} must target ${target}`);
    assert.ok(pj.stdout.includes('method=["tick()V"]') && pj.stdout.includes("cancellable=true"), `${cls} tick must be HEAD cancellable`);
    assert.ok(pj.stdout.includes("java/lang/Throwable"), `${cls} must catch Throwable (fail-open)`);
  }
});

test("frame-budget-compat: v1.9.0 section metadata cache + worker pool (bytecode)", (t) => {
  const jp = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.LevelChunkSectionMetaMixin"], { encoding: "utf8" });
  if (jp.error !== undefined && (jp.error as NodeJS.ErrnoException).code === "ENOENT") {
    t.skip("javap not on PATH");
    return;
  }
  assert.equal(jp.status, 0, jp.stderr);
  const sec = jp.stdout;
  assert.ok(sec.includes("net/minecraft/world/level/chunk/LevelChunkSection"), "mixin must target LevelChunkSection");
  assert.ok(sec.includes("implements framebudgetcompat.section.FbcSectionMeta"), "mixin must implement FbcSectionMeta");
  assert.ok(sec.includes("method=[\"setBlockState(IIILnet/minecraft/world/level/block/state/BlockState;)Lnet/minecraft/world/level/block/state/BlockState;\"]"), "must inject into setBlockState(IIILBlockState;)[BlockState]");
  assert.ok(sec.includes("fbc$meta:[S"), "must hold a short[] fbc$meta field");
  assert.ok(sec.includes("hasOnlyAir"), "must skip all-air sections");
  assert.ok(sec.includes("MetaClassifier.classify"), "must classify cells with MetaClassifier");
  assert.ok(sec.includes("java/lang/Throwable"), "fail-open catch must be present");
  const mc = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.section.MetaClassifier"], { encoding: "utf8" });
  assert.equal(mc.status, 0, mc.stderr);
  const mct = mc.stdout;
  assert.ok(mct.includes("net/minecraft/world/level/EmptyBlockGetter"), "classifier must use EmptyBlockGetter");
  assert.ok(mct.includes("INSTANCE"), "classifier must read EmptyBlockGetter.INSTANCE");
  assert.ok(mct.includes("net/minecraft/core/BlockPos"), "classifier must use BlockPos.ZERO");
  assert.ok(mct.includes("getLightEmission"), "classifier must read getLightEmission");
  assert.ok(mct.includes("hasBlockEntity"), "classifier must read hasBlockEntity");
  assert.ok(!mct.includes("net/minecraft/world/level/Level"), "classifier must not reference Level");
  const wp = spawnSync("javap", ["-p", "-c", "-cp", JAR, "framebudgetcompat.section.FbcWorkerPool"], { encoding: "utf8" });
  assert.equal(wp.status, 0, wp.stderr);
  const wpt = wp.stdout;
  assert.ok(wpt.includes("availableProcessors"), "pool must size itself from availableProcessors()");
  assert.ok(wpt.includes("setDaemon"), "pool threads must be daemon");
  assert.ok(wpt.includes("AtomicReference"), "pool must use conflating AtomicReference slots");
  assert.ok(wpt.includes("parkNanos"), "pool must idle with parkNanos");
  assert.ok(!wpt.includes("synchronized"), "pool must not use synchronized");
  assert.ok(!wpt.includes("Future") || !wpt.includes("Future.get"), "pool must not block on Future.get");
  assert.ok(!wpt.includes("net/minecraft/world/level"), "worker pool must not reference Level");
  assert.ok(!wpt.includes("org/lwjgl"), "worker pool must not call OpenGL");
  const rd = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.TurboCullingMetaSolidMixin"], { encoding: "utf8" });
  assert.equal(rd.status, 0, rd.stderr);
  assert.ok(rd.stdout.includes("rayClear(Lnet/minecraft/client/multiplayer/ClientLevel;DDDDDD)Z"), "redirect must target rayClear");
  assert.ok(rd.stdout.includes("isSolidRender"), "redirect must target isSolidRender");
  assert.ok(rd.stdout.includes("FbcSectionMeta"), "redirect must read the section cache");
  assert.ok(rd.stdout.includes("java/lang/Throwable"), "fail-open catch must be present");
});

test("frame-budget-compat: v2.0.0 pathfinding metadata + celestech star-dome async (bytecode)", (t) => {
  const probe = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.PathfindingContextMetaMixin"], { encoding: "utf8" });
  if (probe.error !== undefined && (probe.error as NodeJS.ErrnoException).code === "ENOENT") {
    t.skip("javap not on PATH");
    return;
  }
  assert.equal(probe.status, 0, probe.stderr);
  const pc = probe.stdout;
  assert.ok(pc.includes("net/minecraft/world/level/pathfinder/PathfindingContext"), "mixin must target PathfindingContext");
  assert.ok(pc.includes('method=["getPathTypeFromState(III)Lnet/minecraft/world/level/pathfinder/PathType;"]'), "must inject into getPathTypeFromState(III)");
  assert.ok(pc.includes('value="HEAD"') && pc.includes("cancellable=true"), "HEAD inject must be cancellable");
  assert.ok(pc.includes("FbcPathMeta.pathTypeAt"), "must read the section path metadata");
  assert.ok(pc.includes("net/minecraft/world/level/CollisionGetter") && pc.includes("MutableBlockPos.set"), "must shadow level and update mutablePos");
  assert.ok(pc.includes("java/lang/Throwable"), "fail-open catch must be present");
  const wk = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.WalkNodeEvaluatorMetaMixin"], { encoding: "utf8" });
  assert.equal(wk.status, 0, wk.stderr);
  assert.ok(wk.stdout.includes("net/minecraft/world/level/pathfinder/WalkNodeEvaluator"), "must target WalkNodeEvaluator");
  assert.ok(wk.stdout.includes('method=["checkNeighbourBlocks(Lnet/minecraft/world/level/pathfinder/PathfindingContext;IIILnet/minecraft/world/level/pathfinder/PathType;)Lnet/minecraft/world/level/pathfinder/PathType;"]'), "must inject into checkNeighbourBlocks");
  assert.ok(wk.stdout.includes('value="HEAD"') && wk.stdout.includes("cancellable=true"), "checkNeighbourBlocks inject must be HEAD cancellable");
  assert.ok(wk.stdout.includes("FbcPathMeta.checkNeighbourBlocks"), "must use the metadata neighbour scan");
  assert.ok(wk.stdout.includes("java/lang/Throwable"), "fail-open catch must be present");
  const rg = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.PathNavigationRegionAccessMixin"], { encoding: "utf8" });
  assert.equal(rg.status, 0, rg.stderr);
  assert.ok(rg.stdout.includes("net/minecraft/world/level/PathNavigationRegion"), "must target PathNavigationRegion");
  assert.ok(rg.stdout.includes("framebudgetcompat/section/FbcRegionAccess"), "must implement FbcRegionAccess");
  assert.ok(rg.stdout.includes("fbc$sectionAt") && rg.stdout.includes("ChunkAccess.getSection"), "must read the region chunk grid section");
  for (const f of ["centerX", "centerZ", "chunks"]) assert.ok(rg.stdout.includes(f), `must shadow PathNavigationRegion.${f}`);
  assert.ok(!rg.stdout.includes("EmptyLevelChunk"), "must not allocate EmptyLevelChunk");

  const mc = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.section.MetaClassifier"], { encoding: "utf8" });
  assert.equal(mc.status, 0, mc.stderr);
  assert.ok(mc.stdout.includes("PATH_SHIFT") && mc.stdout.includes("PATH_MASK"), "classifier must define the path metadata bits");
  assert.ok(mc.stdout.includes("PathClassifier.ordinalPlusOne"), "classifier must fill the path ordinal bits");
  assert.ok(mc.stdout.includes("ConcurrentHashMap"), "classifier memoises per BlockState");
  assert.ok(!mc.stdout.includes("net/minecraft/world/level/Level"), "classifier must not reference Level");
  const pcl = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.section.PathClassifier"], { encoding: "utf8" });
  assert.equal(pcl.status, 0, pcl.stderr);
  for (const needle of ["BlockTags.TRAPDOORS", "BlockTags.FENCES", "FluidTags.LAVA", "FluidTags.WATER", "DoorBlock", "BaseRailBlock", "LeavesBlock", "FenceGateBlock", "NodeEvaluator.isBurningBlock", "getBlockPathType", "getAdjacentBlockPathType", "isBurning", "ClassValue"]) {
    assert.ok(pcl.stdout.includes(needle), `PathClassifier must mirror the NeoForge path rules (${needle})`);
  }
  assert.ok(!pcl.stdout.includes("net/minecraft/world/level/Level"), "PathClassifier must be BlockState-only");
  const fm = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.section.FbcPathMeta"], { encoding: "utf8" });
  assert.equal(fm.status, 0, fm.stderr);
  for (const needle of ["LandPathNodeTypesRegistry", "NODE_TYPES", "DANGER_OTHER", "DANGER_FIRE", "WATER_BORDER", "DAMAGE_CAUTIOUS", "FbcRegionAccess"]) {
    assert.ok(fm.stdout.includes(needle), `FbcPathMeta must guard/route on ${needle}`);
  }
  const lcs = spawnSync("javap", ["-p", "-c", "-v", "-cp", JAR, "framebudgetcompat.mixin.LevelChunkSectionMetaMixin"], { encoding: "utf8" });
  assert.equal(lcs.status, 0, lcs.stderr);
  assert.ok(lcs.stdout.includes("fbc$onSetBlockStateFlagged") && lcs.stdout.includes("setBlockState(IIILnet/minecraft/world/level/block/state/BlockState;Z)"), "5-arg setBlockState must be covered");
  assert.ok(lcs.stdout.includes("read(Lnet/minecraft/network/FriendlyByteBuf;)V"), "section read(FriendlyByteBuf) must invalidate the cache");
  assert.ok(!lcs.stdout.includes("CallbackInfoReturnable.getReturnValue"), "v2.0.0 must classify the NEW state, not the returned previous state");

  const dc = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.CelestechDibujoCieloMixin"], { encoding: "utf8" });
  assert.equal(dc.status, 0, dc.stderr);
  assert.ok(dc.stdout.includes("com/crist/celestech/cliente/cielo/DibujoCielo"), "must target celestech DibujoCielo");
  assert.ok(dc.stdout.includes("sprites(Lorg/joml/Matrix4f;Lorg/joml/Matrix4f;Ljava/util/function/Consumer;)V"), "must target DibujoCielo.sprites(Matrix4f,Matrix4f,Consumer)");
  assert.ok(dc.stdout.includes("Ljava/util/function/Consumer;accept(Ljava/lang/Object;)V"), "must redirect Consumer.accept");
  assert.ok(dc.stdout.includes("DibujoCielo$Sprites;capas:Ljava/util/List;") && dc.stdout.includes("DibujoCielo$Sprites;m:Lorg/joml/Matrix4f;"), "must redirect capas and m fields");
  assert.ok(dc.stdout.includes("org/spongepowered/asm/mixin/injection/Coerce"), "field redirect handler must @Coerce the package-private owner");
  const sa = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.CelestechSpritesAccessorMixin"], { encoding: "utf8" });
  assert.equal(sa.status, 0, sa.stderr);
  assert.ok(sa.stdout.includes("DibujoCielo$Sprites") && sa.stdout.includes("Accessor") && sa.stdout.includes("SpritesAccess"), "must expose package-private Sprites fields via @Accessor");
  const ce = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.CelestechCampoEstelarMixin"], { encoding: "utf8" });
  assert.equal(ce.status, 0, ce.stderr);
  assert.ok(ce.stdout.includes("com.crist.celestech.cliente.cielo.CampoEstelar"), "must target celestech CampoEstelar");
  assert.ok(ce.stdout.includes("pintarEstrella(Lcom/crist/celestech/cliente/cielo/DibujoCielo$Sprites;Lnet/minecraft/world/phys/Vec3;FFFFFIBFFF)V"), "must redirect packActivo in pintarEstrella");
  assert.ok(ce.stdout.includes("viaLactea(Lcom/crist/celestech/cliente/cielo/DibujoCielo$Sprites;Lorg/joml/Matrix3f;Lorg/joml/Matrix4f;FFF)V"), "must redirect packActivo in viaLactea");
  assert.ok(ce.stdout.includes("lambda$dibujar$1(FLorg/joml/Matrix3f;Lorg/joml/Matrix4f;FFZFFLnet/minecraft/client/multiplayer/ClientLevel;FFFDLnet/minecraft/world/phys/Vec3;Lcom/crist/celestech/cliente/cielo/DibujoCielo$Sprites;)V"), "must carry the exact lambda$dibujar$1 descriptor (v2.0.1 hotfix: FFZFFL, not FFZL)");
  assert.ok(ce.stdout.includes("Lnet/minecraft/client/multiplayer/ClientLevel;getRainLevel(F)F"), "must redirect getRainLevel in lambda$dibujar$1");
  const sk = spawnSync("javap", ["-p", "-c", "-cp", JAR, "framebudgetcompat.sky.CelestechSkyAsync"], { encoding: "utf8" });
  assert.equal(sk.status, 0, sk.stderr);
  assert.ok(sk.stdout.includes("FbcWorkerPool.submit"), "star generation must run on FbcWorkerPool");
  assert.ok(sk.stdout.includes("CompatShaders.packActivo"), "must pre-capture packActivo on the render thread");
  assert.ok(sk.stdout.includes("getRainLevel"), "must pre-capture rain level on the render thread");
  assert.ok(!sk.stdout.includes("org/lwjgl"), "worker path must not call OpenGL");
  const mj = spawnSync("unzip", ["-p", JAR, "framebudgetcompat.mixins.json"], { encoding: "utf8" });
  assert.equal(mj.status, 0, mj.stderr);
  for (const name of ["PathfindingContextMetaMixin", "WalkNodeEvaluatorMetaMixin", "PathNavigationRegionAccessMixin", "CelestechDibujoCieloMixin", "CelestechSpritesAccessorMixin", "CelestechCampoEstelarMixin"]) {
    assert.ok(mj.stdout.includes(`"${name}"`), `mixins.json must list ${name}`);
  }
  const listing = spawnSync("unzip", ["-Z1", JAR], { encoding: "utf8" });
  for (const c of ["framebudgetcompat/section/PathClassifier.class", "framebudgetcompat/section/FbcPathMeta.class", "framebudgetcompat/section/FbcRegionAccess.class", "framebudgetcompat/sky/CelestechSkyAsync.class", "framebudgetcompat/sky/SpritesAccess.class"]) {
    assert.ok(listing.stdout.split(/\r?\n/).includes(c), `jar must contain ${c}`);
  }
});

test("frame-budget-compat: v2.1.0 vettura occupancy async + fireClientTickPost cadence shims (bytecode)", (t) => {
  const probe = spawnSync("javap", ["-p", "-v", "-cp", JAR, "framebudgetcompat.mixin.VetturaOccupancyGridAsyncMixin"], { encoding: "utf8" });
  if (probe.error !== undefined && (probe.error as NodeJS.ErrnoException).code === "ENOENT") {
    t.skip("javap not on PATH");
    return;
  }
  assert.equal(probe.status, 0, probe.stderr);
  const v = probe.stdout;
  assert.ok(v.includes("com.antaurora.vettura.client.light.OccupancyGrid"), "must target Vettura OccupancyGrid");
  assert.ok(v.includes('method=["build(J)V"]'), "must inject into build(J)V");
  assert.ok(v.includes('method=["update(Lnet/minecraft/client/multiplayer/ClientLevel;DDDZ)V"]'), "must inject into update(ClientLevel,DDDZ)V");
  assert.ok(v.includes('cancellable=true') && v.includes('value="HEAD"'), "build head inject must be HEAD cancellable");
  assert.ok(v.includes('target="Lnet/minecraft/world/level/chunk/LevelChunkSection;getBlockState(III)Lnet/minecraft/world/level/block/state/BlockState;"'), "must redirect the build-loop getBlockState call");
  assert.ok(v.includes("FbcVetturaGrid.setCurrent"), "must arm the worker kind array");
  assert.ok(v.includes("FbcVetturaGrid.submit"), "must submit the worker job");
  assert.ok(v.includes("fbc$version"), "must validate the section meta version");
  for (const f of ["level", "flat", "minX", "minY", "minZ", "slotKey", "urgent", "queue"]) {
    assert.ok(v.includes(`private ${f};`) || v.includes(`${f};`), `must shadow OccupancyGrid.${f}`);
  }
  assert.ok(v.includes("LongLinkedOpenHashSet"), "must shadow the urgent/queue sets by type");
  assert.ok(v.includes("java/lang/Throwable"), "fail-open catch must be present");
  const fg = spawnSync("javap", ["-p", "-c", "-cp", JAR, "framebudgetcompat.vettura.FbcVetturaGrid"], { encoding: "utf8" });
  assert.equal(fg.status, 0, fg.stderr);
  assert.ok(fg.stdout.includes("FbcWorkerPool.submit"), "grid work must run on FbcWorkerPool");
  assert.ok(fg.stdout.includes("sipush        128") && fg.stdout.includes("saload"), "worker must read the section meta (short[]) and test the FALLBACK bit (128)");
  assert.ok(!fg.stdout.includes("org/lwjgl"), "worker path must not call OpenGL");
  assert.ok(!fg.stdout.includes("net/minecraft/world/level/Level"), "worker path must not touch a live Level");
  const meta = spawnSync("javap", ["-p", "-cp", JAR, "framebudgetcompat.section.FbcSectionMeta"], { encoding: "utf8" });
  assert.equal(meta.status, 0, meta.stderr);
  assert.ok(meta.stdout.includes("int fbc$version()"), "FbcSectionMeta must expose the version counter");
  const sec = spawnSync("javap", ["-p", "-cp", JAR, "framebudgetcompat.mixin.LevelChunkSectionMetaMixin"], { encoding: "utf8" });
  assert.equal(sec.status, 0, sec.stderr);
  assert.ok(sec.stdout.includes("volatile int fbc$version;"), "LevelChunkSectionMetaMixin must hold the version field");
  assert.ok(sec.stdout.includes("public int fbc$version()"), "LevelChunkSectionMetaMixin must implement fbc$version()");
  const cadence: Array<{ cls: string; target: string; method: string }> = [
    { cls: "JadeTickCadenceMixin", target: "snownee.jade.overlay.WailaTickHandler", method: 'method=["tickClient()V"]' },
    { cls: "RecruitsMapTickCadenceMixin", target: "com.talhanation.recruits.client.events.ClientPlayerEvents", method: 'method=["onClientTick(Lnet/neoforged/neoforge/client/event/ClientTickEvent$Post;)V"]' },
    { cls: "DynamicCrosshairTickCadenceMixin", target: "mod.crend.dynamiccrosshair.component.CrosshairHandler", method: 'method=["tick()V"]' },
    { cls: "PunchyIdlePoseCadenceMixin", target: "punchy.client.state.IdlePoseStateMachine", method: 'method=["tick(Lnet/minecraft/client/Minecraft;)V"]' },
  ];
  for (const c of cadence) {
    const jp = spawnSync("javap", ["-p", "-v", "-cp", JAR, `framebudgetcompat.mixin.${c.cls}`], { encoding: "utf8" });
    assert.equal(jp.status, 0, jp.stderr);
    assert.ok(jp.stdout.includes(c.target), `${c.cls} must target ${c.target}`);
    assert.ok(jp.stdout.includes(c.method), `${c.cls} must inject into ${c.method}`);
    assert.ok(jp.stdout.includes('value="HEAD"') && jp.stdout.includes("cancellable=true"), `${c.cls} must be HEAD cancellable`);
    assert.ok(jp.stdout.includes("java/lang/Throwable"), `${c.cls} must fail open`);
    assert.ok(jp.stdout.includes("lconst_1") && jp.stdout.includes("land"), `${c.cls} must be a 1-in-2 cadence (lconst_1 + land)`);
  }
  const mj = spawnSync("unzip", ["-p", JAR, "framebudgetcompat.mixins.json"], { encoding: "utf8" });
  assert.equal(mj.status, 0, mj.stderr);
  for (const n of ["VetturaOccupancyGridAsyncMixin", "JadeTickCadenceMixin", "RecruitsMapTickCadenceMixin", "DynamicCrosshairTickCadenceMixin", "PunchyIdlePoseCadenceMixin"]) {
    assert.ok(mj.stdout.includes(`"${n}"`), `mixins.json must list ${n}`);
  }
  const modsToml = spawnSync("unzip", ["-p", JAR, "META-INF/neoforge.mods.toml"], { encoding: "utf8" });
  assert.ok(modsToml.stdout.includes('version="2.1.0"'), "mods.toml must declare version 2.1.0");
});
