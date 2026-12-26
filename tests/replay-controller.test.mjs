import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import * as Y from "yjs";
import { ReplayController } from "../src/replay-controller.ts";
import { observeReplayProgress, writeReplayProgress } from "../src/replay-sync.ts";

const scope = Object.freeze({ replayId: "session", fileId: "file", envId: "site", mapSlug: "coast", mapRevision: "r1" });
const recording = { durationMs: 180035, fightId: 827, scope };
const progress = {
  replayId: "session", fileId: "file", mapSlug: "coast", fightId: 827,
  playing: true, baseTMs: 65000, speed: 4, updatedAt: 10000,
};
const message = patch => new Map(Object.entries({ ...progress, ...patch }));

function fixture() {
  const room = {
    shared: scope, provider: Object.assign(new EventEmitter(), { synced: true }),
    watchingLecture: false, readOnly: false,
  };
  const time = { frame: 1000, wall: 10000 };
  const player = new ReplayController(room, { frame: () => time.frame, wall: () => time.wall });
  const published = [];
  player.onPublish = state => published.push(state);
  return { player, room, time, published };
}

test("私看不读取房间进度，后台帧限幅，切速、定位与续播重置帧时钟", () => {
  const { player, room, time, published } = fixture();
  room.watchingLecture = room.readOnly = true;
  assert.equal(player.locked, true);
  player.open({ durationMs: 100000 });
  assert.equal(player.isPrivate, true);
  assert.equal(player.locked, false);
  assert.equal(player.sharedSecond, null);
  player.receive({ get: assert.fail });
  assert.equal(player.tMs, 65000);
  player.tick(time.frame += 5000);
  assert.equal(player.tMs, 65400);
  time.frame += 1000;
  player.stepSpeed(1);
  assert.equal(player.speed, 8);
  player.tick(time.frame += 20);
  assert.equal(player.tMs, 65560);
  player.togglePlay();
  assert.equal(player.tick(time.frame += 1000), false);
  player.nudge(-90000);
  assert.equal(player.tMs, 0);
  player.togglePlay();
  player.tick(time.frame += 10);
  assert.equal(player.tMs, 80);
  player.seek(70000);
  player.tick(time.frame += 5);
  assert.equal(player.tMs, 70040);
  player.publish(true);
  assert.deepEqual(published, []);
  player.close();
  assert.equal(player.isPrivate, false);
  assert.equal(player.locked, true);
  assert.equal(player.tick(time.frame += 20), false);
  assert.equal(player.togglePlay(), false);
});

test("共享推进按实际时间，末帧精确暂停一次，重播从零开始", () => {
  const { player, time, published } = fixture();
  player.open(recording);
  player.publish(true);
  assert.deepEqual(published, [progress]);
  player.tick(time.frame += 2000);
  assert.equal(player.tMs, 73000);
  assert.equal(player.sharedSecond, 73);
  player.tick(time.frame += 30000);
  assert.equal(player.playing, false);
  assert.equal(player.tMs, recording.durationMs);
  assert.deepEqual(published.at(-1), { ...progress, baseTMs: recording.durationMs, playing: false });
  assert.equal(player.tick(time.frame += 1000), false);
  assert.equal(published.length, 2);
  player.togglePlay();
  assert.equal(player.tMs, 0);
  assert.equal(published.at(-1).playing, true);
  player.close();
  assert.equal(player.sharedSecond, null);
});

test("连续定位限频，单步、变速与暂停跳转立即发布，远端定位不回传", () => {
  const { player, time, published } = fixture();
  player.open(recording);
  player.seek(12345.6);
  assert.equal(published[0].baseTMs, 12346);
  time.wall += 109;
  player.seek(15000);
  assert.equal(published.length, 1);
  time.wall++;
  player.seek(17000);
  player.nudge(-1000);
  player.stepSpeed(-1);
  player.seek(99999, { pause: true, force: true });
  player.seek(60000, { fromRemote: true });
  assert.deepEqual(published.slice(1).map(m => [m.baseTMs, m.speed, m.playing]), [
    [17000, 4, true], [16000, 4, true], [16000, 2, true], [99999, 2, false],
  ]);
  assert.equal(player.tMs, 60000);
  player.setSpeed(16);
  assert.equal(player.stepSpeed(1), false);
  player.setSpeed(1);
  assert.equal(player.stepSpeed(-1), false);
  assert.equal(player.setSpeed(0), false);
  assert.equal(player.seek(NaN), false);
});

