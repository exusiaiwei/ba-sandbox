// 单机、房间两席都使用同一份战斗卡。托管时只下载一次，校验后再交给 Worker。
export async function fetchCardBytes(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(30000);
  const response = await fetch(new URL("./data/cards.json", import.meta.url), {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw Error("无法读取战斗数据");
  return response.arrayBuffer();
}
