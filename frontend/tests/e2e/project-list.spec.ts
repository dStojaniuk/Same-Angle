import { expect, test } from "@playwright/test";

test("finds a project saved in another tab when reopening the list", async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto("/editor");
  const projects = other.getByRole("button", { name: "Saved projects" });
  await projects.click();
  await expect(other.getByText("Open a photo to start a project.")).toBeVisible();
  await projects.click();

  await page.goto("/editor");
  await page.getByLabel("Room photo").setInputFiles("tests/fixtures/rotated-room.jpg");
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByText("Saved in this browser")).toBeVisible();

  await projects.click();
  await other.getByRole("button", { name: /^rotated-room.jpg/ }).click({ timeout: 2_000 });
  await expect(other.getByRole("img", { name: "rotated-room.jpg" })).toBeVisible();
});

test("keeps the warning until the project list can be read again", async ({ page, context }) => {
  const first = await context.newPage();
  await first.goto("/editor");
  await first.getByLabel("Room photo").setInputFiles("tests/fixtures/rotated-room.jpg");
  await first.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(first.getByText("Saved in this browser")).toBeVisible();
  await first.close();

  await page.addInitScript(() => {
    const getAll = IDBObjectStore.prototype.getAll;
    let unavailable = true;
    const browser = window as Window & { enableProjectList: () => void };
    browser.enableProjectList = () => {
      unavailable = false;
    };
    IDBObjectStore.prototype.getAll = function (...args) {
      if (unavailable) throw new DOMException("Project list unavailable", "UnknownError");
      return getAll.apply(this, args);
    };
  });
  await page.goto("/editor");
  const projects = page.getByRole("button", { name: "Saved projects" });
  const warning = page.getByText("Local project storage is unavailable.");
  await projects.click();
  await expect(warning).toBeVisible();

  await page.getByLabel("Room photo").setInputFiles("tests/fixtures/linear-gamma.png");
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByText("Saved in this browser")).toBeVisible();
  await projects.click();
  await expect(page.getByRole("button", { name: /^linear-gamma.png/ })).toBeVisible();
  await expect(warning).toBeVisible({ timeout: 2_000 });

  await page.evaluate(() =>
    (window as Window & { enableProjectList: () => void }).enableProjectList(),
  );
  await page.getByRole("button", { name: "Add floor point" }).press("Enter");
  await expect(page.getByRole("button", { name: "Floor point 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: /^rotated-room.jpg/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^linear-gamma.png/ })).toBeVisible();
  await expect(warning).toBeHidden();
});

test("stays on the welcome screen when a pending project finishes opening", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Room photo").setInputFiles("tests/fixtures/rotated-room.jpg");
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByText("Saved in this browser")).toBeVisible();
  await page.getByRole("button", { name: "Saved projects" }).click();
  const saved = page.getByRole("button", { name: /^rotated-room.jpg/ });
  await expect(saved).toBeVisible();

  await page.evaluate(() => {
    const browser = window as Window & { finishDecode: () => void };
    const createUrl = URL.createObjectURL;
    const revokeUrl = URL.revokeObjectURL;
    let urlCount = 0;
    let preparedUrl: string | undefined;
    URL.createObjectURL = function (blob) {
      const url = createUrl.call(URL, blob);
      if (++urlCount === 2) preparedUrl = url;
      return url;
    };
    URL.revokeObjectURL = function (url) {
      if (url === preparedUrl) document.body.dataset.stalePhotoReleased = "true";
      revokeUrl.call(URL, url);
    };
    const decode = HTMLImageElement.prototype.decode;
    const paused = new Promise<void>((resolve) => {
      browser.finishDecode = resolve;
    });
    HTMLImageElement.prototype.decode = async function () {
      HTMLImageElement.prototype.decode = decode;
      document.body.dataset.decodePaused = "true";
      await paused;
      await decode.call(this);
    };
  });
  await saved.click();
  await expect(page.locator("body")).toHaveAttribute("data-decode-paused", "true");
  await page.getByRole("button", { name: "Same Angle" }).click();
  await page.evaluate(() => (window as Window & { finishDecode: () => void }).finishDecode());
  await expect(page.locator("body")).toHaveAttribute("data-stale-photo-released", "true");
  await expect(page.getByRole("button", { name: "See demo" })).toBeVisible();
  await expect(page.getByText("Opening photo…")).toBeHidden();
  await expect(page.getByRole("heading", { name: "rotated-room" })).toBeHidden();
});

