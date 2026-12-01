import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";

const result = fileURLToPath(new URL("../fixtures/linear-gamma.png", import.meta.url));
const revision = fileURLToPath(new URL("../fixtures/animated-room-poster.png", import.meta.url));

test("compares directly on the photo with pointer and keyboard", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Open photo" })).toBeVisible();
  const example = page.getByRole("slider");
  await example.press("Home");
  await expect(example).toHaveValue("0");
  await page.getByRole("button", { name: "See demo" }).click();
  const compare = page.getByRole("slider", { name: "Compare original with design" });
  await expect(compare).toBeVisible();
  const bounds = await compare.boundingBox();
  if (!bounds) throw new Error("The comparison has no bounds.");
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width * 0.48, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.25, y, { steps: 4 });
  await page.mouse.up();
  await expect(compare).toHaveValue("25");
  await compare.press("End");
  await expect(compare).toHaveValue("100");
  await compare.press("Home");
  await expect(compare).toHaveValue("0");
});

test("refines a selected area, undoes it and reopens the design with its floor draft", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const browser = window as Window & { storedDesignWrites: number };
    const put = IDBObjectStore.prototype.put;
    browser.storedDesignWrites = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === "photos" && "image" in args[0]) browser.storedDesignWrites++;
      return put.apply(this, args);
    };
    const getAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) {
      if (this.name === "photos") throw new Error("The project list tried to read every photo.");
      return getAll.apply(this, args);
    };
  });
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({ json: { surfaces: [], edges: [] } }),
  );
  await page.route("**/api/style-status", (route) =>
    route.fulfill({ json: { configured: false, codex: "ready" } }),
  );
  const submissions: string[] = [];
  await page.route("**/api/room-redesign", (route) => {
    submissions.push(route.request().postData() ?? "");
    return route.fulfill({
      path: submissions.length === 1 ? result : revision,
      headers:
        submissions.length === 1
          ? { "X-Same-Angle-Review": JSON.stringify(["Compare the sill."]) }
          : {},
      contentType: "image/png",
    });
  });
  await page.goto("/");
  await page.getByLabel("Room photo").setInputFiles(result);
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByRole("heading", { name: "linear-gamma" })).toBeVisible();
  await expect(page.getByRole("slider")).toHaveCount(0);

  await page.getByLabel("What would you change?").fill("Linen and pale oak");
  await page.getByLabel("Furniture", { exact: true }).selectOption("replace");
  await page.getByRole("button", { name: "Create design" }).click();
  await expect(page.getByRole("button", { name: "Variant 1" })).toBeVisible();
  await expect(page.getByText("Compare the sill.")).toBeVisible();
  await expect(page.getByRole("slider")).toBeVisible();
  expect(submissions[0]).toContain('"furniture":"replace"');
  expect(submissions[0]).toContain('"refining":false');

  await page.getByRole("button", { name: "Refine design" }).click();
  await page.getByLabel("What should change?").fill("Only make the chair green");
  await page.getByRole("button", { name: "Limit change to an area" }).click();
  const editArea = page.getByRole("button", { name: "Edit area on the current design" });
  const bounds = await editArea.boundingBox();
  if (!bounds) throw new Error("The edit area has no bounds.");
  await page.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.25);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.6, bounds.y + bounds.height * 0.75);
  const apply = page.getByRole("button", { name: "Apply change" });
  await expect(apply).toBeDisabled();
  await editArea.dispatchEvent("pointerup", {
    pointerType: "touch",
    pointerId: 29,
    isPrimary: false,
    clientX: bounds.x + bounds.width * 0.9,
    clientY: bounds.y + bounds.height * 0.9,
  });
  await expect(apply).toBeDisabled();
  await page.mouse.up();
  await apply.click();
  await expect(page.getByRole("button", { name: "Refine design" })).toBeVisible();
  await expect(page.getByRole("slider", { name: "Compare variant 1 with design" })).toBeVisible();
  expect(submissions[1]).not.toContain('"furniture":');
  expect(submissions[1]).toContain('"refining":true');
  expect(submissions[1]).toContain('filename="design.png"');
  const region = submissions[1]
    .match(/"region":\[([^\]]+)\]/)?.[1]
    .split(",")
    .map(Number);
  expect(region?.[0]).toBeCloseTo(0.2, 2);
  expect(region?.[1]).toBeCloseTo(0.25, 2);
  expect(region?.[2]).toBeCloseTo(0.6, 2);
  expect(region?.[3]).toBeCloseTo(0.75, 2);

  await page.getByRole("button", { name: "New variant" }).click();
  await expect(page.getByLabel("Furniture", { exact: true })).toHaveValue("replace");
  await expect(page.getByLabel("What would you change?")).toHaveValue(
    "Linen and pale oak\n\nOnly make the chair green",
  );
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  const download = page.getByRole("link", { name: "Download" });
  const corrected = await download.getAttribute("href");
  await page.getByRole("button", { name: "Undo last design" }).click();
  await expect(download).not.toHaveAttribute("href", corrected ?? "");
  await expect(page.getByText("Saved in this browser")).toBeVisible();

  await page.getByText("Room layout", { exact: true }).click();
  await page.getByRole("button", { name: "Adjust floor outline" }).click();
  await page.getByRole("button", { name: "Add floor point" }).press("Enter");
  await expect(page.getByRole("button", { name: "Floor point 1" })).toBeVisible();
  await page.getByRole("button", { name: "Redesign studio" }).click();
  await page.keyboard.press("Control+z");
  await page.getByRole("button", { name: "Adjust floor outline" }).click();
  await expect(page.getByRole("button", { name: "Floor point 1" })).toBeVisible();
  await expect(page.getByText("Saved in this browser")).toBeVisible();

  const writeCount = await page.evaluate(
    () => (window as Window & { storedDesignWrites: number }).storedDesignWrites,
  );
  expect(writeCount).toBe(2);

  await page.reload();
  await page.getByRole("button", { name: "Saved projects" }).click();
  await page.getByRole("button", { name: /^linear-gamma.png/ }).click();
  await expect(page.getByRole("slider")).toBeVisible();
  await expect(download).toHaveAttribute("href", /^blob:/);
  await expect(page.getByText("Compare the sill.")).toBeVisible();
  await page.getByText("Room layout", { exact: true }).click();
  await page.getByRole("button", { name: "Adjust floor outline" }).click();
  await expect(page.getByRole("button", { name: "Floor point 1" })).toBeVisible();
});

