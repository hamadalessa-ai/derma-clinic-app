// Promo film (Actions → "Promo film"): pictures of ريم's braces journey in the SDC-branded copy
// (scripts/promo/sdc.sql), in Arabic, for the promo video. FAKE patients only. Pictures go to promo/.
// Each step is in its own try block: a broken step is reported and the rest still runs.
import { createHash, createHmac } from "node:crypto";
import { mkdirSync } from "node:fs";
import { chromium, devices } from "@playwright/test";

const BASE = process.env.SCREENSHOT_BASE_URL ?? "http://derma.localhost:3000";
const PASSWORD = process.env.DEMO_PASSWORD ?? "Demo-Local-2026";
const OUT = "promo";
mkdirSync(OUT, { recursive: true });

const REEM = { file: "D-0027", name: "ريم صالح الدوسري", phone: "0500010027" };
const NOTE = [
  "Ortho consultation: Class I crowding, upper and lower arches.",
  "Plan: fixed metal braces, upper and lower.",
  "Today: brackets bonded, initial NiTi wires placed.",
  "Next visit in 4 weeks for adjustment.",
];

// The visit day: the next Sunday–Thursday after today (Riyadh), so every time is still ahead.
const d = new Date(Date.now() + 3 * 3600_000);
do d.setUTCDate(d.getUTCDate() + 1);
while (d.getUTCDay() === 5 || d.getUTCDay() === 6);
const DAY = d.toISOString().slice(0, 10);
console.log("visit day:", DAY);

const demoId = (key) => {
  const h = createHash("sha1").update(`derma-demo:${key}`).digest("hex");
  const v = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${v}${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const REEM_ID = demoId(`derma:patient:${REEM.file}`);
let narrow = null; // the narrow-screen page for the package close-ups

/** The value of the "تقويم الأسنان" option (not the video consultation). */
const bracesOption = async (select) => {
  for (const o of await select.locator("option").all()) {
    const t = (await o.textContent()).trim();
    if (t.startsWith("تقويم الأسنان")) return o.getAttribute("value");
  }
  throw new Error("no braces option");
};
/** The braces package's own card on the patient file (for a close-up). */
const packageCard = (page) =>
  page
    .getByTestId("package-remaining")
    .first()
    .locator("xpath=ancestor::*[contains(concat(' ', @class, ' '), ' rounded-xl ')][1]");
const shot = async (page, name, opts = {}) => {
  await page.waitForTimeout(opts.wait ?? 600);
  const path = `${OUT}/${name}.jpg`;
  if (opts.locator) await opts.locator.screenshot({ path, type: "jpeg", quality: 92 });
  else await page.screenshot({ path, type: "jpeg", quality: 92, fullPage: !!opts.full });
  console.log("✓", path);
};
const step = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    console.error(`✗ ${name}:`, e.message.split("\n")[0]);
  }
};

const browser = await chromium.launch();
const ar = async (context) => {
  await context.addCookies([{ name: "NEXT_LOCALE", value: "ar", url: BASE }]);
  const page = await context.newPage();
  page.on("dialog", (dlg) => dlg.accept());
  return page;
};
async function staff(email, width = 1280) {
  const ctx = await browser.newContext({
    viewport: { width, height: 800 },
    deviceScaleFactor: 1.5,
    timezoneId: "Asia/Riyadh",
  });
  const page = await ar(ctx);
  await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20000 });
  return page;
}
const phoneCtx = await browser.newContext({ ...devices["iPhone 13"], timezoneId: "Asia/Riyadh" });
const phone = await ar(phoneCtx);

// ── 1–3. The website, the video-consultation option, booking braces online ──
await step("website", async () => {
  await phone.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await phone.evaluate(() => document.fonts.ready);
  await shot(phone, "s01-site-fold");
  const svc = phone.getByText("تقويم الأسنان").first();
  await svc.scrollIntoViewIfNeeded();
  await phone.evaluate(() => window.scrollBy(0, -200));
  await shot(phone, "s01-site-services");
});

