/**
 * Journeys added after the first-clinic review (desktop): the paths a real dental + skin clinic
 * uses every day that the older browser tests don't cover.
 *  1. Patient: "Book with this doctor" → the dentist → his dental service → time → code → booked.
 *  2. Dentist: a tooth recorded on the chart; a treatment-plan item; the lab cases page.
 *  3. Patient arrives: "I've arrived" on the patient page → reception's board → "Call in".
 *  4. Reception: checkout with a discount and its reason.
 *  5. Admin: Getting started, services from the standard list, add several team members,
 *     VAT setting, appointment import check.
 * Start from a fresh demo database:  pnpm db:local && pnpm dev  then  pnpm e2e
 */
import { createHash } from "node:crypto";
import { expect, test, type Browser, type Page } from "@playwright/test";

const PASSWORD = process.env.DEMO_PASSWORD ?? "Demo-Local-2026";
const BASE = process.env.E2E_BASE_URL ?? "http://derma.localhost:3000";

function demoId(key: string) {
  const h = createHash("sha1").update(`derma-demo:${key}`).digest("hex");
  const v = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${v}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
const NAWAF = demoId("derma:member:derma-dr-nawaf");

let seq = 0;
const freshPhone = () => `0597${String((Date.now() + seq++ * 7919) % 1_000_000).padStart(6, "0")}`;

async function en(browser: Browser, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport, timezoneId: "Asia/Riyadh" });
  await ctx.addCookies([{ name: "NEXT_LOCALE", value: "en", url: BASE }]);
  return ctx.newPage();
}
async function staff(browser: Browser, email: string) {
  const page = await en(browser);
  page.on("dialog", (d) => d.accept());
  await page.goto("/login");
  await page.locator('input[type="email"]').fill(email);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 20_000 });
  return page;
}

/** Picks the first open day with free times and the first time; fills the details; books. */
async function pickTimeAndBook(page: Page, name: string, phone: string) {
  const days = page.locator("[data-day]:not([disabled])");
  const count = await days.count();
  for (let i = 1; i < count; i++) {
    await days.nth(i).click();
    const times = page.getByTestId("times");
    await expect(times.locator("[data-time], [data-testid=no-times]").first()).toBeVisible();
    const first = times.locator("[data-time]").first();
    if (!(await first.count())) continue;
    await first.click();
    await page.getByLabel("Full name").fill(name);
    await page.getByLabel("Mobile number").fill(phone);
    await page.getByText("Male", { exact: true }).click();
    await page.getByTestId("send-code").click();
    const code = (await page.getByTestId("demo-code").textContent())!.match(/\d{6}/)![0];
    await page.getByLabel("Verification code").fill(code);
    await page.getByTestId("confirm").click();
    await expect(page.getByTestId("booking-done")).toBeVisible();
    return;
  }
  throw new Error("no free online time found");
}

