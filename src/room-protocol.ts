import type { Environment } from "./environment.ts";

// 协商成功后再创建独立的 Y.Doc 和 IndexedDB。重连只能使用同一份绑定。
export interface ReplayScope {
  replayId: string;
  /** 线上的 replay.envId 使用 Environment.replayEnvId，独立于房间的规划 envId。 */
  envId: string;
  fileId: string;
  mapSlug: string;
  mapRevision: string;
}

export interface RoomBinding {
  protocol: 2;
  format: 2;
  roomId: string;
  instanceId: string;
  documentId: string;
  envId: string;
  scope: "plan" | "replay";
  replay?: ReplayScope;
  permission: "write" | "read";
  serverUrl: string;
  roomName: string;
  protocols: string[];
  cacheKey: string;
}

interface Options {
  signal?: AbortSignal;
  instanceId?: string;
  replay?: ReplayScope;
  create?: boolean;
}

export class RoomProtocolError extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "RoomProtocolError";
    this.status = status;
  }
}

const validId = (id: unknown) => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);

/** 连接、解码和重试入口必须对同一份共享录像作出相同判断。 */
export function matchesReplayVersion(scope: ReplayScope, site: Environment) {
  return !!site.replayEnvId && scope.envId === site.replayEnvId && !!scope.mapRevision &&
    scope.mapRevision === site.mapRevisions[scope.mapSlug];
}

export function sameReplay(a: ReplayScope, b: ReplayScope) {
  return a.replayId === b.replayId && a.envId === b.envId && a.fileId === b.fileId &&
    a.mapSlug === b.mapSlug && a.mapRevision === b.mapRevision;
}

/** envId 始终指规划环境。共享复盘有自己的解释环境与不可变的录像、地图身份。 */
export async function negotiateRoom(
  room: { id: string; key: string }, envId: string, options: Options = {},
): Promise<RoomBinding> {
  const { signal, instanceId, replay, create = false } = options;
  signal?.throwIfAborted();
  const scope = replay ? "replay" : "plan";
  if (!validId(room.id) || !envId || (replay && !validId(instanceId))) {
    throw new RoomProtocolError("房间或规划实例不完整");
  }

  const url = new URL("ws/v2", location.href);
  const response = await fetch(url.href + "/" + room.id, {
    method: "POST", cache: "no-store", signal, redirect: "error",
    headers: { "content-type": "application/json", "x-room-key": room.key },
    body: JSON.stringify({ protocol: 2, format: 2, mapPacks: 1, envId, instanceId, scope, replay, create }),
  });
  const result = await response.json().catch(() => null);
  signal?.throwIfAborted();
  if (!response.ok) {
    const message = response.status === 404 ? "同步服务不支持新版房间或复盘已失效" : "房间协商失败";
    throw new RoomProtocolError(typeof result?.error === "string" ? result.error : message, response.status);
  }
  if (result?.protocol !== 2 || result.format !== 2 || result.roomId !== room.id ||
      !validId(result.instanceId) || !validId(result.documentId) || !validId(result.ticket) ||
      (instanceId !== undefined && instanceId !== result.instanceId) || result.scope !== scope ||
      result.envId !== envId || (result.permission !== "write" && result.permission !== "read") ||
      (replay ? !result.replay || !sameReplay(replay, result.replay) : result.replay !== undefined)) {
    throw new RoomProtocolError("同步服务返回的绑定与请求不匹配，未打开缓存");
  }
  // 服务器不能把客户端的房间密钥或站点缓存重定向到另一地址。
  const roomName = [room.id, result.instanceId, result.documentId].join("/");
  const cacheKey = ["ba-sandbox", "room-v2", room.id, result.instanceId, result.documentId, scope,
    envId, result.permission].join(":");
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return {
    protocol: 2, format: 2, roomId: room.id, instanceId: result.instanceId,
    documentId: result.documentId, envId, scope, replay: result.replay,
    permission: result.permission, serverUrl: url.href, roomName, cacheKey,
    protocols: ["ba-sandbox-v2", "k" + room.key, "b" + result.ticket, "map-pack-v1"],
  };
}