let booked = false;
await step("booking", async () => {
  await phone.goto(`${BASE}/book`, { waitUntil: "networkidle" });
  if (await phone.getByTestId("step-branch").count()) {
    await phone.getByTestId("step-branch").locator("button").first().click();
  }
  await phone.getByTestId("step-service").waitFor();
  await shot(phone, "s03-book-services");
  const video = phone.getByTestId("video-services");
  if (await video.count()) {
    await video.scrollIntoViewIfNeeded();
    await shot(phone, "s02-video-option");
    await phone.evaluate(() => window.scrollTo(0, 0));
  }
  await phone.locator("[data-service]", { hasText: "تقويم الأسنان" }).first().click();
  const doc = phone.locator("[data-doctor]").first();
  if (await doc.count()) {
    await shot(phone, "s03-book-doctor");
    await doc.click();
  }
  const dayBtn = phone.locator(`[data-day="${DAY}"]:not([disabled])`);
  await (
    (await dayBtn.count()) ? dayBtn : phone.locator("[data-day]:not([disabled])").nth(1)
  ).click();
  const times = phone.getByTestId("times");
  await times.locator("[data-time], [data-testid=no-times]").first().waitFor();
  const eleven = times.locator('[data-time="11:00"]');
  const time = (await eleven.count()) ? eleven : times.locator("[data-time]").first();
  await times.scrollIntoViewIfNeeded();
  await shot(phone, "s03-book-times");
  await time.click();
  await phone.locator("#fullName").fill(REEM.name);
  await phone.locator("#phone").fill(REEM.phone);
  await phone.locator('input[name="patientGender"][value="female"]').check({ force: true });
  await phone.getByTestId("whatsapp-opt-in").check();
  await phone.getByTestId("send-code").click();
  const code = (await phone.getByTestId("demo-code").textContent()).match(/\d{6}/)[0];
  await phone.locator("#code").fill(code);
  await phone.getByTestId("step-details").scrollIntoViewIfNeeded();
  await shot(phone, "s03-book-details");
  await phone.getByTestId("confirm").click();
  await phone.getByTestId("booking-done").waitFor({ timeout: 20000 });
  await phone.getByTestId("booking-done").scrollIntoViewIfNeeded();
  await shot(phone, "s03-book-done");
  booked = true;
});

// ── 4. WhatsApp: the confirmation, then the reminder the day before ──
const admin = await staff("admin@derma.demo");
const simulator = async (name) => {
  await admin.goto(`${BASE}/whatsapp/simulator`, { waitUntil: "networkidle" });
  const chat = admin
    .locator("[data-testid=conversation]")
    .filter({ hasText: /ريم|0027/ })
    .first();
  await chat.click();
  const frame = admin.getByTestId("simulator-phone");
  await frame.waitFor({ timeout: 15000 });
  await shot(admin, name, { locator: frame, wait: 1200 });
};
await step("whatsapp confirmation", () => simulator("s04-wa-confirm"));
await step("whatsapp reminder", async () => {
  await admin.goto(`${BASE}/whatsapp/simulator`, { waitUntil: "networkidle" });
  const panel = admin.getByTestId("run-now");
  await panel.getByTestId("ignore-quiet").check();
  await panel.getByTestId("fast-forward").check();
  await panel.getByTestId("run-now-button").click();
  await admin.getByRole("status").first().waitFor({ timeout: 30000 });
  await simulator("s04-wa-reminder");
});

// ── 8. Reception sells the braces package (12 visits) ──
// Wide enough for all five columns of the patient flow board.
const desk = await staff("reception.riyadh1@derma.demo", 1680);
await step("package sold", async () => {
  await desk.goto(`${BASE}/patients/${REEM_ID}?tab=packages`, { waitUntil: "networkidle" });
  const select = desk.getByLabel("الباقة");
  const value = await select.locator("option", { hasText: "تقويم" }).first().getAttribute("value");
  await select.selectOption(value);
  await desk.getByLabel("دفعة أولى (اختياري)").fill("3000");
  await desk.getByRole("button", { name: "بيع باقة" }).click();
  await desk.getByTestId("package-remaining").first().waitFor({ timeout: 15000 });
  await shot(desk, "s08-package-12");
  await narrowCard("s08-package-12-card");
});

