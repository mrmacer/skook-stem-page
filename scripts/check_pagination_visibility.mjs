/*
 * Browser regression check: "Show More" must be *effectively* invisible and
 * unfocusable when there is nothing more to show, in both resource libraries.
 * A CSS `display` rule can override the `hidden` attribute, so this asks the
 * rendered page rather than reading the markup.
 *
 *   node scripts/check_pagination_visibility.mjs
 *
 * No dependencies. Needs Node 22+ and Chrome/Chromium (set CHROME_PATH if it
 * is not in the default macOS location).
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = normalize(join(fileURLToPath(import.meta.url), "..", ".."));
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PAGE_SIZE = 12;
const FIXTURE_SIZES = [1, 3, 12, 13, 24, 30];
const LIBRARIES = [
  {
    name: "AI & EdTech", page: "ai-edtech-resource-library.html",
    data: "/js/ai-edtech-library/aiEdtechResources.js", variable: "aiEdtechResources", field: "curatorNote",
  },
  {
    name: "STEELS", page: "steels-resource-library.html",
    data: "/js/steels-library/steelsResources.js", variable: "steelsResources", field: "notes",
  },
];
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg" };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* Serves the site, tagging the first N records with a search token in memory
   only, so a search returns an exact number of results. */
function startServer() {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT) || !existsSync(file) || path === "/") {
      response.writeHead(404).end();
      return;
    }
    let body = readFileSync(file);
    const library = LIBRARIES.find((item) => item.data === path);
    if (library) {
      body = `${body}\n;${JSON.stringify(FIXTURE_SIZES)}.forEach((n) => ${library.variable}`
        + `.filter((r) => r.recommendedUse !== "Not recommended for public library inclusion")`
        + `.slice(0, n).forEach((r) => { r.${library.field} = (r.${library.field} || "") + " qn" + n + "z"; }));\n`;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    response.end(body);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function startBrowser() {
  if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}; set CHROME_PATH`);
  const profile = mkdtempSync(join(tmpdir(), "pagination-check-"));
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "about:blank"]);
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Chrome did not start")), 20000);
    chrome.stderr.on("data", (chunk) => {
      const match = String(chunk).match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const socket = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve) => { socket.onopen = resolve; });

  let nextId = 0;
  const pending = new Map();
  const errors = [];
  socket.onmessage = (message) => {
    const data = JSON.parse(message.data);
    if (data.id) { pending.get(data.id)(data); pending.delete(data.id); }
    else if (data.method === "Runtime.exceptionThrown") errors.push(data.params.exceptionDetails.exception?.description || data.params.exceptionDetails.text);
    else if (data.method === "Runtime.consoleAPICalled" && data.params.type === "error") errors.push("console.error");
  };
  const send = (method, params = {}) => new Promise((resolve) => {
    pending.set(++nextId, resolve);
    socket.send(JSON.stringify({ id: nextId, method, params }));
  });
  const evaluate = async (expression) => {
    const reply = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception.description);
    return reply.result.result.value;
  };
  const close = () => new Promise((resolve) => {
    chrome.on("exit", () => { rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); resolve(); });
    socket.close();
    chrome.kill();
  });
  await send("Runtime.enable");
  await send("Page.enable");
  return { send, evaluate, errors, close };
}

const STATE = `(() => {
  const button = document.getElementById("showMore");
  const visible = button.getClientRects().length > 0 && getComputedStyle(button).visibility !== "hidden";
  const previous = document.activeElement;
  button.focus();
  const focusable = document.activeElement === button;
  button.blur();
  previous?.focus?.();
  return {
    shown: document.querySelectorAll("#resourceGrid .resource-card").length,
    visible, focusable, label: button.textContent.trim()
  };
})()`;

async function main() {
  const server = await startServer();
  const browser = await startBrowser();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const failures = [];
  let checks = 0;

  const expect = async (label, shown, more) => {
    const state = await browser.evaluate(STATE);
    const wanted = more ? { shown, visible: true, focusable: true, label: `Show ${more} More` } : { shown, visible: false, focusable: false };
    checks += 1;
    const wrong = Object.keys(wanted).filter((key) => state[key] !== wanted[key]);
    if (wrong.length) failures.push(`${label}: ${wrong.map((key) => `${key}=${state[key]} (expected ${wanted[key]})`).join(", ")}`);
  };
  const search = async (query) => {
    await browser.evaluate(`(() => { const box = document.getElementById("librarySearch"); box.value = ${JSON.stringify(query)}; box.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await sleep(300);
  };
  const click = (id) => browser.evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);

  try {
    for (const width of [1280, 375]) {
      await browser.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: width < 600 });
      for (const library of LIBRARIES) {
        const at = (step) => `${library.name} @${width}px, ${step}`;
        await browser.send("Page.navigate", { url: base + library.page });
        await sleep(1200);
        const total = await browser.evaluate(`${library.variable}.filter((r) => r.recommendedUse !== "Not recommended for public library inclusion").length`);

        await expect(at("unfiltered"), PAGE_SIZE, Math.min(PAGE_SIZE, total - PAGE_SIZE));
        for (const [query, count] of [["qnnonez", 0], ["qn1z", 1], ["qn3z", 3], ["qn12z", 12]]) {
          await search(query);
          await expect(at(`${count} matches`), count, 0);
        }

        await search("qn13z");
        await expect(at("13 matches"), 12, 1);
        await click("showMore");
        await expect(at("13 matches, expanded"), 13, 0);

        await search("qn24z");
        await expect(at("24 matches"), 12, 12);
        await click("showMore");
        await expect(at("24 matches, expanded"), 24, 0);

        await search("qn30z");
        await expect(at("30 matches"), 12, 12);
        await click("showMore");
        await expect(at("30 matches, second batch"), 24, 6);
        await click("showMore");
        await expect(at("30 matches, third batch"), 30, 0);

        await search("qn24z");
        await expect(at("new search resets the batch"), 12, 12);
        await click("showMore");
        await click("paFilter");
        const paCount = await browser.evaluate(`${library.variable}.filter((r) => r.paSpecific && String(r.${library.field}).includes("qn24z")).length`);
        const paMore = Math.max(0, Math.min(PAGE_SIZE, paCount - PAGE_SIZE));
        await expect(at(`filter change resets the batch (${paCount} matches)`), Math.min(paCount, PAGE_SIZE), paMore);

        await click("clearFilters");
        await expect(at("filters cleared"), PAGE_SIZE, Math.min(PAGE_SIZE, total - PAGE_SIZE));
        for (let i = 0; i < Math.ceil(total / PAGE_SIZE) - 1; i += 1) await click("showMore");
        await expect(at(`all ${total} loaded`), total, 0);

        await search("qn13z");
        await browser.evaluate(`document.getElementById("showMore").focus()`);
        const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" };
        await browser.send("Input.dispatchKeyEvent", { type: "keyDown", ...enter });
        await browser.send("Input.dispatchKeyEvent", { type: "keyUp", ...enter });
        await sleep(100);
        await expect(at("keyboard activation"), 13, 0);
      }
    }
    for (const error of browser.errors) failures.push(`page error: ${error}`);
  } finally {
    await browser.close();
    server.close();
  }

  if (failures.length) {
    failures.forEach((failure) => console.log(`ERROR: ${failure}`));
    console.log(`Pagination visibility check FAILED: ${failures.length} of ${checks} checks.`);
    process.exit(1);
  }
  console.log(`Pagination visibility check passed: ${checks} checks across ${LIBRARIES.length} libraries at 1280px and 375px.`);
}

main().catch((error) => {
  console.error(`ERROR: ${error.message}`);
  process.exit(2);
});
