import { openApp } from "./test/pageserve.mjs";
const app = await openApp({ ribbon: true, wait: 500 });
if (app.skip) { console.log("no app:", app.skip); process.exit(0); }
const { page } = app;
const dump = async (l) => console.log(l, JSON.stringify(await page.evaluate(() => ({
  lang: document.documentElement.lang,
  headerKids: document.querySelector("header")?.children.length,
  groups: document.querySelectorAll("header .tb-group").length,
  banners: [...document.querySelectorAll("[class*=banner],[class*=notice],[class*=crash]")].map(e => e.textContent.slice(0,60)),
  body: (document.body.innerText || "").replace(/\s+/g, " ").slice(0, 120),
}))));
await dump("fresh:  ");
const bodyPane = await page.evaluate(() => document.querySelector('[data-ml="scope"] [data-i18n="scope.body"]')?.closest("section.pane")?.getAttribute("data-pane"));
await page.click(`section[data-pane="${bodyPane}"] [data-ml="mode"]`);
await page.click('[data-ml-mode="preview"]');
await page.waitForSelector(".preview-host").catch(() => {});
await page.waitForTimeout(600);
await page.reload({ waitUntil: "networkidle" });
await page.waitForTimeout(5000);
await dump("reload: ");
await app.close();
