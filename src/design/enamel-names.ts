import { GLAZE_STRENGTH, type EnamelFinish } from "../board/enamel.ts";

const glaze = (key: keyof typeof GLAZE_STRENGTH) => Math.round(GLAZE_STRENGTH[key] * 100) + "%";

export const finishNames: Record<EnamelFinish, string> = {
  engraved: "黑边精雕", airy: "黑边清透", "bright-bone": "黑边亮骨", "m1-soft": "柔光丝墨",
  "ivory-token": "象牙厚边", painted: "手涂", cloisonne: "掐丝", "white-bone": "银白骨线",
  "glaze-thin": "薄釉 " + glaze("glaze-thin"), "glaze-medium": "彩釉 " + glaze("glaze-medium"),
  "glaze-rich": "厚釉 " + glaze("glaze-rich"),
  "ivory-wire": "象牙掐丝", "porcelain-rim": "彩边白瓷", "porcelain-wash": "薄釉白瓷",
};