test("拖动仅预览最新目标，已渲染、来不及渲染、讲解接管和退出四条路径", () => {
  const { player, time, room, published } = fixture();
  player.open(recording);
  player.beginScrub();
  player.queueScrub(12300);
  player.queueScrub(17500);
  assert.equal(player.tick(time.frame += 500), false);
  assert.equal(player.tMs, 65000);
  assert.ok(player.previewScrub());
  assert.equal(player.tMs, 17500);
  assert.equal(player.receive(message({ speed: 2 })), "keep");
  assert.deepEqual(published, []);
  player.commitScrub();
  assert.equal(player.commitScrub(), false);
  assert.equal(player.commitScrub(17500), false);
  assert.equal(published[0].baseTMs, 17500);
  player.tick(time.frame += 20);
  assert.equal(player.tMs, 17540);
  player.queueScrub(190000);
  player.commitScrub();
  assert.equal(published[1].baseTMs, recording.durationMs);
  player.queueScrub(50000);
  room.watchingLecture = true;
  player.cancelScrub();
  assert.equal(player.previewScrub(), false);
  assert.equal(player.commitScrub(50000), false);
  assert.equal(player.receive(message({ baseTMs: 35000, playing: false })), "seek");
  assert.equal(player.tMs, 35000);
  room.watchingLecture = false;
  player.queueScrub(30000);
  player.close();
  assert.equal(player.previewScrub(), false);
  assert.equal(player.commitScrub(), false);
  assert.equal(published.length, 2);
});

test("按设备时间补偿远端进度，同速漂移小于等于 350 ms 不跳帧，暂停和变速精确校准", () => {
  const { player, time, published } = fixture();
  player.open(recording, true);
  assert.equal(player.playing, false);
  time.wall += 500;
  assert.equal(player.receive(message()), "seek");
  assert.equal(player.tMs, 67000);
  assert.equal(player.receive(message({ baseTMs: 65350 })), "keep");
  assert.equal(player.tMs, 67000);
  assert.equal(player.receive(message({ baseTMs: 65351 })), "seek");
  assert.equal(player.tMs, 67351);
  time.frame += 100;
  assert.equal(player.receive(message({ updatedAt: time.wall + 800, speed: 2, baseTMs: 67300 })), "seek");
  assert.equal(player.tMs, 67300);
  player.tick(time.frame += 10);
  assert.equal(player.tMs, 67320);
  player.receive(message({ baseTMs: 67310, playing: false }));
  assert.equal(player.tMs, 67310);
  player.receive(message({ baseTMs: -500, playing: false }));
  assert.equal(player.tMs, 0);
  player.receive(message({ baseTMs: 300000, playing: false }));
  assert.equal(player.tMs, recording.durationMs);
  assert.deepEqual(published, []);
});

test("讲解听众、只读用户可接收，不能本地改动或回写，过期范围和损坏进度被忽略", () => {
  const { player, room, published } = fixture();
  player.open(recording, true);
  for (const role of ["watchingLecture", "readOnly"]) {
    room[role] = true;
    assert.equal(player.togglePlay(), false);
    assert.equal(player.setSpeed(2), false);
    assert.equal(player.queueScrub(19000), null);
    assert.equal(player.nudge(-10000), false);
    assert.equal(player.seek(20000, { pause: true }), false);
    player.publish(true);
    assert.equal(player.receive(message({ playing: false, baseTMs: 33333 })), "seek");
    room[role] = false;
  }
  for (const patch of [
    { replayId: "other" }, { fileId: "other" }, { mapSlug: "other" }, { playing: "false" },
    { speed: Infinity }, { speed: 0 }, { speed: 65 }, { updatedAt: NaN }, { baseTMs: -Infinity },
  ]) assert.equal(player.receive(message(patch)), undefined);
  for (const key of Object.keys(scope)) {
    room.shared = { ...scope, [key]: "other" };
    assert.equal(player.receive(message()), undefined);
    player.publish(true);
  }
  assert.equal(player.tMs, 33333);
  assert.deepEqual(published, []);
});

test("Yjs 进度整批提交且不自回声，断线忽略更新，重连校准，换文档后解除两端监听", () => {
  const { player, room } = fixture();
  const provider = room.provider;
  const doc = room.doc = new Y.Doc();
  const state = room.replayState = doc.getMap("replay");
  const history = [];
  const detach = observeReplayProgress(room, () => history.push(player.receive(state)), () => history.push("status"));
  player.open(recording);
  player.onPublish = value => writeReplayProgress(room, value, "我");
  let transactions = 0;
  doc.on("afterTransaction", () => transactions++);
  player.publish(true);
  assert.equal(transactions, 1);
  assert.deepEqual(state.toJSON(), { ...progress, by: "我" });
  assert.deepEqual(history, []);
  provider.synced = false;
  provider.emit("sync", false);
  player.seek(36000, { force: true });
  assert.equal(transactions, 1);
  doc.transact(() => { state.set("baseTMs", 50500); state.set("playing", false); });
  assert.equal(player.tMs, 36000);
  provider.synced = true;
  provider.emit("sync", true);
  assert.equal(player.tMs, 50500);
  assert.equal(player.playing, false);
  room.provider = new EventEmitter();
  state.set("baseTMs", 25000);
  provider.emit("sync", true);
  detach();
  assert.equal(provider.listenerCount("sync"), 0);
  room.provider = provider;
  state.set("baseTMs", 20000);
  assert.deepEqual(history, ["status", undefined, "status", "seek"]);
  doc.destroy();
});
