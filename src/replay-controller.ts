// 播放器唯一的时钟。帧时钟只负责推进本机时间，设备时间只用于房间消息。
import { sameReplay, type ReplayScope } from "./room-protocol.ts";

const SPEEDS: readonly number[] = [1, 2, 4, 8, 16];
const validSpeed = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 64;

interface ReplayRoom {
  readonly watchingLecture: boolean;
  readonly readOnly: boolean;
  readonly shared?: ReplayScope;
  readonly provider?: { readonly synced: boolean } | null;
}

interface Recording {
  readonly durationMs: number;
  readonly fightId?: number;
  readonly scope?: ReplayScope;
}

export interface ReplayProgress {
  replayId: string;
  fileId: string;
  mapSlug: string;
  fightId?: number;
  playing: boolean;
  baseTMs: number;
  speed: number;
  updatedAt: number;
}

const clock = { frame: () => performance.now(), wall: () => Date.now() };

export class ReplayController {
  private readonly room: ReplayRoom;
  private readonly clock: typeof clock;
  private recording?: Recording;
  private position = 0;
  private running = false;
  private rate = 4; // 换片沿用上次的倍速
  private lastFrame = 0;
  private lastPublished = -Infinity;
  private dragging = false;
  private preview: number | null = null;
  onPublish?: (state: ReplayProgress) => void;

  constructor(room: ReplayRoom, time = clock) {
    this.room = room;
    this.clock = time;
  }

  get tMs() { return this.position; }
  get playing() { return this.running; }
  get speed() { return this.rate; }
  get scrubbing() { return this.dragging; }
  get isPrivate() { return !!this.recording && !this.recording.scope; }
  get sharedSecond() { return this.recording?.scope ? Math.floor(this.position / 1000) : null; }
  get locked() {
    return !this.isPrivate && (this.room.watchingLecture || (!!this.recording?.scope && this.room.readOnly));
  }

  get connected() {
    const scope = this.recording?.scope;
    return !!(scope && this.room.shared && sameReplay(this.room.shared, scope) && this.room.provider?.synced);
  }

  open(recording: Recording, fromRemote = false) {
    if (!Number.isFinite(recording.durationMs) || recording.durationMs < 0) throw new RangeError("无效的回放时长");
    this.close();
    this.recording = { ...recording, scope: recording.scope && { ...recording.scope } };
    this.position = Math.min(65000, recording.durationMs); // 默认跳过部署读秒
    this.running = !fromRemote;
    this.lastFrame = this.clock.frame();
  }

  close() {
    this.recording = undefined;
    this.position = 0;
    this.running = false;
    this.lastPublished = -Infinity;
    this.cancelScrub();
  }

  togglePlay(fromRemote = false) {
    if (!this.recording || (!fromRemote && this.locked)) return false;
    this.running = !this.running;
    if (this.running && this.position >= this.recording.durationMs - 100) this.position = 0;
    this.lastFrame = this.clock.frame();
    if (!fromRemote) this.publish(true);
    return true;
  }

  setSpeed(speed: number, fromRemote = false) {
    if ((!fromRemote && this.locked) || !validSpeed(speed)) return false;
    this.rate = speed;
    this.lastFrame = this.clock.frame();
    if (!fromRemote) this.publish(true);
    return true;
  }

  stepSpeed(dir: -1 | 1) {
    if (!this.recording) return false;
    const i = SPEEDS.indexOf(this.rate);
    const next = SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, (i < 0 ? 2 : i) + dir))];
    return this.rate !== next && this.setSpeed(next);
  }

  nudge(deltaMs: number) {
    return this.seek(this.position + deltaMs, { force: true });
  }

  seek(ms: number, options: { pause?: boolean; fromRemote?: boolean; force?: boolean } = {}) {
    if (!this.recording || (!options.fromRemote && this.locked) || !Number.isFinite(ms)) return false;
    if (options.pause) this.running = false;
    this.position = Math.max(0, Math.min(ms, this.recording.durationMs));
    this.lastFrame = this.clock.frame();
    if (!options.fromRemote) this.publish(options.force);
    return true;
  }

  beginScrub() {
    if (this.recording && !this.locked) this.dragging = true;
  }

  queueScrub(ms: number) {
    if (!this.recording || this.locked || !Number.isFinite(ms)) return null;
    this.dragging = true;
    this.preview = Math.max(0, Math.min(ms, this.recording.durationMs));
    return this.preview;
  }

  /** 一帧最多预览一次。保留最后的目标，松手或失焦时即使已经渲染也要提交。 */
  previewScrub() {
    if (this.preview === null || this.locked) return false;
    this.position = this.preview;
    return true;
  }

  cancelScrub() {
    if (this.dragging) this.lastFrame = this.clock.frame();
    this.dragging = false;
    this.preview = null;
  }

  commitScrub(ms = this.preview) {
    // 某些浏览器在 pointerup 提交之后才发出同一位置的 change。
    if (!this.dragging && ms !== null && this.recording &&
        Math.max(0, Math.min(ms, this.recording.durationMs)) === this.position) return false;
    this.cancelScrub();
    return ms !== null && this.seek(ms, { force: true });
  }

  /** 返回是否需要绘制新帧。共享播放恢复后台标签时必须追上全部经过时间。 */
  tick(now: number) {
    if (!this.recording || !this.running || this.dragging || !Number.isFinite(now)) return false;
    const elapsed = Math.max(0, now - this.lastFrame);
    this.lastFrame = Math.max(this.lastFrame, now);
    this.position += (this.isPrivate ? Math.min(100, elapsed) : elapsed) * this.rate;
    if (this.position >= this.recording.durationMs) {
      this.position = this.recording.durationMs;
      this.running = false;
      this.publish(true);
    }
    return true;
  }

  publish(force = false) {
    const scope = this.recording?.scope;
    if (!scope || !this.connected || this.locked || !this.onPublish) return;
    const now = this.clock.wall();
    if (!force && now - this.lastPublished < 110) return;
    this.lastPublished = now;
    const { replayId, fileId, mapSlug } = scope;
    this.onPublish({
      replayId, fileId, mapSlug, fightId: this.recording?.fightId,
      playing: this.running, baseTMs: Math.round(this.position), speed: this.rate, updatedAt: now,
    });
  }

  /** 只接收当前握手对应的进度，不从时间轴切换录像。返回是否需要重新取样。 */
  receive(state: { get(key: string): unknown }): "seek" | "keep" | undefined {
    const recording = this.recording;
    if (!recording?.scope || !this.connected) return;
    const { scope } = recording;
    if (state.get("replayId") !== scope.replayId || state.get("fileId") !== scope.fileId ||
        state.get("mapSlug") !== scope.mapSlug) return;
    const playing = state.get("playing"), speed = state.get("speed");
    const base = state.get("baseTMs"), updated = state.get("updatedAt");
    if (typeof playing !== "boolean" || !validSpeed(speed) || typeof base !== "number" || !Number.isFinite(base) ||
        typeof updated !== "number" || !Number.isFinite(updated)) return;

    const elapsed = playing ? Math.max(0, this.clock.wall() - updated) : 0;
    const target = Math.max(0, Math.min(recording.durationMs, base + elapsed * speed));
    const changed = this.running !== playing || this.rate !== speed;
    this.rate = speed;
    this.running = playing;
    if (this.dragging || (playing && !changed && Math.abs(this.position - target) <= 350)) return "keep";
    this.seek(target, { fromRemote: true });
    return "seek";
  }
}
