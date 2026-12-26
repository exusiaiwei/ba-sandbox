<a name="readme-top"></a>

<div align="center">
  <a href="https://basandbox.exusiaiwei.top/">
    <img src="docs/images/cover.jpg" width="100%" alt="Broken Arrow Sandbox" />
  </a>

  <p><strong>Browser tactical sandbox and synchronized replay viewer for <em>Broken Arrow</em>.</strong></p>

  <p>
    <strong><a href="https://basandbox.exusiaiwei.top/">Open Sandbox ↗</a></strong> ·
    <a href="https://www.bilibili.com/video/BV1gDmRzCEFf/">Demo Video</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="https://github.com/exusiaiwei/ba-sandbox/releases">Changelog</a> ·
    <a href="docs/guide.md">Guide (zh)</a> ·
    <a href="README.md" lang="zh-CN">简体中文</a>
  </p>

  <p>
    <a href="public/maps/index.json"><img src="https://img.shields.io/badge/Maps-26-F5C273?style=flat&labelColor=102B30" alt="Maps: 26" /></a>
    <a href="public/units.json"><img src="https://img.shields.io/badge/Game%20Data-1.5.0.1-E5B567?style=flat&labelColor=102B30" alt="Game Data: 1.5.0.1" /></a>
    <a href="public/units.json"><img src="https://img.shields.io/badge/Units-392-2A5860?style=flat&labelColor=102B30" alt="Units: 392" /></a>
  </p>
</div>

## ✨ Features

### 2D / 3D Terrain, Units & Viewshed

Covers 24 multiplayer maps (with official capture and deployment zones) plus 2 campaign maps, switchable between 2D overhead, 3D daylight terrain, tactical basemap, and dark mode. Press <kbd>U</kbd> to place units from the 1.5.0.1 database with weapon/armor modifications, inspect weapon range rings and line-of-sight viewsheds occluded by elevation, forests, and buildings (including elevated garrison vision), and toggle smoke, supplies, or building rubble.

![3D view of Baltiisk Peninsula showing an M2A2 Bradley unit card, weapon range rings, and terrain/building-occluded viewshed](docs/images/terrain-viewshed.jpg)

### Freedom Arrow Replay Support (On Demand)

Vanilla startup, the unit library, and icon modes stay unchanged. Only when an imported replay is identified as Freedom Arrow / ArrowReplay (for example `aaVersion: 0.7.4-fa.1`) does the sandbox fetch a separate FA data pack and SVG icon manifest. Within that replay it uses the FA unit values and shows the matching factions and specialization decks (such as China's `轻合成·空军` or `火箭预备·中合成`), with players, AI, and scenario units attributed to their actual owners. Exiting the replay or loading a vanilla replay immediately restores the original data, icons, and display without leaving FA elements behind; vanilla replays never request the FA resources.

The icons are self-contained SVGs: seven come from upstream self-contained vector masters and the rest are traced from real original PNG silhouettes. Sources and parameters are recorded in the [icon manifest](public/fa/icons/index.json). Replay parsing combines FA-specific state events with unit records to reconstruct timestamped kills and losses, then checks per-player totals against the match summary. Conquest end scores use the recorded result when available. Mid-match capture, contest, and destruction scores are labeled as estimates, and stay blank when the opening clock or scenario rules cannot be resolved. FA data, spotting, and scoring rules load only for identified FA replays. BA replays continue to use their original data and VP flow.

### Line-of-Sight Ruler, Time of Flight & Route Planning

Press <kbd>L</kbd> to measure distance and direct line of sight, with single-shot time-of-flight estimates for artillery, mortars, MLRS, ballistic missiles, and air-launched cruise missiles. Press <kbd>N</kbd> to plan ground routes using the game navigation graphs and compare **Move** vs. **Fast Move** across the same waypoints, including road/off-road/forest splits and cumulative ETAs.

![2D route planning on Baltiisk Peninsula comparing Move and Fast Move ETAs, road split, and waypoint legs](docs/images/route-planning.jpg)

### Shared Rooms & Synchronized Replays

Collaborate in public lobby rooms or link-authenticated private rooms with live shared annotations, north-up keypad grid callouts (such as `H5-6`; press <kbd>Y</kbd> to ping everyone), camera summon/follow, and room chat. Drop a `.replay.zip` file to review matches locally in your browser or share playback across a room; Lecture mode lets one presenter drive timeline and camera while teammates freely pan away and snap back at any time, backed by a kill/capture activity timeline and per-player faction colors.

![3D replay on Black Coast in a synced room with Lecture mode, grid ping highlight, tactical annotations, and battle timeline](docs/images/replay-briefing.jpg)

<a name="quick-start"></a>

## 🚀 Quick Start

### Online

Open [basandbox.exusiaiwei.top](https://basandbox.exusiaiwei.top/). Solo annotations are stored locally per map in IndexedDB and can be exported or merged as `.json`. Replays live under `%USERPROFILE%\AppData\LocalLow\SteelBalalaikaStudio\BrokenArrow\Downloads\Replays` and can be dropped directly onto the page.

### Run Locally

Requires Node.js 22.18+ or 24. Packaged maps, navigation graphs, and unit data are included in the repository—no local game installation is required:

```bash
git clone https://github.com/exusiaiwei/ba-sandbox.git
cd ba-sandbox
npm ci
npm run dev
```

Open `http://localhost:5180/` for all solo features. For multiplayer rooms and shared replays, start the sync server from the repository root in a second terminal (Vite proxies `/ws/` to port `1234`):

```bash
npm ci --prefix server
npm start --prefix server
```

Run `npm test` to execute the test suite, and `npm run build` to output the static bundle to `dist/`.

## 📚 Documentation & Resources

The web interface, demo video, and full guides are in Chinese.

| Topic | Links |
| --- | --- |
| Usage & Controls | [Player Guide](docs/guide.md) · [Shortcuts](docs/guide.md#keys) · [Time of Flight](docs/guide.md#flight) · [Route Practice](docs/guide.md#routes) |
| Rooms & Replays | [Rooms & Callouts](docs/guide.md#rooms) · [Lecture Mode](docs/guide.md#lecture) · [Replays & Colors](docs/guide.md#replays) · [Demo Video](https://www.bilibili.com/video/BV1gDmRzCEFf/) |
| Development | [Development Guide](docs/development.md) · [Routing & Timing](docs/development.md#routing) · [Map & Unit Data](docs/development.md#data) · [Source Index](docs/development.md#source) |
| Credits & Feedback | [Model Credits](CREDITS.md) · [Issues](https://github.com/exusiaiwei/ba-sandbox/issues) |

<p align="center">
  <a href="#readme-top">Back to top ↑</a> ·
  <a href="https://basandbox.exusiaiwei.top/">Open Sandbox ↗</a>
</p>

## License

The original client, server and calculation tools use [MITNC-1.0](LICENSE). Maps, unit data, models and other third-party assets are outside its scope. See [CREDITS.md](CREDITS.md) for asset credits.
