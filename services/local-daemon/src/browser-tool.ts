import { createRequire } from "node:module";

export interface BrowserVerifyInput {
  url: string;
  allowRemote?: boolean;
  timeoutMs?: number;
}

export interface BrowserVerifyResult {
  url: string;
  status: number;
  title: string;
  textSnippet: string;
  consoleErrors: string[];
  browserEngine: "playwright" | "fetch-fallback";
}

function isLocalUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1" || parsed.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

interface PlaywrightModule {
  chromium: {
    launch(opts: { headless: boolean }): Promise<{
      newPage(): Promise<{
        on(event: "console", cb: (msg: { type(): string; text(): string }) => void): void;
        goto(url: string, opts: { timeout: number; waitUntil: "domcontentloaded" }): Promise<{ status(): number } | null>;
        title(): Promise<string>;
        evaluate<T>(fnOrExpr: string | (() => T)): Promise<T>;
      }>;
      close(): Promise<void>;
    }>;
  };
}

function loadPlaywright(): PlaywrightModule | null {
  try {
    const req = createRequire(import.meta.url);
    return req("playwright") as PlaywrightModule;
  } catch {
    return null;
  }
}

/**
 * Verify a live web page (restricted to localhost/127.0.0.1 by default).
 * Uses Playwright headless Chromium if installed, otherwise falls back to HTTP fetch.
 */
export async function verifyWebPage(input: BrowserVerifyInput): Promise<BrowserVerifyResult> {
  if (!input.allowRemote && !isLocalUrl(input.url)) {
    throw new Error("browser_verify only allows localhost / 127.0.0.1 URLs unless allowRemote is explicitly set.");
  }

  const timeoutMs = input.timeoutMs ?? 15_000;
  const pw = loadPlaywright();

  if (pw) {
    const browser = await pw.chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      const consoleErrors: string[] = [];
      page.on("console", (msg) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
      });
      const resp = await page.goto(input.url, { timeout: timeoutMs, waitUntil: "domcontentloaded" });
      const title = await page.title();
      const textSnippet = await page.evaluate<string>("(document.body && document.body.innerText ? document.body.innerText : '').trim().slice(0, 1000)");
      return {
        url: input.url,
        status: resp?.status() ?? 200,
        title,
        textSnippet,
        consoleErrors,
        browserEngine: "playwright",
      };
    } finally {
      await browser.close();
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let currentUrl = input.url;
    let res: Response | null = null;
    for (let hops = 0; hops < 4; hops += 1) {
      res = await fetch(currentUrl, { signal: controller.signal, redirect: "manual" });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get("location");
        if (!location) break;
        const nextUrl = new URL(location, currentUrl).toString();
        if (!input.allowRemote && !isLocalUrl(nextUrl)) {
          throw new Error("browser_verify refused redirect to non-local URL.");
        }
        currentUrl = nextUrl;
        continue;
      }
      break;
    }
    if (!res) throw new Error("browser_verify received no response.");
    const html = (await res.text()).slice(0, 512 * 1024);
    const titleMatch = html.match(/<title[^>]*>([^<]*)<\/title>/i);
    const title = titleMatch?.[1]?.trim() ?? "";
    const textSnippet = html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 1000);
    return {
      url: currentUrl,
      status: res.status,
      title,
      textSnippet,
      consoleErrors: [],
      browserEngine: "fetch-fallback",
    };
  } finally {
    clearTimeout(timer);
  }
}
