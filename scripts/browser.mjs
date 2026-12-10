/**
 * Playwright 浏览器启动助手：
 * 优先使用环境变量 PLAYWRIGHT_EXECUTABLE_PATH；否则在常见缓存/系统位置寻找
 * 可用的 Chromium/headless_shell；都没有时交给 Playwright 自带浏览器
 * （Docker 镜像中执行过 `npx playwright install chromium`）。
 */
import { existsSync } from "node:fs";
import { chromium } from "playwright";

const CANDIDATES = [
  "/home/node/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell",
  "/root/.cache/ms-playwright/chromium_headless_shell-1148/chrome-linux/headless_shell",
  "/home/node/.cache/ms-playwright/chromium-1148/chrome-linux/chrome",
  "/root/.cache/ms-playwright/chromium-1148/chrome-linux/chrome",
  "/home/node/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
  "/root/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
];

export function resolveExecutablePath() {
  if (process.env.PLAYWRIGHT_EXECUTABLE_PATH && existsSync(process.env.PLAYWRIGHT_EXECUTABLE_PATH)) {
    return process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  }
  for (const candidate of CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

export async function launchBrowser(options = {}) {
  const executablePath = resolveExecutablePath();
  const launchOptions = {
    headless: true,
    ...options,
    args: ["--no-sandbox", "--disable-breakpad", "--disable-crash-reporter", "--disable-dev-shm-usage", ...(options.args ?? [])],
  };
  if (executablePath) launchOptions.executablePath = executablePath;
  const browser = await chromium.launch(launchOptions);
  return browser;
}