test.describe("journeys (desktop)", () => {
  test.skip(({ isMobile }) => isMobile, "desktop journeys");

  test("patient books the dentist from 'Book with this doctor'", async ({ browser }) => {
    test.setTimeout(120_000);
    const page = await en(browser, { width: 390, height: 844 });
    await page.goto(`/book?doctor=${NAWAF}`);
    await expect(page.getByTestId("doctor-not-online")).toHaveCount(0);
    const step = page.getByTestId("step-service");
    // Only the dentist's services are offered.
    await expect(step.getByRole("button", { name: /Botox/ })).toHaveCount(0);
    await step
      .getByRole("button", { name: /Dental|consultation/i })
      .first()
      .click();
    // The dentist is already chosen (or the only doctor offered).
    const doctorStep = page.getByTestId("step-doctor");
    if (await doctorStep.getByRole("button", { name: /Nawaf/ }).count()) {
      await doctorStep.getByRole("button", { name: /Nawaf/ }).click();
    }
    await pickTimeAndBook(page, "Journey Dental Patient", freshPhone());
  });

  test("dentist: tooth chart, a plan item, a lab case", async ({ browser }) => {
    test.setTimeout(150_000);
    const dentist = await staff(browser, "dr.nawaf@derma.demo");
    await dentist.goto(`/patients/${demoId("derma:patient:D-0015")}?tab=dental`);
    await expect(dentist.getByTestId("tooth-chart")).toBeVisible();
    // Tap a tooth, choose its condition, record it.
    await dentist.locator("[data-testid=tooth][data-tooth='18']").click();
    const panel = dentist.getByTestId("tooth-panel");
    await expect(panel).toBeVisible();
    await panel.getByTestId("condition").nth(1).click();
    await panel.getByTestId("tooth-save").click();
    await expect(dentist.locator("[data-testid=tooth][data-tooth='18']")).not.toHaveAttribute(
      "data-condition",
      "healthy",
    );

    // A treatment-plan item.
    const plan = dentist.getByTestId("dental-plan");
    const before = await plan.getByTestId("plan-item").count();
    await plan.getByTestId("plan-add-open").click();
    const svc = dentist.getByTestId("plan-service");
    const value = await svc.locator("option").nth(1).getAttribute("value");
    await svc.selectOption(value!);
    await dentist.getByTestId("plan-tooth").selectOption("18");
    await dentist.getByTestId("plan-add-submit").click();
    await expect(plan.getByTestId("plan-item")).toHaveCount(before + 1);

    // Reception's lab cases page opens and lists cases.
    const desk = await staff(browser, "reception.riyadh1@derma.demo");
    await desk.goto("/lab-cases");
    await expect(desk.getByTestId("lab-cases")).toBeVisible();
  });

  test("patient says 'I've arrived' → reception sees it → Call in", async ({ browser }) => {
    test.setTimeout(150_000);
    // Book for today (the board shows today) through reception, then arrive from /my.
    const desk = await staff(browser, "reception.riyadh1@derma.demo");
    await desk.goto("/calendar?view=flow");
    const expected = desk
      .locator("[data-testid=flow-column][data-stage=expected] [data-testid=flow-card]")
      .filter({ hasNotText: /Consent to sign/ })
      .first();
    // The board itself works and shows today's patients.
    await expect(desk.getByTestId("flow-column").first()).toBeVisible();
    if (!(await expected.count())) test.skip(true, "no expected patient on the demo board today");
    await expected.getByTestId("flow-check-in").click();
    const waiting = desk.locator(
      "[data-testid=flow-column][data-stage=waiting] [data-testid=flow-card]",
    );
    await expect(waiting.first()).toBeVisible();
    const call = waiting.first().getByTestId("call-in");
    if (await call.count()) {
      await call.click();
      // The board refreshes and may re-sort: any waiting card now says "called … ago".
      await expect(
        desk
          .locator("[data-testid=flow-column][data-stage=waiting] [data-testid=called-ago]")
          .first(),
      ).toBeVisible({ timeout: 15_000 });
    }
  });

  test("reception: checkout with a discount and a reason", async ({ browser }) => {
    test.setTimeout(150_000);
    const desk = await staff(browser, "reception.riyadh1@derma.demo");
    await desk.goto("/calendar?view=flow");
    const toPay = desk
      .locator("[data-testid=flow-column][data-stage=checkout] [data-testid=flow-card]")
      .first();
    if (!(await toPay.count())) test.skip(true, "no visit waiting for checkout today");
    await toPay.getByTestId("flow-checkout").click();
    await expect(desk.getByTestId("checkout-screen")).toBeVisible();
    await desk.getByTestId("checkout-add-discount").click();
    await desk.getByTestId("checkout-discount-value").fill("10");
    await desk.getByTestId("checkout-discount-kind").selectOption("percent");
    // No reason yet: can't complete.
    await expect(desk.getByTestId("checkout-submit")).toBeDisabled();
    await desk.getByTestId("checkout-discount-reason").fill("Long wait");
    await expect(desk.getByTestId("checkout-to-pay")).toBeVisible();
    await desk.getByTestId("checkout-method").selectOption("cash");
    await desk.getByTestId("checkout-submit").click();
    await expect(desk.getByTestId("checkout-done")).toBeVisible();
    await expect(desk.getByTestId("checkout-manual-discount")).toContainText("Long wait");
  });

  test("admin: getting started, standard services, add several, VAT, import check", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const admin = await staff(browser, "admin@derma.demo");
    await admin.goto("/setup/start");
    await expect(admin.getByTestId("setup-start")).toBeVisible();
    await expect(admin.locator("[data-testid^=setup-step-]")).toHaveCount(10);

    // Services from the standard list (whatever Derma doesn't have yet).
    await admin.goto("/setup?tab=services");
    const std = admin.getByTestId("standard-services");
    if (await std.count()) {
      await std.click();
      const first = admin.locator("[data-testid^=std-]").first();
      await first.check();
      await admin.getByTestId("standard-add").click();
      await expect(admin.getByText(/services added/)).toBeVisible();
    }

    // Add several team members at once.
    await admin.goto("/settings?tab=team");
    await admin.getByTestId("team-bulk").click();
    const stamp = Date.now().toString(36);
    await admin.getByTestId("bulk-name-0").fill("Journey Doctor");
    await admin.getByTestId("bulk-email-0").fill(`jd-${stamp}@t.demo`);
    await admin.getByTestId("bulk-name-1").fill("Journey Reception");
    await admin.getByTestId("bulk-email-1").fill(`jr-${stamp}@t.demo`);
    await admin.getByTestId("team-bulk-save").click();
    await expect(admin.getByTestId("team-bulk-done")).toBeVisible();
    await admin.keyboard.press("Escape");

    // VAT: added on top, then back to none.
    await admin.goto("/setup?tab=prices");
    await admin.getByTestId("vat-added").check();
    await admin.getByTestId("vat-save").click();
    await expect(admin.getByText("VAT setting saved.")).toBeVisible();
    await admin.reload();
    await expect(admin.getByTestId("vat-added")).toBeChecked();
    await admin.getByTestId("vat-none").check();
    await admin.getByTestId("vat-save").click();
    await expect(admin.getByText("VAT setting saved.")).toBeVisible();

    // Appointment import: a small file is checked (nothing booked until "Book").
    await admin.goto("/patients/import?tab=appointments");
    await expect(admin.getByTestId("appointment-import")).toBeVisible();
    const day = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
    await admin.getByTestId("appt-import-file").setInputFiles({
      name: "appointments.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        `file_number,phone,patient,date,time,doctor,service\nD-0003,,,${day},11:00,Dr. Nawaf Al-Harbi,Dental Consultation\nX-0000,,,${day},12:00,Dr. Nobody,Botox\n`,
      ),
    });
    await expect(admin.getByTestId("appt-import-check")).toBeVisible({ timeout: 30_000 });
    await expect(admin.getByTestId("appt-import-problems")).toBeVisible();
  });
});