test("rechecks the provider and starts a design during stalled room analysis", async ({ page }) => {
  let checks = 0;
  await page.route("**/api/room-analysis", () => {});
  await page.route("**/api/style-status", (route) =>
    route.fulfill({ json: { configured: false, codex: ++checks === 1 ? "unavailable" : "ready" } }),
  );
  await page.route("**/api/room-redesign", (route) =>
    route.fulfill({ json: { detail: "The provider is busy." }, status: 409 }),
  );

  await page.goto("/");
  await page.getByRole("button", { name: "See demo" }).click();
  await page.getByText("Room layout", { exact: true }).click();
  await page.getByRole("button", { name: "New variant" }).click();
  await page.getByLabel("What would you change?").fill("Keep the window and replace the sofa");
  await expect(page.getByRole("button", { name: "Create design" })).toBeDisabled();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("button", { name: "Create design" })).toBeEnabled();
  await expect(page.getByText("Reading the room locally…")).toBeVisible();
  await page.getByRole("button", { name: "Create design" }).click();
  await expect(page.getByRole("alert")).toHaveText("The provider is busy.");
  await expect(page.getByLabel("What would you change?")).toHaveValue(
    "Keep the window and replace the sofa",
  );
  await expect(page.getByRole("slider")).toBeVisible();
});