// The package card on a narrow screen (it stacks, so it reads well in a phone video).
async function narrowCard(name) {
  if (!narrow) {
    const ctx = await browser.newContext({
      viewport: { width: 520, height: 900 },
      deviceScaleFactor: 2,
      timezoneId: "Asia/Riyadh",
    });
    narrow = await ar(ctx);
    await narrow.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    await narrow.locator('input[type="email"]').fill("reception.riyadh1@derma.demo");
    await narrow.locator('input[type="password"]').fill(PASSWORD);
    await narrow.locator('button[type="submit"]').click();
    await narrow.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20000 });
  }
  await narrow.goto(`${BASE}/patients/${REEM_ID}?tab=packages`, { waitUntil: "networkidle" });
  const card = packageCard(narrow);
  await card.scrollIntoViewIfNeeded();
  await shot(narrow, name, { locator: card });
}

// ── 5. The patient flow board: her card moves along ──
const board = async (page) =>
  page.goto(`${BASE}/calendar?view=flow&date=${DAY}`, { waitUntil: "networkidle" });
const card = (page, stage) =>
  page.locator(
    `[data-testid=flow-column][data-stage=${stage}] [data-testid=flow-card][data-patient="${REEM.file}"]`,
  );
await step("board: expected", async () => {
  await board(desk);
  await card(desk, "expected").first().waitFor({ timeout: 15000 });
  await shot(desk, "s05-board-1-expected");
  await card(desk, "expected").first().getByTestId("flow-check-in").click();
  await card(desk, "waiting").first().waitFor({ timeout: 15000 });
  await shot(desk, "s05-board-2-waiting");
});
await step("package after check-in", async () => {
  await desk.goto(`${BASE}/patients/${REEM_ID}?tab=packages`, { waitUntil: "networkidle" });
  await shot(desk, "s09-package-11");
  await narrowCard("s09-package-11-card");
});

