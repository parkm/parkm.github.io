/* global Buffer, console, fetch, process, setTimeout, WebSocket */
// Captures the page previews shown on /map into src/assets/previews.
//
//   npm run build && npm run previews            every page
//   npm run build && npm run previews -- golf    just the named ones
//
// Needs Chrome; set CHROME_PATH if it isn't in the usual macOS location.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { preview } from "astro";
import sharp from "sharp";

const CHROME =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const OUT = path.resolve("src/assets/previews");
// Away from Astro's default, which a dev server may already be using.
const PORT = 4390;
const DEBUG_PORT = 9379;
const WORKERS = 4;

// Pages served from other repos on this domain.
const LIVE = new Set(["/partygif"]);
// Buttons to press so the preview shows the page rather than a prompt.
const PRESS = { "/pitch": "No thanks", "/tetris/": "Free play" };

// Pages that need longer to finish drawing.
const SETTLE_MS = { "/cartographer": 9000 };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const server = await preview({
  root: ".",
  logLevel: "error",
  server: { port: PORT },
});
const origin = `http://localhost:${PORT}`;
const profile = await mkdtemp(path.join(tmpdir(), "map-previews-"));
const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profile}`,
    "--hide-scrollbars",
    "--mute-audio",
    "about:blank",
  ],
  { stdio: "ignore" },
);
const exited = new Promise((resolve) => chrome.once("exit", resolve));

async function capture(href) {
  const tab = await fetch(
    `http://localhost:${DEBUG_PORT}/json/new?about:blank`,
    { method: "PUT" },
  ).then((r) => r.json());
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve) => (socket.onopen = resolve));
  const pending = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      pending.set(++id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });

  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 800,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  await send("Emulation.setFocusEmulationEnabled", { enabled: true });
  const base = LIVE.has(href) ? "https://parkermiller.net" : origin;
  await send("Page.navigate", { url: base + href });
  await sleep(SETTLE_MS[href] ?? 3000);
  if (PRESS[href]) {
    await send("Runtime.evaluate", {
      expression: `[...document.querySelectorAll("button, [role=button]")]
        .find((b) => b.textContent.toLowerCase().includes(${JSON.stringify(PRESS[href].toLowerCase())}))
        ?.click()`,
    });
    await sleep(2500);
  }
  const { data } = await send("Page.captureScreenshot");
  const name = href.replaceAll("/", "");
  await sharp(Buffer.from(data, "base64"))
    .webp({ quality: 82 })
    .toFile(path.join(OUT, `${name}.webp`));
  socket.close();
  await fetch(`http://localhost:${DEBUG_PORT}/json/close/${tab.id}`);
}

try {
  for (let tries = 0; ; tries++) {
    try {
      await fetch(`http://localhost:${DEBUG_PORT}/json/version`);
      break;
    } catch (error) {
      if (tries > 40) throw error;
      await sleep(250);
    }
  }
  await mkdir(OUT, { recursive: true });
  const map = await fetch(`${origin}/map`).then((r) => r.text());
  const only = process.argv.slice(2);
  const jobs = [...map.matchAll(/<a[^>]*href="([^"]+)"[^>]*data-search/g)]
    .map((match) => match[1])
    .filter((href) => !only.length || only.includes(href.replaceAll("/", "")));
  if (!jobs.length) throw new Error("No matching pages found on /map");
  console.log(`Capturing ${jobs.length} previews`);
  await Promise.all(
    Array.from({ length: WORKERS }, async () => {
      while (jobs.length) await capture(jobs.shift());
    }),
  );
} finally {
  chrome.kill();
  await exited;
  await server.stop();
  await rm(profile, { recursive: true, force: true });
}