test("keeps the previous design when the renderer returns a different size", async ({ page }) => {
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({ json: { surfaces: [], edges: [] } }),
  );
  await page.route("**/api/style-status", (route) =>
    route.fulfill({ json: { configured: false, codex: "ready" } }),
  );
  await page.route("**/api/room-redesign", (route) =>
    route.fulfill({ path: result, contentType: "image/png" }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "See demo" }).click();
  await page.getByRole("button", { name: "New variant" }).click();

  const download = page.getByRole("link", { name: "Download" });
  const sample = await download.getAttribute("href");
  await page.getByLabel("Need ideas?").selectOption({ label: "Japandi" });
  await expect(page.getByLabel("What would you change?")).toHaveValue(/clay-toned plaster/);
  await page.getByRole("button", { name: "Create design" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "The rendered PNG does not match the photo dimensions.",
  );
  await expect(download).toHaveAttribute("href", sample ?? "");
  await expect(page.getByRole("slider")).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo last design" })).toHaveCount(0);
});

test("keeps one analysis and its selected view across mode switches", async ({ page }) => {
  let analyses = 0;
  await page.route("**/api/room-analysis", (route) => {
    analyses++;
    return route.fulfill({
      json: {
        surfaces: [
          {
            kind: "floor",
            vertices: [
              [0, 1, 1],
              [1, 1, 1],
              [1, 1, 2],
            ],
          },
        ],
        edges: [],
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "See demo" }).click();
  await page.getByText("Room layout", { exact: true }).click();
  await page.getByRole("button", { name: "Explore in 3D" }).click();
  await page.getByRole("button", { name: "Adjust floor outline" }).click();
  await page.getByRole("button", { name: "Redesign studio" }).click();
  await expect(page.getByRole("button", { name: "Back to photo" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(analyses).toBe(1);
});

test("keeps alternatives in the project and compares two saved renders", async ({ page }) => {
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({ json: { surfaces: [], edges: [] } }),
  );
  await page.route("**/api/style-status", (route) =>
    route.fulfill({ json: { configured: false, codex: "ready" } }),
  );
  let requests = 0;
  await page.route("**/api/room-redesign", (route) => {
    expect(route.request().postData()).toContain('"refining":false');
    return route.fulfill({ path: ++requests === 1 ? result : revision, contentType: "image/png" });
  });

  await page.goto("/");
  await page.getByLabel("Room photo").setInputFiles(result);
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await page.getByLabel("What would you change?").fill("Pale oak");
  await page.getByRole("button", { name: "Create design" }).click();
  await page.getByRole("button", { name: "New variant" }).click();
  await expect(page.getByLabel("What would you change?")).toHaveValue("Pale oak");
  await page.getByLabel("What would you change?").fill("Dark walnut");
  await page.getByRole("button", { name: "Create design" }).click();
  await expect(page.getByRole("button", { name: /Variant 2/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByText("Saved in this browser")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Saved projects" }).click();
  await expect(page.getByText("2 variants")).toBeVisible();
  await page.getByRole("button", { name: /^linear-gamma.png/ }).click();
  await expect(page.getByRole("button", { name: /Variant 1/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Variant 2/ })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByLabel("Compare with").selectOption({ label: "Variant 1" });
  await expect(page.getByRole("slider", { name: "Compare variant 1 with design" })).toBeVisible();
});

test("starts local analysis on upload and uses the guides that arrive during preparation", async ({
  page,
}) => {
  const geometry = {
    surfaces: [
      {
        kind: "wall",
        vertices: [
          [0, 0, 2],
          [1, 0, 2],
          [1, 1, 2],
        ],
        contours: [
          [
            [0.1, 0.1],
            [0.8, 0.1],
            [0.8, 0.6],
          ],
        ],
      },
    ],
    edges: [
      [
        [0.1, 0.1],
        [0.8, 0.1],
      ],
    ],
  };
  let releaseGeometry!: () => void;
  const analysis = new Promise<void>((resolve) => {
    releaseGeometry = resolve;
  });
  await page.route("**/api/room-analysis", async (route) => {
    await analysis;
    return route.fulfill({ json: geometry });
  });
  await page.route("**/api/style-status", (route) =>
    route.fulfill({ json: { configured: false, codex: "ready" } }),
  );
  let releaseResult!: () => void;
  const rendering = new Promise<void>((resolve) => {
    releaseResult = resolve;
  });
  await page.route("**/api/room-redesign", async (route) => {
    await rendering;
    return route.fulfill({ path: result, contentType: "image/png" });
  });

  await page.goto("/");
  const analysisRequest = page.waitForRequest("**/api/room-analysis");
  await page.getByLabel("Room photo").setInputFiles(result);
  await analysisRequest;
  await expect(page.getByText("Reading the room locally…")).toBeVisible();
  await page.getByLabel("What would you change?").fill("Warm oak and linen");

  const renderRequest = page.waitForRequest("**/api/room-redesign");
  await page.getByRole("button", { name: "Create design" }).click();
  const progress = page.getByRole("region", { name: "Design progress" });
  await expect(progress.getByText("Preparing your photo")).toBeVisible();
  releaseGeometry();
  await expect(page.getByText("Local estimate · 1 wall · 1 edge")).toBeVisible();
  await expect(page.locator(".studio-guides path")).toBeVisible();
  await expect(progress.getByText("Creating your design")).toBeVisible();
  expect((await renderRequest).postData()).toContain('"edges":[[[0.1,0.1],[0.8,0.1]]]');
  await page.getByText("Room layout", { exact: true }).click();
  await page.getByRole("button", { name: "Hide guides" }).click();
  await expect(page.locator(".studio-guides")).toHaveCount(0);
  releaseResult();
  await expect(progress).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New variant" })).toBeVisible();
});

test("shows analysis failure and allows retry on the same photo", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/room-analysis", (route) => {
    return ++requests === 1
      ? route.fulfill({
          status: 503,
          json: { detail: "Local room analysis needs a MoGe-2 checkpoint." },
        })
      : route.fulfill({ json: { surfaces: [], edges: [] } });
  });
  await page.goto("/");
  await page.getByLabel("Room photo").setInputFiles(result);
  await expect(page.getByText("Room analysis unavailable")).toBeVisible();
  await page.getByText("Room layout", { exact: true }).click();
  await expect(page.getByText("Local room analysis needs a MoGe-2 checkpoint.")).toBeVisible();
  await page.getByRole("button", { name: "Retry analysis" }).click();
  await expect(page.getByText("No room geometry found")).toBeVisible();
  expect(requests).toBe(2);
});

test("keeps the first prompt above the mobile action for a portrait photo", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 659 });
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({ json: { surfaces: [], edges: [] } }),
  );
  await page.route("**/api/style-status", (route) =>
    route.fulfill({ json: { configured: false, codex: "ready" } }),
  );
  await page.goto("/");
  await page
    .getByLabel("Room photo")
    .setInputFiles(fileURLToPath(new URL("../fixtures/rotated-room.jpg", import.meta.url)));
  const prompt = page.getByLabel("What would you change?");
  await expect(prompt).toBeVisible();
  await expect(page.getByRole("heading", { name: "rotated-room" })).toBeFocused();
  const field = await prompt.boundingBox();
  const action = await page.getByRole("button", { name: "Create design" }).boundingBox();
  expect(field && action && field.y + field.height <= action.y).toBe(true);
});

test("keeps a room brief while comparing another variant", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "See demo" }).click();
  await page.getByRole("button", { name: "New variant" }).click();
  await page.getByLabel("What would you change?").fill("Keep the olive chair");
  const gallery = page.locator(".studio-variants");
  await gallery.getByRole("button", { name: "Warm minimal" }).click();
  await gallery.getByRole("button", { name: "Natural textures" }).click();
  await page.getByRole("button", { name: "New variant" }).click();
  await expect(page.getByLabel("What would you change?")).toHaveValue("Keep the olive chair");
});

