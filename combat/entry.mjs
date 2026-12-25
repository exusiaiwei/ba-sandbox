// Both the dev server and the static build have one application entry.
// Two paths to main.ts can carry different Vite timestamps and run the entire
// board twice, leaving two cameras projecting labels into the same container.
export const combatEntry = {
  name: "combat-entry",
  transformIndexHtml: {
    order: "pre",
    handler(html) {
      const entry = 'src="/src/main.ts"';
      if (html.split(entry).length !== 2 || html.includes('src="/combat/start.ts"'))
        throw Error("战斗版需要唯一的沙盘入口");
      return html.replace(entry, 'src="/combat/start.ts"');
    },
  },
};
