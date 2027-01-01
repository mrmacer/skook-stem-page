/*
 * Browser regression check for the shared header: exactly one navigation mode
 * at each width, nothing in the header off screen, a 44px hamburger target, the
 * hamburger menu, audience accordions and desktop dropdowns working by pointer,
 * keyboard and touch on every page, and aria-expanded matching what is shown.
 *
 *   node scripts/check_responsive_nav.mjs
 *
 * Page content that overflows on its own is listed separately and does not
 * fail this check. No dependencies. Needs Node 22+ and Chrome/Chromium (set
 * CHROME_PATH if it is not in the default macOS location).
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = normalize(join(fileURLToPath(import.meta.url), "..", ".."));
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DESKTOP_FROM = 980; // Must match css/styles.css and js/main.js.
const WIDTHS = [320, 375, 520, 768, 769, 800, 900, 930, 937, 940, 941, 960, 979, 980, 1024, 1440];
const PAGES = readdirSync(ROOT).filter((file) => file.endsWith(".html")).sort();
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp", ".jpg": "image/jpeg" };
const KEYS = {
  Enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  Space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  Escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  Tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function startServer() {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const file = normalize(join(ROOT, path));
    if (!file.startsWith(ROOT) || !existsSync(file) || path === "/") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    response.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function startBrowser({ scrollbars = false } = {}) {
  if (!existsSync(CHROME)) throw new Error(`Chrome not found at ${CHROME}; set CHROME_PATH`);
  const profile = mkdtempSync(join(tmpdir(), "nav-check-"));
  const flags = ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run"];
  if (!scrollbars) flags.push("--hide-scrollbars");
  const chrome = spawn(CHROME, [...flags, "about:blank"]);
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Chrome did not start")), 20000);
    let output = "";
    chrome.stderr.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/DevTools listening on ws:\/\/[^:]+:(\d+)\//);
      if (match) { clearTimeout(timer); resolve(match[1]); }
    });
  });
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const socket = new WebSocket(targets.find((target) => target.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve) => { socket.onopen = resolve; });

  let nextId = 0;
  let loaded = () => {};
  const pending = new Map();
  const errors = [];
  socket.onmessage = (message) => {
    const data = JSON.parse(message.data);
    if (data.id) { pending.get(data.id)(data); pending.delete(data.id); }
    else if (data.method === "Page.loadEventFired") loaded();
    else if (data.method === "Runtime.exceptionThrown") errors.push(data.params.exceptionDetails.exception?.description || data.params.exceptionDetails.text);
    else if (data.method === "Runtime.consoleAPICalled" && data.params.type === "error") errors.push("console.error");
    else if (data.method === "Log.entryAdded" && data.params.entry.level === "error" && !data.params.entry.url?.endsWith("/favicon.ico")) {
      errors.push(`${data.params.entry.text} ${data.params.entry.url || ""}`);
    }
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
  const resize = async (width, height = 900) => {
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(60);
  };
  const waitForLoad = async (action) => {
    let timer;
    const done = new Promise((resolve, reject) => {
      loaded = resolve;
      timer = setTimeout(() => reject(new Error("page did not load within 20s")), 20000);
    });
    await action();
    await done.finally(() => clearTimeout(timer));
    await evaluate("document.fonts.ready.then(() => true)");
  };
  const press = async (name) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", ...KEYS[name] });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...KEYS[name] });
    await sleep(30);
  };
  const center = (selector) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    element.scrollIntoView({ block: "nearest", behavior: "instant" });
    const box = element.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  })()`);
  const click = async (selector) => {
    const point = await center(selector);
    await send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...point });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...point });
    await sleep(30);
  };
  const tap = async (selector) => {
    const point = await center(selector);
    await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await sleep(120);
  };
  const close = () => new Promise((resolve) => {
    chrome.on("exit", () => { rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); resolve(); });
    socket.close();
    chrome.kill();
  });
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Log.enable");
  return { send, evaluate, resize, waitForLoad, press, click, tap, errors, close };
}

const LAYOUT = `(() => {
  const shown = (element) => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden";
  const width = document.documentElement.clientWidth;
  const header = document.querySelector(".site-header");
  const links = header.querySelector(".nav-links");
  const offscreen = [...header.querySelectorAll("*")].filter(shown).filter((element) => {
    const box = element.getBoundingClientRect();
    return box.right > width + 0.5 || box.left < -0.5;
  }).map((element) => element.className || element.tagName);
  const brand = header.querySelector(".nav-brand").getBoundingClientRect();
  const linkBox = links.getBoundingClientRect();
  const button = header.querySelector(".nav-hamburger").getBoundingClientRect();
  return {
    target: [button.width, button.height],
    desktop: shown(links),
    hamburger: shown(header.querySelector(".nav-hamburger")),
    mobileMenu: shown(header.querySelector(".mobile-nav")),
    offscreen,
    crowded: shown(links) && (linkBox.left < brand.right - 0.5 || links.scrollWidth > links.clientWidth + 1),
    rightGap: shown(links) ? width - linkBox.right : null,
    overflow: document.documentElement.scrollWidth - width,
  };
})()`;

const LINKS = `(() => {
  const hrefs = (selector) => [...new Set([...document.querySelectorAll(selector)].map((a) => a.getAttribute("href")))].sort();
  return {
    desktop: hrefs(".nav-links a"),
    mobile: hrefs(".mobile-nav a"),
    desktopActive: hrefs(".nav-links a.active"),
    mobileActive: hrefs(".mobile-nav a.active"),
    groupsMarked: [...document.querySelectorAll("[data-mobile-nav-group]")]
      .every((group) => group.classList.contains("has-active") === Boolean(group.querySelector(".active"))),
    wired: document.querySelector(".nav-hamburger").getAttribute("aria-controls") === document.querySelector(".mobile-nav").id,
  };
})()`;

const MENU = `(() => {
  const button = document.querySelector(".nav-hamburger");
  const menu = document.querySelector(".mobile-nav");
  return {
    expanded: button.getAttribute("aria-expanded"),
    open: menu.getClientRects().length > 0,
    openGroups: [...menu.querySelectorAll(".mobile-nav-panel")].filter((panel) => !panel.hidden).map((panel) => panel.id),
    focus: document.activeElement.getAttribute("aria-controls") || document.activeElement.getAttribute("href") || document.activeElement.tagName,
  };
})()`;

/* [aria-expanded, actually visible] for each desktop dropdown. */
const DROPDOWNS = `[...document.querySelectorAll(".nav-dropdown")].map((dropdown) => {
  const menu = dropdown.querySelector(".nav-dropdown-menu");
  return [
    dropdown.querySelector(".nav-dropdown-toggle").getAttribute("aria-expanded") === "true",
    menu.getClientRects().length > 0 && getComputedStyle(menu).visibility !== "hidden",
  ];
})`;

