// Real-browser tests for the built <bolna-widget> bundle (dist/bolna-widget.min.js) on a page with hostile CSS.
// The fixture server stands in for Bolna's /web-call/public-session; its sessions point at an unroutable SIP
// host, so a call can start and fail but never connect (see webcall.spec.ts).
import { expect, test, type Page } from "@playwright/test";

declare global {
  interface Window {
    widgetEvents: Array<[string, unknown]>;
  }
}

const open = (page: Page, query = "") => page.goto(`/e2e/fixtures/widget.html${query ? `?${query}` : ""}`);
const status = (page: Page) => page.locator("bolna-widget .status").first();

for (const variant of ["pill", "orb", "button", "card"]) {
  test(`${variant}: renders in its own shadow DOM, untouched by the page's CSS`, async ({ page }) => {
    await open(page, `variant=${variant}`);
    const main = page.locator("bolna-widget .main");
    await expect(main).toBeVisible();
    await expect(main).toHaveAttribute("aria-label", "Start a voice call: Talk to Bolna");
    const look = await main.evaluate((el) => {
      const style = getComputedStyle(el);
      return { background: style.backgroundColor, border: style.borderTopStyle };
    });
    expect(look.background).not.toBe("rgb(255, 0, 0)");
    expect(look.border).not.toBe("dashed");
    const floating = await page.locator("bolna-widget").evaluate((el) => el.hasAttribute("data-floating"));
    expect(floating).toBe(variant !== "card");
  });
}

test("heading, subheading, colour, theme and position come from attributes", async ({ page }) => {
  await open(page, "heading=Ask%20Acme&subheading=We%20speak%20Hindi&color=%23ff5a1f&theme=dark&position=bottom-left");
  const widget = page.locator("bolna-widget");
  await expect(page.locator("bolna-widget .heading").first()).toHaveText("Ask Acme");
  await expect(status(page)).toHaveText("We speak Hindi");
  const placed = await widget.evaluate((el) => {
    const style = getComputedStyle(el);
    return { accent: el.style.getPropertyValue("--bw-accent"), left: style.left, position: style.position };
  });
  expect(placed).toEqual({ accent: "#ff5a1f", left: "24px", position: "fixed" });
});

test("a colour that isn't a CSS colour falls back to the default", async ({ page }) => {
  await open(page, "color=brand-blue");
  const accent = await page.locator("bolna-widget").evaluate((el) => el.style.getPropertyValue("--bw-accent"));
  expect(accent).toBe("#141414");
});

test("a failed call's error event stays on the widget and never reaches window", async ({ page }) => {
  await open(page, "public-key=pk_revoked");
  await page.evaluate(() => {
    (window as any).windowErrors = 0;
    window.addEventListener("error", () => (window as any).windowErrors++);
  });
  await page.locator("bolna-widget .main").click();
  await expect(status(page)).toHaveText("Unavailable right now");
  expect(await page.evaluate(() => (window as any).windowErrors)).toBe(0);
  const events = await page.evaluate(() => window.widgetEvents.map(([name]) => name));
  expect(events).toContain("error");
});

test("moving the widget to another spot on the page keeps it working", async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const widget = document.querySelector("bolna-widget")!;
    document.body.appendChild(widget);
  });
  await expect(page.locator("bolna-widget .main")).toHaveAttribute("aria-label", "Start a voice call: Talk to Bolna");
});

test("text in attributes is shown as text, never as markup", async ({ page }) => {
  await open(page, `heading=${encodeURIComponent('<img src=x onerror="window.pwned=1">')}`);
  await expect(page.locator("bolna-widget .heading").first()).toHaveText('<img src=x onerror="window.pwned=1">');
  expect(await page.evaluate(() => (window as any).pwned)).toBeUndefined();
});

test("a click starts a call with the key, agent, variables and language, then shows a failed connection", async ({
  page,
}) => {
  await open(page, `language=hi&variables=${encodeURIComponent('{"first_name":"Asha"}')}`);
  const request = page.waitForRequest("**/web-call/public-session");
  await page.locator("bolna-widget .main").click();
  expect((await request).postDataJSON()).toEqual({
    public_key: "pk_valid",
    agent_id: "agent_e2e",
    variables: { first_name: "Asha" },
    language: "hi",
  });
  await expect(status(page)).toHaveText("Couldn't connect, try again", { timeout: 12_000 });
  const events = await page.evaluate(() => window.widgetEvents.map(([name, detail]) => [name, (detail as any)?.code]));
  expect(events).toContainEqual(["error", "connect_failed"]);
});

test("a revoked key leaves the widget quietly unavailable", async ({ page }) => {
  await open(page, "public-key=pk_revoked");
  await page.locator("bolna-widget .main").click();
  await expect(status(page)).toHaveText("Unavailable right now");
  const events = await page.evaluate(() => window.widgetEvents.map(([name, detail]) => [name, (detail as any)?.code]));
  expect(events).toContainEqual(["error", "mint_failed"]);
});

test("a rate limit reads as busy lines", async ({ page }) => {
  await open(page, "public-key=pk_busy");
  await page.locator("bolna-widget .main").click();
  await expect(status(page)).toHaveText("All lines are busy, try again shortly");
});

test("a widget without a key never calls Bolna", async ({ page }) => {
  await open(page, "public-key=");
  let called = false;
  page.on("request", (req) => {
    if (req.url().includes("/web-call/public-session")) called = true;
  });
  await page.locator("bolna-widget .main").click();
  await expect(status(page)).toHaveText("Unavailable right now");
  expect(called).toBe(false);
});

test("variables that aren't a JSON object are left out", async ({ page }) => {
  await open(page, `variables=${encodeURIComponent("[1,2]")}`);
  const request = page.waitForRequest("**/web-call/public-session");
  await page.locator("bolna-widget .main").click();
  expect((await request).postDataJSON()).toEqual({ public_key: "pk_valid", agent_id: "agent_e2e" });
});

test("a host page can mint sessions itself instead of using a public key", async ({ page }) => {
  await open(page, "public-key=");
  let publicCalls = 0;
  page.on("request", (req) => {
    if (req.url().includes("/web-call/public-session")) publicCalls++;
  });
  await page.evaluate(() => {
    (window as any).minted = 0;
    const widget = document.querySelector("bolna-widget") as any;
    widget.getSession = async () => {
      (window as any).minted++;
      return (await fetch("/session/valid", { method: "POST" })).json();
    };
  });
  await page.locator("bolna-widget .main").click();
  await expect(status(page)).toHaveText("Couldn't connect, try again", { timeout: 12_000 });
  expect(await page.evaluate(() => (window as any).minted)).toBe(1);
  expect(publicCalls).toBe(0);
});