test("saves the photo and its analysis on request, reopens offline and deletes both", async ({
  page,
}) => {
  let reads = 0;
  await page.route("**/api/room-analysis", (route) => {
    reads++;
    return route.fulfill({
      json: {
        surfaces: [],
        edges: [
          [
            [0, 0],
            [1, 1],
          ],
        ],
      },
    });
  });
  await page.goto("/");
  await page.getByLabel("Room photo").setInputFiles("tests/fixtures/rotated-room.jpg");
  await expect(page.locator(".studio-guides line")).toHaveCount(0);
  await page.getByText("Room layout", { exact: true }).click();
  await page.getByRole("button", { name: "Show guides", exact: true }).click();
  await expect(page.locator(".studio-guides line")).toBeVisible();
  const projects = page.getByRole("button", { name: "Saved projects" });
  await projects.click();
  await expect(page.getByText(/Your current room is still a draft/)).toBeVisible();
  await page.getByRole("button", { name: "Back to room" }).click();
  await expect(page.locator(".studio-guides line")).toBeVisible();
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByText("Saved in this browser")).toBeVisible();
  await page.reload();
  await projects.click();
  await page.getByRole("button", { name: /^rotated-room.jpg/ }).click();
  await expect(page.locator(".studio-guides line")).toHaveCount(0);
  await page.getByText("Room layout", { exact: true }).click();
  await page.getByRole("button", { name: "Show guides", exact: true }).click();
  await expect(page.locator(".studio-guides line")).toBeVisible();
  expect(reads).toBe(1);
  await projects.click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete rotated-room.jpg" }).click();
  await expect(page.getByText("Open a photo to start a project.")).toBeVisible();
  await page.reload();
  await projects.click();
  await expect(page.getByText("Open a photo to start a project.")).toBeVisible();
  const counts = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open("same-angle-studio");
      request.onsuccess = () => resolve(request.result);
    });
    const tx = db.transaction(["rooms", "photos"]);
    return Promise.all(
      ["rooms", "photos"].map(
        (name) =>
          new Promise<number>((resolve) => {
            const r = tx.objectStore(name).count();
            r.onsuccess = () => resolve(r.result);
          }),
      ),
    ).finally(() => db.close());
  });
  expect(counts).toEqual([0, 0]);
});

test("keeps local edits in a new project after another tab deleted the original", async ({
  page,
  context,
}) => {
  await page.goto("/editor");
  await page.getByLabel("Room photo").setInputFiles("tests/fixtures/rotated-room.jpg");
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByText("Saved in this browser")).toBeVisible();

  const other = await context.newPage();
  await other.goto("/");
  await other.getByRole("button", { name: "Saved projects" }).click();
  other.once("dialog", (dialog) => dialog.accept());
  await other.getByRole("button", { name: "Delete rotated-room.jpg" }).click();
  await expect(other.getByText("Open a photo to start a project.")).toBeVisible();

  await page.bringToFront();
  await page.getByRole("button", { name: "Add floor point" }).press("Enter");
  await expect(page.getByText("Unsaved: this project changed in another tab.")).toBeVisible();
  await page.getByRole("button", { name: "Save draft copy and open saved version" }).click();
  await expect(page.getByRole("img", { name: "rotated-room.jpg (local draft)" })).toBeVisible();
  await expect(page.getByText("Saved in this browser")).toBeVisible();

  await page.reload();
  await page.getByRole("button", { name: "Saved projects" }).click();
  await expect(page.getByRole("button", { name: /^Delete rotated-room\.jpg$/ })).toHaveCount(0);
  await page.getByRole("button", { name: /^rotated-room\.jpg \(local draft\)/ }).click();
  await expect(page.getByRole("button", { name: "Floor point 1" })).toBeVisible();
});