// ── 6–7. The orthodontist: start the visit, tooth chart, plan, the note ──
const dr = await staff("dr.nawaf@derma.demo");
await step("doctor visit", async () => {
  await dr.goto(`${BASE}/my-day?date=${DAY}`, { waitUntil: "networkidle" });
  const mine = dr.locator(`[data-testid=my-day-card][data-patient="${REEM.file}"]`).first();
  await mine.waitFor({ timeout: 15000 });
  await shot(dr, "s06-my-day");
  await mine.getByTestId("start-visit").click();
  await dr.waitForURL(/\/visits\//, { timeout: 20000 });
  await dr.getByTestId("visit-workspace").waitFor({ timeout: 20000 });
});
await step("board: with doctor", async () => {
  await board(desk);
  await card(desk, "doctor").first().waitFor({ timeout: 15000 });
  await shot(desk, "s05-board-3-doctor");
});
await step("tooth chart", async () => {
  const chart = dr.getByTestId("tooth-chart");
  await chart.scrollIntoViewIfNeeded();
  await shot(dr, "s06-chart-1");
  for (const tooth of ["13", "23"]) {
    await dr.locator(`[data-testid=tooth][data-tooth='${tooth}']`).click();
    const panel = dr.getByTestId("tooth-panel");
    await panel.waitFor();
    if (tooth === "13") await shot(dr, "s06-chart-2-panel");
    await panel.getByTestId("condition").nth(1).click();
    await panel.getByTestId("tooth-save").click();
    await dr.waitForTimeout(1200);
  }
  await chart.scrollIntoViewIfNeeded();
  await shot(dr, "s06-chart-3-saved");
});
await step("treatment plan", async () => {
  const plan = dr.getByTestId("dental-plan");
  await plan.getByTestId("plan-add-open").click();
  const svc = dr.getByTestId("plan-service");
  await svc.selectOption(await bracesOption(svc));
  await dr
    .getByTestId("plan-tooth")
    .selectOption({ index: 0 })
    .catch(() => {});
  await dr.getByTestId("plan-add-submit").click();
  await plan.getByTestId("plan-item").first().waitFor({ timeout: 15000 });
  await plan.scrollIntoViewIfNeeded();
  await shot(dr, "s06-plan");
});
await step("note (writing assistant)", async () => {
  const scribe = dr.getByTestId("ai-scribe");
  if (await scribe.count()) {
    await scribe.scrollIntoViewIfNeeded();
    await shot(dr, "s07-mic");
  }
  const note = dr.getByTestId("visit-note");
  await note.scrollIntoViewIfNeeded();
  let text = "";
  for (const [i, line] of NOTE.entries()) {
    text += (i ? "\n" : "") + line;
    await note.fill(text);
    await shot(dr, `s07-note-${i + 1}`, { wait: 300 });
  }
});
await step("monthly follow-up order", async () => {
  const orders = dr.getByTestId("visit-orders");
  await orders.getByRole("button").last().click();
  await orders.getByRole("button", { name: "خطة علاج" }).click();
  await dr.getByTestId("order-name").fill("متابعة التقويم الشهرية");
  await dr.locator("#o-svc").selectOption(await bracesOption(dr.locator("#o-svc")));
  await dr.locator("#o-sessions").fill("11");
  await dr.locator("#o-weeks").fill("4");
  await dr.getByTestId("order-add").click();
  await orders.getByText("متابعة التقويم الشهرية").waitFor({ timeout: 15000 });
});
await step("finish visit", async () => {
  await dr.getByTestId("post-visit").click();
  await dr.waitForURL(/\/my-day/, { timeout: 20000 });
});

// ── 5 (cont.) and 9. Payment → done; the next visit booked and sent to her phone ──
let appointmentId = null;
await step("board: payment, then done", async () => {
  await board(desk);
  const toPay = card(desk, "checkout").first();
  await toPay.waitFor({ timeout: 15000 });
  await shot(desk, "s05-board-4-checkout");
  await toPay.getByTestId("flow-checkout").click();
  await desk.getByTestId("checkout-screen").waitFor({ timeout: 20000 });
  appointmentId = desk.url().split("/checkout/")[1].split(/[?#]/)[0];
  await desk.getByTestId("checkout-method").selectOption("card");
  await desk.getByTestId("checkout-invoice").fill("INV-2026-0412");
  await desk.getByTestId("checkout-submit").click();
  await desk.getByTestId("checkout-done").waitFor({ timeout: 15000 });
  const book = desk.getByTestId("book-plan-session").first();
  if (await book.count()) {
    await book.click();
    await desk.waitForTimeout(2500);
  }
  const send = desk.getByTestId("send-instructions");
  if (await send.count()) await send.click();
  await desk.waitForTimeout(2500);
  await shot(desk, "s09-checkout-next", { full: true });
  await board(desk);
  await card(desk, "done").first().waitFor({ timeout: 15000 });
  await shot(desk, "s05-board-5-done");
});
await step("whatsapp: next visit", () => simulator("s09-wa-next"));
await step("care link on her phone", async () => {
  if (!appointmentId) throw new Error("no appointment");
  const secret = process.env.VERIFICATION_SECRET || process.env.BETTER_AUTH_SECRET;
  const sig = createHmac("sha256", secret)
    .update(`care-link:${demoId("tenant:derma")}:${appointmentId}`)
    .digest("base64url")
    .slice(0, 22);
  await phone.goto(`${BASE}/care/${appointmentId}.${sig}`, { waitUntil: "networkidle" });
  await phone.getByTestId("instruction-sheet").waitFor({ timeout: 15000 });
  await shot(phone, "s09-care-phone");
  await shot(phone, "s09-care-phone-full", { full: true });
});

console.log("booked online:", booked);
await browser.close();
process.exit(0);