test("keeps the user brief when adding a style while generation is unavailable", async ({
  page,
}) => {
  await page.route("**/api/style-status", (route) =>
    route.fulfill({ json: { configured: false } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "See demo" }).click();
  await page.getByLabel("Room photo").setInputFiles(result);
  const prompt = page.getByLabel("What would you change?");
  await prompt.fill("Keep the shelves and use terracotta");
  await prompt.press("Tab");
  const ideas = page.getByLabel("Need ideas?");
  await expect(ideas).toBeFocused();
  await ideas.selectOption({ label: "Natural boho" });
  await expect(prompt).toHaveValue(/^Keep the shelves and use terracotta\n\nUse sandy walls/);
  await ideas.selectOption({ label: "Japandi" });
  await expect(prompt).toHaveValue(
    /^Keep the shelves and use terracotta\n\nPair clay-toned plaster/,
  );
  await expect(page.getByRole("button", { name: "Check renderer again" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Create design" })).toBeDisabled();
});

test("keeps the demo frame still while a slow photo opens", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "See demo" }).click();
  const frame = page.locator(".studio-stage");
  const frameTop = (await frame.boundingBox())?.y;
  await page.evaluate(() => {
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () {
      HTMLImageElement.prototype.decode = decode;
      await new Promise<void>((resolve) =>
        window.addEventListener("resume-decode", () => resolve(), { once: true }),
      );
      return decode.call(this);
    };
  });
  await page.getByLabel("Room photo").setInputFiles(result);
  const indicator = page.getByRole("button", { name: "Opening photo…" });
  await expect(indicator).toBeVisible();
  expect((await frame.boundingBox())?.y).toBe(frameTop);
  await page.evaluate(() => window.dispatchEvent(new Event("resume-decode")));
  await expect(page.getByRole("heading", { name: "linear-gamma" })).toBeVisible();
  await expect(indicator).toBeHidden();
});

test("starts floor corrections from the detected perimeter and keeps a manual edit", async ({
  page,
}) => {
  const ring = [
    [0.08, 0.65],
    [0.8, 0.55],
    [0.95, 0.95],
    [0.02, 0.98],
  ];
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({
      json: {
        surfaces: [
          {
            kind: "floor",
            contours: [ring],
            vertices: [
              [0, 1, 1],
              [1, 1, 1],
              [1, 1, 2],
            ],
          },
        ],
        edges: [],
      },
    }),
  );
  await page.goto("/");
  await page.getByLabel("Room photo").setInputFiles(result);
  await page.getByText("Room layout", { exact: true }).click();
  await page.getByRole("button", { name: "Adjust floor outline" }).click();
  const last = page.getByRole("button", { name: "Floor point 4", exact: true });
  await expect(last).toBeVisible();
  await last.press("Delete");
  await page.getByRole("button", { name: "Redesign studio" }).click();
  await page.getByRole("button", { name: "Adjust floor outline" }).click();
  await expect(last).toHaveCount(0);
  await page.getByRole("button", { name: "Restore detected outline" }).click();
  await expect(last).toBeVisible();
});

test("shows visible wall pixels independently of the 3D wall footprint", async ({ page }) => {
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTwsAAAAASUVORK5CYII=";
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({
      json: {
        visibleWallMask: png,
        edges: [],
        surfaces: [
          {
            kind: "wall",
            outline: [
              [0, 0],
              [1, 0],
              [1, 1],
            ],
            vertices: [
              [0, 0, 1],
              [1, 0, 1],
              [1, 1, 1],
            ],
          },
        ],
      },
    }),
  );
  await page.goto("/");
  await page.getByLabel("Room photo").setInputFiles(result);
  await expect(page.locator('.studio-guides image[data-kind="wall"]')).toBeVisible();
  await expect(page.locator('.studio-guides path[data-kind="wall"]')).toHaveCount(0);
});