/* The whole 44px square around the hamburger's centre reaches the button. */
const HAMBURGER_EDGES = `(() => {
  const button = document.querySelector(".nav-hamburger");
  const box = button.getBoundingClientRect();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  return [[-21, -21], [21, -21], [-21, 21], [21, 21]].map(([dx, dy]) => ({
    x: x + dx, y: y + dy, hit: button.contains(document.elementFromPoint(x + dx, y + dy)),
  }));
})()`;

/* Every visible menu control can be scrolled to and is what a finger would hit. */
const REACHABLE = `(() => {
  const width = document.documentElement.clientWidth;
  const controls = [...document.querySelectorAll(".mobile-nav a, .mobile-nav button")].filter((el) => el.getClientRects().length);
  const blocked = controls.filter((el) => {
    el.scrollIntoView({ block: "nearest", behavior: "instant" });
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return box.left < -0.5 || box.right > width + 0.5 || !el.contains(hit);
  }).map((el) => el.textContent.trim() || el.getAttribute("aria-label"));
  document.querySelector(".mobile-nav").scrollTop = 0;
  const smallest = Math.min(...controls.map((el) => { const box = el.getBoundingClientRect(); return Math.min(box.width, box.height); }));
  const hamburger = document.querySelector(".nav-hamburger").getBoundingClientRect();
  return { blocked, smallest, hamburger: [Math.round(hamburger.width), Math.round(hamburger.height)] };
})()`;

const FOCUS_RING = `(() => {
  const el = document.activeElement;
  const style = getComputedStyle(el);
  return {
    inHeader: Boolean(el.closest(".site-header")),
    ring: el.matches(":focus-visible") && style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0,
    name: el.getAttribute("aria-label") || el.textContent.trim() || el.getAttribute("href"),
  };
})()`;

