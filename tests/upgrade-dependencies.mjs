// 网页与同步服务各自和旧版共用 node_modules。只允许额外安装这一份无子依赖的包。
export function withChess(previous) {
  const chess = {
    version: "1.4.0",
    resolved: "https://registry.npmjs.org/chess.js/-/chess.js-1.4.0.tgz",
    integrity: "sha512-BBJgrrtKQOzFLonR0l+k64A98NLemPwNsCskwb+29bRwobUa4iTm51E1kwGPbWXAcfdDa18nad6vpPPKPWarqw==",
    license: "BSD-2-Clause",
  };
  const root = previous.packages[""];
  return {
    ...previous,
    packages: {
      ...previous.packages,
      "": { ...root, dependencies: { ...root.dependencies, "chess.js": chess.version } },
      "node_modules/chess.js": chess,
    },
  };
}