async function main() {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await startBrowser();
  const failures = [];
  const contentOverflow = new Map();
  let checks = 0;
  let hamburgerSize;
  let smallestTarget = Infinity;

  const check = (condition, label) => {
    checks += 1;
    if (!condition) failures.push(label);
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const open = (page) => browser.waitForLoad(() => browser.send("Page.navigate", { url: base + page }));
  const menu = () => browser.evaluate(MENU);
  const focus = (selector) => browser.evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);

  const checkLayout = async (label, width, layoutBrowser = browser) => {
    const state = await layoutBrowser.evaluate(LAYOUT);
    const desktop = width >= DESKTOP_FROM;
    check(state.desktop === desktop && state.hamburger === !desktop, `${label}: expected ${desktop ? "desktop" : "hamburger"} navigation only, got links=${state.desktop} hamburger=${state.hamburger}`);
    check(!state.mobileMenu, `${label}: mobile menu shows while closed`);
    check(state.offscreen.length === 0, `${label}: header elements off screen: ${state.offscreen.slice(0, 3).join(", ")}`);
    check(!state.crowded, `${label}: desktop links are squeezed or overlap the logos`);
    if (!desktop) check(state.target[0] >= 44 && state.target[1] >= 44, `${label}: hamburger target is ${state.target.join("x")}px`);
    return state;
  };

  const testMobile = async (page, width) => {
    const at = `${page} @${width}px mobile`;
    await browser.resize(width, 1024);
    await open(page);

    const links = await browser.evaluate(LINKS);
    check(links.wired, `${at}: hamburger aria-controls does not name the menu`);
    const missing = links.desktop.filter((href) => !links.mobile.includes(href));
    check(missing.length === 0, `${at}: desktop destinations missing from the menu: ${missing.join(", ")}`);
    check(same(links.desktopActive, links.mobileActive), `${at}: active link differs, desktop ${links.desktopActive} vs menu ${links.mobileActive}`);
    check(links.groupsMarked, `${at}: active audience group is not highlighted`);

    // Pointer: open, accordions one at a time, close.
    check((await menu()).expanded === "false", `${at}: aria-expanded is not false at load`);
    await browser.click(".nav-hamburger");
    let state = await menu();
    check(state.open && state.expanded === "true", `${at}: click did not open the menu`);
    for (const id of ["mobile-students-menu", "mobile-teachers-menu", "mobile-districts-menu", "mobile-community-menu"]) {
      const toggle = `[aria-controls="${id}"]`;
      await browser.click(toggle);
      state = await menu();
      const expanded = await browser.evaluate(`document.querySelector('${toggle}').getAttribute("aria-expanded")`);
      check(same(state.openGroups, [id]) && expanded === "true", `${at}: ${id} did not open on its own`);
      const reach = await browser.evaluate(REACHABLE);
      check(reach.blocked.length === 0, `${at}: unreachable with ${id} open: ${reach.blocked.join(", ")}`);
      hamburgerSize = reach.hamburger;
      smallestTarget = Math.min(smallestTarget, reach.smallest);
    }
    await browser.click(".nav-hamburger");
    state = await menu();
    check(!state.open && state.expanded === "false" && state.openGroups.length === 0, `${at}: second click did not close and reset the menu`);
    await browser.click(".nav-hamburger");
    await browser.evaluate(`document.querySelector("main").dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
    check(!(await menu()).open, `${at}: outside click did not close the menu`);

    // The edges of the 44px target work, not only the icon.
    for (const edge of await browser.evaluate(HAMBURGER_EDGES)) {
      check(edge.hit, `${at}: a corner of the hamburger target is not clickable`);
      for (const type of ["mousePressed", "mouseReleased"]) await browser.send("Input.dispatchMouseEvent", { type, button: "left", clickCount: 1, x: edge.x, y: edge.y });
      await sleep(30);
    }
    check(!(await menu()).open, `${at}: four corner clicks should leave the menu closed`);

    // Keyboard: Enter and Space, then Escape from an accordion and from the menu.
    await focus(".nav-hamburger");
    await browser.press("Enter");
    check((await menu()).open, `${at}: Enter did not open the menu`);
    await browser.press("Space");
    check(!(await menu()).open, `${at}: Space did not close the menu`);
    await browser.press("Space");
    check((await menu()).open, `${at}: Space did not open the menu`);
    const teachers = '[aria-controls="mobile-teachers-menu"]';
    for (const key of ["Enter", "Space"]) {
      await focus(teachers);
      await browser.press(key);
      check(same((await menu()).openGroups, ["mobile-teachers-menu"]), `${at}: ${key} did not open the accordion`);
      await browser.press(key);
      check((await menu()).openGroups.length === 0, `${at}: ${key} did not close the accordion`);
    }
    await browser.press("Enter");
    await focus('#mobile-teachers-menu a');
    await browser.press("Escape");
    state = await menu();
    check(state.open && state.openGroups.length === 0 && state.focus === "mobile-teachers-menu", `${at}: Escape should close only the accordion and return focus to its toggle`);
    await browser.press("Escape");
    state = await menu();
    check(!state.open && state.expanded === "false" && state.focus === "mobile-navigation", `${at}: Escape should close the menu and focus the hamburger`);

    // Focus indicators while tabbing through the open menu.
    await browser.press("Enter");
    const ringless = [];
    let tabbed = 0;
    for (let i = 0; i < 20; i += 1) {
      await browser.press("Tab");
      const ring = await browser.evaluate(FOCUS_RING);
      if (!ring.inHeader) break;
      tabbed += 1;
      if (!ring.ring) ringless.push(ring.name);
    }
    check(tabbed >= 11, `${at}: only ${tabbed} menu controls reachable with Tab`);
    check(ringless.length === 0, `${at}: no visible focus ring on ${ringless.join(", ")}`);

    // Resizing to desktop closes the menu.
    await browser.resize(DESKTOP_FROM, 1024);
    await sleep(60);
    state = await menu();
    check(!state.open && state.expanded === "false", `${at}: menu stayed open after widening to ${DESKTOP_FROM}px`);
  };

  const testDesktop = async (page, width) => {
    const at = `${page} @${width}px desktop`;
    await browser.resize(width, 900);
    await open(page);
    const count = await browser.evaluate(`document.querySelectorAll(".nav-dropdown").length`);
    check(count === 4, `${at}: expected 4 dropdowns, found ${count}`);
    for (const id of ["nav-students-menu", "nav-teachers-menu", "nav-districts-menu", "nav-community-menu"]) {
      const toggle = `[aria-controls="${id}"]`;
      const state = () => browser.evaluate(`(() => {
        const menu = document.getElementById("${id}");
        const box = menu.getBoundingClientRect();
        return {
          expanded: document.querySelector('${toggle}').getAttribute("aria-expanded"),
          open: menu.getClientRects().length > 0,
          inside: box.left >= 0 && box.right <= document.documentElement.clientWidth,
          focused: document.activeElement === document.querySelector('${toggle}'),
        };
      })()`);
      for (const key of ["Enter", "Space"]) {
        await focus(toggle);
        await browser.press(key);
        let now = await state();
        check(now.open && now.expanded === "true", `${at}: ${key} did not open ${id}`);
        check(now.inside, `${at}: ${id} opens off screen`);
        await browser.press("Escape");
        now = await state();
        check(!now.open && now.expanded === "false" && now.focused, `${at}: Escape did not close ${id} and restore focus`);
      }
    }
    // Focus indicators across the whole desktop bar.
    await browser.evaluate(`document.activeElement.blur()`);
    await focus(".logo-link");
    const ringless = [];
    for (let i = 0; i < 16; i += 1) {
      await browser.press("Tab");
      const ring = await browser.evaluate(FOCUS_RING);
      if (!ring.inHeader) break;
      if (!ring.ring) ringless.push(ring.name);
    }
    check(ringless.length === 0, `${at}: no visible focus ring on ${ringless.join(", ")}`);
    // Mouse hover opens a dropdown.
    await browser.evaluate(`document.activeElement.blur()`);
    const point = await browser.evaluate(`(() => { const box = document.querySelector(".nav-dropdown > a[href='community.html']").getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await sleep(60);
    check(await browser.evaluate(`document.getElementById("nav-community-menu").getClientRects().length > 0`), `${at}: hover did not open the Community menu`);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 800 });
  };

  const moveTo = async (selector) => {
    const point = await browser.evaluate(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
    await sleep(30);
  };
  const moveAway = async () => {
    await browser.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 800 });
    await sleep(30);
  };
  // Dropdown `index` is open or shut as given, every other one is shut, and
  // each aria-expanded agrees with what is on screen.
  const expectDropdown = async (label, index, isOpen) => {
    const states = await browser.evaluate(DROPDOWNS);
    const right = states.every(([expanded, visible], i) => expanded === visible && visible === (isOpen && i === index));
    check(right, `${label}: expected ${isOpen ? "open" : "closed"}, [aria-expanded, visible] = ${JSON.stringify(states)}`);
  };

  const testDropdownPointer = async (page) => {
    await browser.resize(DESKTOP_FROM, 900);
    await open(page);
    const ids = ["nav-students-menu", "nav-teachers-menu", "nav-districts-menu", "nav-community-menu"];
    for (const [index, id] of ids.entries()) {
      const at = `${page} ${id}`;
      const toggle = `[aria-controls="${id}"]`;
      const blur = () => browser.evaluate(`document.activeElement.blur()`);
      await blur();
      await moveAway();

      await moveTo(toggle);
      await expectDropdown(`${at}, hover`, index, true);
      await moveAway();
      await expectDropdown(`${at}, pointer leaves a hover-opened menu`, index, false);

      await moveTo(toggle);
      await browser.click(toggle);
      await expectDropdown(`${at}, click on a hover-opened menu`, index, true);
      await blur(); // Safari does not focus a clicked button.
      await moveAway();
      await expectDropdown(`${at}, pointer leaves a clicked menu`, index, true);
      await browser.click(toggle);
      await expectDropdown(`${at}, second click`, index, false);
      await moveAway();

      // Focus left on the button by the mouse must not hold a hover menu open.
      await moveTo(toggle);
      await moveAway();
      await expectDropdown(`${at}, hover after clicking`, index, false);

      await blur();
      await moveTo(toggle);
      await browser.press("Escape");
      await expectDropdown(`${at}, Escape while hovering`, index, false);
      await browser.click(toggle);
      await expectDropdown(`${at}, click after Escape`, index, true);
      await browser.evaluate(`document.querySelector("main").dispatchEvent(new MouseEvent("click", { bubbles: true }))`);
      await expectDropdown(`${at}, outside click`, index, false);
      await moveAway();

      await focus(toggle);
      await moveTo(toggle);
      await browser.press("Enter");
      await expectDropdown(`${at}, Enter on a hover-opened menu`, index, false);
      await browser.press("Space");
      await expectDropdown(`${at}, Space`, index, true);
      await moveAway();
      await expectDropdown(`${at}, pointer leaves a keyboard-opened menu`, index, true);
      await focus(`#${id} a`);
      await browser.press("Escape");
      await expectDropdown(`${at}, Escape from a menu link`, index, false);
      check(await browser.evaluate(`document.activeElement === document.querySelector('${toggle}')`), `${at}: Escape did not return focus to the toggle`);

      await browser.click(toggle);
      const other = (index + 1) % ids.length;
      await moveTo(`[aria-controls="${ids[other]}"]`);
      await expectDropdown(`${at}, hovering the next dropdown`, other, true);
    }
    // Links in a hover-opened menu still navigate.
    await browser.evaluate(`document.activeElement.blur()`);
    await moveAway();
    await moveTo('[aria-controls="nav-teachers-menu"]');
    await browser.waitForLoad(() => browser.click('#nav-teachers-menu a[href="steels-support.html"]'));
    check(await browser.evaluate(`location.pathname`) === "/steels-support.html", `${page}: dropdown link did not navigate`);
    await moveAway();
  };

  try {
    for (const width of WIDTHS) {
      await browser.resize(width);
      for (const page of PAGES) {
        await open(page);
        // Lazy images affect content overflow, so load them before measuring.
        await browser.evaluate(`Promise.all([...document.images].map((img) => { img.loading = "eager"; return img.decode().catch(() => {}); })).then(() => true)`);
        const state = await checkLayout(`${page} @${width}px`, width);
        if (state.overflow > 0) {
          if (!contentOverflow.has(page)) contentOverflow.set(page, []);
          contentOverflow.get(page).push(`${width}px:${state.overflow}`);
        }
      }
    }

    for (const page of PAGES) {
      await testMobile(page, 820);
      await testDesktop(page, DESKTOP_FROM);
      await testDropdownPointer(page);
    }
    await testMobile("index.html", 320);
    await testMobile("index.html", DESKTOP_FROM - 1);
    await testDesktop("index.html", 1440);

    // Direct navigation from the menu, including an in-page section link.
    for (const [from, group, href] of [["index.html", "mobile-teachers-menu", "edtech-ai.html"], ["about.html", "mobile-students-menu", "events.html#competitions"]]) {
      await browser.resize(800, 1024);
      await open(from);
      await browser.click(".nav-hamburger");
      await browser.click(`[aria-controls="${group}"]`);
      try {
        await browser.waitForLoad(() => browser.click(`#${group} a[href="${href}"]`));
      } catch (error) {
        check(false, `menu link ${href}: ${error.message}`);
        continue;
      }
      const where = await browser.evaluate(`location.pathname.slice(1) + location.hash`);
      check(where === href, `menu link ${href}: landed on ${where}`);
      const links = await browser.evaluate(LINKS);
      check(links.mobileActive.includes(href) && same(links.desktopActive, links.mobileActive), `menu link ${href}: active state is ${links.mobileActive}`);
      check(!(await menu()).open, `menu link ${href}: menu still open on the new page`);
    }

    // Touch on tablet portrait widths.
    await browser.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    for (const width of [769, 820, DESKTOP_FROM - 1]) {
      await browser.resize(width, 1180);
      await open("teachers.html");
      await browser.tap(".nav-hamburger");
      check((await menu()).open, `touch @${width}px: tap did not open the menu`);
      await browser.tap('[aria-controls="mobile-community-menu"]');
      check(same((await menu()).openGroups, ["mobile-community-menu"]), `touch @${width}px: tap did not open the accordion`);
      await browser.tap(".nav-hamburger");
      check(!(await menu()).open, `touch @${width}px: tap did not close the menu`);
    }
    // Touch-only tablets in landscape get the desktop bar: tap opens and closes.
    for (const width of [1024, 1180]) {
      await browser.resize(width, 820);
      await open("teachers.html");
      for (const [index, id] of ["nav-students-menu", "nav-teachers-menu"].entries()) {
        await browser.tap(`[aria-controls="${id}"]`);
        await expectDropdown(`touch @${width}px ${id}, first tap`, index, true);
        await browser.tap(`[aria-controls="${id}"]`);
        await expectDropdown(`touch @${width}px ${id}, second tap`, index, false);
      }
    }
    await browser.send("Emulation.setTouchEmulationEnabled", { enabled: false });

    // A classic scrollbar (Windows) takes layout width that media queries still count.
    const scrollbarBrowser = await startBrowser({ scrollbars: true });
    try {
      for (const width of [DESKTOP_FROM - 1, DESKTOP_FROM, 1024]) {
        await scrollbarBrowser.resize(width);
        for (const page of PAGES) {
          await scrollbarBrowser.waitForLoad(() => scrollbarBrowser.send("Page.navigate", { url: base + page }));
          await checkLayout(`${page} @${width}px with scrollbar`, width, scrollbarBrowser);
        }
      }
    } finally {
      await scrollbarBrowser.close();
    }

    for (const error of browser.errors) failures.push(`page error: ${error}`);
  } finally {
    await browser.close();
    server.close();
  }

  console.log(`Hamburger size ${hamburgerSize?.join("x")}px; smallest control inside the menu ${smallestTarget}px.`);
  if (contentOverflow.size) {
    console.log("Page content overflow (not the header, does not fail this check):");
    for (const [page, widths] of contentOverflow) console.log(`  ${page} ${widths.join(" ")}`);
  }
  if (failures.length) {
    failures.slice(0, 40).forEach((failure) => console.log(`ERROR: ${failure}`));
    console.log(`Responsive navigation check FAILED: ${failures.length} failures in ${checks} checks.`);
    process.exit(1);
  }
  console.log(`Responsive navigation check passed: ${checks} checks across ${PAGES.length} pages and ${WIDTHS.length} widths.`);
}

main().catch((error) => {
  console.error(`ERROR: ${error.message}`);
  process.exit(2);
});
