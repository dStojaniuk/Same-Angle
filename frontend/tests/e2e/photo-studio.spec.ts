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
  const labels = page.locator(".room-image-label:visible");
  await expect(labels).toHaveText(["Original"]);
  await compare.press("Home");
  await expect(compare).toHaveValue("0");
  await expect(labels).toHaveText(["Natural textures"]);
  await expect(compare).toHaveAttribute("aria-valuetext", "0% Original, 100% Natural textures");
  await page.getByRole("button", { name: "Original", exact: true }).click();
  await expect(page.getByRole("link", { name: "Download" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Refine design" })).toBeHidden();
  await page.getByRole("button", { name: "Design", exact: true }).click();
  await expect(page.getByRole("link", { name: "Download" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Refine design" })).toBeVisible();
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
  await page.getByText("Style and furniture", { exact: true }).click();
  await page.getByLabel("Furniture", { exact: true }).selectOption("replace");
  await page.getByRole("button", { name: "Create design" }).click();
  await expect(page.getByRole("button", { name: "Variant 1" })).toBeVisible();
  await expect(page.getByText("Compare the sill.")).toBeVisible();
  await page.getByText("Review notes", { exact: true }).click();
  await expect(page.getByText("Compare the sill.")).toBeHidden();
  await expect(page.getByRole("slider")).toBeVisible();
  await expect(page.getByLabel("Compare with")).toHaveCount(0);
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
  await expect(page.getByText("Compare the sill.")).toBeHidden();
  await page.getByText("Review notes", { exact: true }).click();
  await expect(page.getByText("Compare the sill.")).toBeVisible();
  await expect(
    page.getByText("These notes come from the earlier draft.", { exact: false }),
  ).toBeVisible();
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

test("keeps every inherited instruction when a new variant needs a shorter brief", async ({
  page,
}) => {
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
  await page.getByLabel("Room photo").setInputFiles(result);
  const originalBrief = "Use linen and pale oak. ".repeat(100).slice(0, 2000).trimEnd();
  const refinement = "Move the armchair away from the passage.";
  const brief = page.getByLabel("What would you change?");
  const create = page.getByRole("button", { name: "Create design" });

  await brief.fill(originalBrief);
  await create.click();
  await page.getByRole("button", { name: "Refine design" }).click();
  await page.getByLabel("What should change?").fill(refinement);
  await page.getByRole("button", { name: "Apply change" }).click();
  await page.getByRole("button", { name: "Variant 2" }).click();
  await page.getByRole("button", { name: "New variant" }).click();

  await expect(brief).toHaveValue(originalBrief + "\n\n" + refinement);
  await expect(brief).toHaveAccessibleDescription(
    "Shorten this brief to 2,000 characters before generating.",
  );
  await expect(create).toBeDisabled();

  await brief.fill("Use linen and pale oak. " + refinement);
  await expect(create).toBeEnabled();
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
  await expect(page.getByRole("button", { name: "Create design" })).toHaveAccessibleDescription(
    "Sends your photo and instructions to OpenAI through your Codex account.",
  );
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
  await page.getByText("Style and furniture", { exact: true }).click();
  await page.getByLabel("Style preset").selectOption({ label: "Japandi" });
  await expect(page.getByLabel("Style preset")).toHaveAccessibleDescription(/clay-toned plaster/);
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
  let phase: string | undefined;
  let observedGenerationId: string | undefined;
  await page.route("**/api/room-redesign/progress/*", (route) => {
    observedGenerationId = new URL(route.request().url()).pathname.split("/").at(-1);
    return phase ? route.fulfill({ json: { phase } }) : route.fulfill({ status: 204 });
  });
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
  await page.getByText("Room layout", { exact: true }).click();
  await expect(page.getByText("Reading the room locally…")).toBeVisible();
  await page.getByLabel("What would you change?").fill("Warm oak and linen");

  const renderRequest = page.waitForRequest("**/api/room-redesign");
  await page.getByRole("button", { name: "Create design" }).click();
  const progress = page.getByRole("region", { name: "Design progress" });
  await expect(progress.getByText("Preparing your photo")).toBeVisible();
  releaseGeometry();
  await expect(page.getByText("Local estimate · 1 wall · 1 edge")).toBeVisible();
  await expect(page.locator(".studio-guides")).toHaveCount(0);
  await page.getByRole("button", { name: "Show guides", exact: true }).click();
  await expect(page.locator(".studio-guides path")).toBeVisible();
  await expect(progress.getByText("Creating your design")).toBeVisible();
  const body = (await renderRequest).postData();
  expect(body).toContain('"edges":[[[0.1,0.1],[0.8,0.1]]]');
  phase = "generating";
  await expect(progress.getByText("Rendering the room")).toBeVisible();
  expect(observedGenerationId).toBeTruthy();
  expect(body).toContain(observedGenerationId);
  phase = "reviewing";
  await expect(progress.getByText("Checking the design")).toBeVisible();
  phase = "retrying";
  await expect(progress.getByText("Creating a second version")).toBeVisible();
  await expect(progress.getByText(/first draft is kept/i)).toBeVisible();
  phase = "reviewing_retry";
  await expect(progress.getByText("Checking the second version")).toBeVisible();
  await page.getByRole("button", { name: "Hide guides" }).click();
  await expect(page.locator(".studio-guides")).toHaveCount(0);
  releaseResult();
  await expect(progress).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New variant" })).toBeVisible();
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByText("Saved in this browser")).toBeVisible();

  await page.reload();
  await page.getByRole("button", { name: "Saved projects" }).click();
  await page.getByRole("button", { name: /^linear-gamma.png/ }).click();
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  const storedEdge = page.locator('.studio-reference-lines line[data-kind="estimated"]');
  await expect(storedEdge).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Show guides" }).check();
  await expect(storedEdge).toHaveAttribute("x1", "0.1");
  await expect(storedEdge).toHaveAttribute("x2", "0.8");
  await page.getByRole("checkbox", { name: "Show guides" }).uncheck();
  await expect(storedEdge).toHaveCount(0);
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
  await page.getByText("Room layout", { exact: true }).click();
  await expect(page.getByText("Room analysis unavailable")).toBeVisible();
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
  await expect(page.getByRole("button", { name: "Refine design" })).toBeHidden();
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
  const options = page.getByText("Style and furniture", { exact: true });
  const ideas = page.getByLabel("Style preset");
  await expect(ideas).toBeHidden();
  await prompt.press("Tab");
  await expect(page.locator("summary", { has: options })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(ideas).toBeFocused();
  await ideas.selectOption({ label: "Natural boho" });
  await expect(ideas).toHaveAccessibleDescription(/^Use sandy walls/);
  await expect(prompt).toHaveValue("Keep the shelves and use terracotta");
  await ideas.selectOption({ label: "Japandi" });
  await expect(ideas).toHaveAccessibleDescription(/^Pair clay-toned plaster/);
  await ideas.selectOption({ label: "No preset" });
  await expect(prompt).toHaveValue("Keep the shelves and use terracotta");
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
  await page.getByText("Room layout", { exact: true }).click();
  await page.getByRole("button", { name: "Show guides", exact: true }).click();
  await expect(page.locator('.studio-guides image[data-kind="wall"]')).toBeVisible();
  await expect(page.locator('.studio-guides path[data-kind="wall"]')).toHaveCount(0);
});

test("uses manual perspective guides for a new design and restores its slider overlay", async ({
  page,
}) => {
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({
      json: {
        surfaces: [],
        edges: [
          [
            [0.1, 0.1],
            [0.8, 0.1],
          ],
        ],
      },
    }),
  );
  await page.route("**/api/style-status", (route) =>
    route.fulfill({ json: { configured: false, codex: "ready" } }),
  );
  await page.route("**/api/room-redesign", (route) =>
    route.fulfill({ path: result, contentType: "image/png" }),
  );

  await page.goto("/");
  await page.getByLabel("Room photo").setInputFiles(result);
  const automaticLines = page.locator(".studio-guides line");
  await page.getByText("Room layout", { exact: true }).click();
  await page.getByRole("button", { name: "Show guides", exact: true }).click();
  await expect(automaticLines).toHaveCount(1);
  await page.getByText("Perspective guides", { exact: true }).click();
  const marker = page.getByRole("button", { name: "Mark guide endpoint on original photo" });
  await page.getByRole("button", { name: "Mark fixed edges" }).click();
  const bounds = await marker.boundingBox();
  if (!bounds) throw new Error("The guide marker has no bounds.");
  const point = (x: number, y: number) => ({
    x: Math.round(bounds.width * x),
    y: Math.round(bounds.height * y),
  });
  await marker.click({ position: point(0.25, 0.25) });
  await marker.click({ position: point(0.25, 0.75) });
  await page.getByRole("button", { name: "Mark surface directions" }).click();
  await marker.click({ position: point(0.25, 0.5) });
  await marker.click({ position: point(0.75, 0.5) });
  await page.getByRole("button", { name: "Mark keep-clear area" }).click();
  const clearanceMarker = page.getByRole("button", {
    name: "Mark keep-clear area on original photo",
  });
  await clearanceMarker.click({ position: point(0.9, 0.8) });
  await clearanceMarker.click({ position: point(0.7, 0.3) });
  await page.getByRole("button", { name: "Finish marking" }).click();

  await expect(automaticLines).toHaveCount(1);

  await page.getByLabel("What would you change?").fill("Install new cabinets");
  const pendingRequest = page.waitForRequest("**/api/room-redesign");
  await page.getByRole("button", { name: "Create design" }).click();
  const request = await pendingRequest;
  const form = await new Response(request.postDataBuffer(), {
    headers: { "content-type": request.headers()["content-type"] },
  }).formData();
  const plan = JSON.parse(String(form.get("plan")));
  expect(plan.refining).toBe(false);
  expect(plan.edges).toEqual([
    [
      [0.1, 0.1],
      [0.8, 0.1],
    ],
  ]);
  expect(plan.guides.map(({ kind }: { kind: string }) => kind)).toEqual([
    "fixed",
    "direction",
    "clearance",
  ]);
  expect(plan.guides[0].edge[0][0]).toBeCloseTo(0.25, 1);
  expect(plan.guides[1].edge[1][0]).toBeCloseTo(0.75, 1);
  expect(plan.guides[2].region[0]).toBeCloseTo(0.7, 1);
  expect(plan.guides[2].region[2]).toBeCloseTo(0.9, 1);

  const slider = page.getByRole("slider", { name: "Compare original with design" });
  const overlay = page.locator(".studio-image svg.studio-reference-lines line");
  const keepClear = page.locator(
    '.studio-image svg.studio-reference-lines rect[data-kind="clearance"]',
  );
  await expect(slider).toBeVisible();
  await expect(overlay).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Show guides" }).check();
  await expect(overlay).toHaveCount(3);
  await expect(keepClear).toHaveCount(1);
  const numbers = page.locator(".studio-guide-number");
  await expect(numbers).toHaveText(["1", "2", "3"]);
  await expect(numbers.first()).toHaveAttribute("data-kind", "fixed");
  await slider.press("End");
  await expect(slider).toHaveValue("100");
  await page.getByRole("checkbox", { name: "Show guides" }).uncheck();
  await expect(overlay).toHaveCount(0);
  await expect(keepClear).toHaveCount(0);
  await expect(numbers).toHaveCount(0);

  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByText("Saved in this browser")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Saved projects" }).click();
  await page.getByRole("button", { name: /^linear-gamma.png/ }).click();
  await expect(slider).toBeVisible();
  await expect(overlay).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Show guides" }).check();
  await expect(overlay).toHaveCount(3);
  await expect(keepClear).toHaveCount(1);
  await expect(numbers).toHaveText(["1", "2", "3"]);
  await page.getByRole("button", { name: "Refine design" }).click();
  await page.getByText("Perspective guides", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove last guide" })).toBeDisabled();
});

test("keeps a completed unsaved design if replacing the photo is declined", async ({ page }) => {
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({ json: { surfaces: [], edges: [] } }),
  );
  await page.route("**/api/style-status", (route) =>
    route.fulfill({ json: { configured: false, codex: "ready" } }),
  );
  await page.route("**/api/room-redesign", (route) =>
    route.fulfill({ path: revision, contentType: "image/png" }),
  );
  await page.goto("/");
  const upload = page.getByLabel("Room photo");
  await upload.setInputFiles(result);
  await page.getByLabel("What would you change?").fill("Light oak floors");
  await page.getByRole("button", { name: "Create design" }).click();
  const variant = page.getByRole("button", { name: "Variant 1" });
  await expect(variant).toBeVisible();

  const dismissReplacement = page.waitForEvent("dialog").then((dialog) => dialog.dismiss());
  await upload.setInputFiles("tests/fixtures/rotated-room.jpg");
  await dismissReplacement;
  await expect(page.getByRole("heading", { name: "linear-gamma" })).toBeVisible();
  await expect(variant).toBeVisible();

  await page.getByRole("button", { name: "Same Angle" }).click();
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.getByRole("button", { name: "See demo" }).click();
  await page.getByRole("button", { name: "Resume current project" }).click();
  await expect(variant).toBeVisible();
  await expect(page.getByRole("button", { name: "Save project", exact: true })).toBeEnabled();

  const acceptReplacement = page.waitForEvent("dialog").then((dialog) => dialog.accept());
  await upload.setInputFiles("tests/fixtures/rotated-room.jpg");
  await acceptReplacement;
  await expect(page.getByRole("heading", { name: "rotated-room" })).toBeVisible();
  await expect(variant).toHaveCount(0);
});

for (const [shape, description] of [
  ["perimeter", "does not restore a rejected floor suggestion after reopening"],
  ["occlusion", "keeps a detected floor with an occlusion out of the manual draft"],
  ["hull", "keeps a floor estimate without visible contours out of the manual draft"],
]) {
  test(description, async ({ page }) => {
    const perimeter = [
      [0.08, 0.65],
      [0.8, 0.55],
      [0.95, 0.95],
      [0.02, 0.98],
    ];
    const hole = [
      [0.35, 0.7],
      [0.55, 0.7],
      [0.55, 0.85],
      [0.35, 0.85],
    ];
    await page.route("**/api/room-analysis", (route) =>
      route.fulfill({
        json: {
          surfaces: [
            {
              kind: "floor",
              outline: perimeter,
              contours:
                shape === "hull"
                  ? undefined
                  : shape === "occlusion"
                    ? [perimeter, hole]
                    : [perimeter],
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
    await page.getByRole("button", { name: "Show guides", exact: true }).click();
    await expect(page.locator('.studio-guides path[data-kind="floor"]')).toBeVisible();
    await page.getByRole("button", { name: "Adjust floor outline" }).click();
    const point = page.getByRole("button", { name: "Floor point 1" });
    if (shape !== "perimeter") {
      await expect(point).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Restore detected outline" })).toHaveCount(0);
      return;
    }

    await expect(point).toBeVisible();
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(point).toHaveCount(0);
    await page.getByRole("button", { name: "Save project", exact: true }).click();
    await expect(page.getByText("Saved in this browser")).toBeVisible();

    await page.reload();
    await page.getByRole("button", { name: "Saved projects" }).click();
    await page.getByRole("button", { name: /^linear-gamma.png/ }).click();
    await page.getByText("Room layout", { exact: true }).click();
    await page.getByRole("button", { name: "Adjust floor outline" }).click();
    await expect(point).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Restore detected outline" })).toBeVisible();
  });
}

test("zooms around a corner and joins a guide without shifting the original endpoint", async ({
  page,
}) => {
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({ json: { surfaces: [], edges: [] } }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "See demo" }).click();
  const zoomIn = page.getByRole("button", { name: "Zoom in", exact: true });
  const fit = page.getByRole("button", { name: "Fit photo", exact: true });
  await expect(zoomIn).toHaveCount(0);

  await page.getByText("Perspective guides", { exact: true }).click();
  await page.getByRole("button", { name: "Mark fixed edges" }).click();
  const marker = page.getByRole("button", { name: "Mark guide endpoint on original photo" });
  const photoPoint = async (x: number, y: number) => {
    const box = await marker.boundingBox();
    if (!box) throw new Error("The marking surface has no bounds.");
    return { x: box.x + box.width * x, y: box.y + box.height * y };
  };
  const place = async (x: number, y: number) => {
    const point = await photoPoint(x, y);
    await page.mouse.click(point.x, point.y);
  };
  await place(0.28, 0.3);
  await place(0.28, 0.68);

  const fixed = page.locator('.studio-reference-lines line[data-kind="fixed"]');
  const cornerX = Number(await fixed.getAttribute("x2"));
  const cornerY = Number(await fixed.getAttribute("y2"));
  await page.getByRole("button", { name: "Mark surface directions" }).click();
  const normalWidth = (await marker.boundingBox())?.width ?? 0;
  expect(normalWidth).toBeGreaterThan(0);
  await zoomIn.click();
  await expect(marker).toBeFocused();
  await expect(marker).toHaveAccessibleDescription("Choose where to zoom");
  await place(cornerX, cornerY);
  await expect(fit).toBeVisible();
  expect((await marker.boundingBox())?.width).toBeCloseTo(normalWidth * 3, 0);

  const pivot = await photoPoint(cornerX, cornerY);
  await page.mouse.move(pivot.x, pivot.y);
  await page.mouse.down();
  await page.mouse.move(pivot.x - 40, pivot.y + 22, { steps: 4 });
  await page.mouse.up();
  await expect(marker).toHaveAccessibleDescription(/^Mark a surface direction/);
  const panned = await photoPoint(cornerX, cornerY);
  expect(panned.x).toBeLessThan(pivot.x - 30);
  await page.mouse.move(panned.x + 5, panned.y + 3);
  await expect(page.locator(".studio-guide-cursor[data-snapped]")).toBeVisible();
  await page.mouse.click(panned.x + 5, panned.y + 3);
  await expect(marker).toHaveAccessibleDescription(/^Mark the second endpoint/);

  await fit.press("Enter");
  await expect(marker).toBeFocused();
  await expect(marker).toHaveAccessibleDescription(/^Mark the second endpoint/);
  await place(0.63, 0.68);
  await page.getByRole("button", { name: "Finish marking" }).click();
  const direction = page.locator('.studio-reference-lines line[data-kind="direction"]');
  await expect(direction).toHaveAttribute("x1", String(cornerX));
  await expect(direction).toHaveAttribute("y1", String(cornerY));
  expect(Number(await direction.getAttribute("x2"))).toBeCloseTo(0.63, 2);
  await expect(zoomIn).toHaveCount(0);
});

test("previews a nearby edge for one guide and saves the alignment only when accepted", async ({
  page,
}) => {
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({ json: { surfaces: [], edges: [] } }),
  );
  await page.goto("/");
  const photo = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 600;
    canvas.height = 400;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#ddd";
    context.fillRect(0, 0, 600, 400);
    context.fillStyle = "#333";
    context.beginPath();
    context.moveTo(0, 0);
    context.lineTo(280, 0);
    context.lineTo(328, 400);
    context.lineTo(0, 400);
    context.fill();
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.getByLabel("Room photo").setInputFiles({
    name: "plaster-edge.png",
    mimeType: "image/png",
    buffer: Buffer.from(photo, "base64"),
  });
  await page.getByText("Perspective guides", { exact: true }).click();
  await page.getByRole("button", { name: "Mark fixed edges" }).click();
  const marker = page.getByRole("button", { name: "Mark guide endpoint on original photo" });
  const bounds = await marker.boundingBox();
  if (!bounds) throw new Error("The guide marker has no bounds.");
  for (const y of [0.2, 0.8]) {
    const x = (285 + 48 * y) / 600;
    await marker.click({ position: { x: bounds.width * x, y: bounds.height * y } });
  }
  await page.getByRole("button", { name: "Finish marking" }).click();
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByText("Saved in this browser")).toBeVisible();

  const savedLine = page.locator(
    '.studio-reference-lines line[data-kind="fixed"]:not([data-alignment="proposed"])',
  );
  const before = await savedLine.getAttribute("x1");
  await expect(page.getByLabel("Guide to adjust")).toBeVisible({ timeout: 1_000 });
  await page.getByLabel("Guide to adjust").selectOption({ label: "Fixed edge 1" });
  await page.getByRole("button", { name: "Suggest alignment" }).click();
  const proposal = page.locator('.studio-reference-lines line[data-alignment="proposed"]');
  await expect(proposal).toBeVisible();
  expect(Number(await proposal.getAttribute("x1"))).toBeCloseTo((280 + 48 * 0.2) / 600, 2);
  await expect(savedLine).toHaveAttribute("x1", before ?? "");
  await page.getByRole("button", { name: "Discard preview" }).click();
  await expect(savedLine).toHaveAttribute("x1", before ?? "");

  await page.getByRole("button", { name: "Suggest alignment" }).click();
  const proposed = await proposal.getAttribute("x1");
  await page.getByRole("button", { name: "Use aligned line" }).click();
  await expect(savedLine).toHaveAttribute("x1", proposed ?? "");
  await expect(page.getByText("Saved in this browser")).toBeVisible();

  await page.reload();
  await page.getByRole("button", { name: "Saved projects" }).click();
  await page.getByRole("button", { name: /^plaster-edge.png/ }).click();
  await expect(savedLine).toHaveCount(0);
  await page.getByText("Perspective guides", { exact: true }).click();
  await expect(savedLine).toHaveAttribute("x1", proposed ?? "");
});

test("keeps pinned requirements across a rewritten brief, refinements and reload", async ({
  page,
}) => {
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({ json: { surfaces: [], edges: [] } }),
  );
  await page.route("**/api/style-status", (route) =>
    route.fulfill({ json: { configured: false, codex: "ready" } }),
  );
  const plans: string[] = [];
  await page.route("**/api/room-redesign", (route) => {
    plans.push(route.request().postData() ?? "");
    return route.fulfill({ path: result, contentType: "image/png" });
  });
  await page.goto("/");
  await page.getByLabel("Room photo").setInputFiles(result);
  await page.getByText("Project requirements", { exact: true }).click();
  const field = page.getByLabel("Keep in every design");
  await field.fill("Induction hob\nNo peninsula");
  await page.getByLabel("What would you change?").fill("Paint the kitchen");
  await page.getByRole("button", { name: "Create design" }).click();
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  await expect(page.getByRole("button", { name: "Variant 1" })).toBeVisible();
  await expect(page.getByText("Saved in this browser")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Saved projects" }).click();
  await page.getByRole("button", { name: /^linear-gamma.png/ }).click();
  await page.getByRole("button", { name: "Refine design" }).click();
  await page.getByText("Project requirements", { exact: true }).click();
  await expect(field).toHaveValue("Induction hob\nNo peninsula");
  await page.getByLabel("What should change?").fill("Adjust the corner");
  await page.getByRole("button", { name: "Apply change" }).click();
  await page.getByRole("button", { name: "New variant" }).click();
  await page.getByLabel("What would you change?").fill("Shorter counter");
  await page.getByRole("button", { name: "Create design" }).click();
  await expect(page.getByRole("button", { name: "Variant 3" })).toBeVisible();
  expect(plans).toHaveLength(3);
  for (const plan of plans)
    expect(plan).toContain('"requirements":["Induction hob","No peninsula"]');
});

test("keeps repeated style variants distinguishable in the comparison", async ({ page }) => {
  await page.route("**/api/style-status", (route) => route.fulfill({ json: { configured: true } }));
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({ json: { surfaces: [], edges: [] } }),
  );
  await page.route("**/api/room-redesign", (route) =>
    route.fulfill({ path: result, contentType: "image/png" }),
  );
  await page.goto("/");
  await page.getByLabel("Room photo").setInputFiles(result);
  await page.getByText("Style and furniture", { exact: true }).click();
  await page.getByLabel("Style preset").selectOption({ label: "Modern retro" });
  const create = page.getByRole("button", { name: "Create design" });
  await create.click();
  await page.getByRole("button", { name: "New variant" }).click();
  await create.click();
  await expect(page.getByRole("button", { name: "Modern retro 2" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await page.getByLabel("Compare with").selectOption({ label: "Modern retro" });
  await expect(page.locator(".room-image-label:visible")).toHaveText([
    "Modern retro",
    "Modern retro 2",
  ]);
});

test("keeps a single preset through editing, reload and a refinement", async ({ page }) => {
  await page.route("**/api/room-analysis", (route) =>
    route.fulfill({ json: { surfaces: [], edges: [] } }),
  );
  await page.route("**/api/style-status", (route) => route.fulfill({ json: { configured: true } }));
  const plans: string[] = [];
  await page.route("**/api/room-redesign", (route) => {
    plans.push(route.request().postData() ?? "");
    return route.fulfill({ path: result, contentType: "image/png" });
  });
  await page.goto("/");
  await page.getByLabel("Room photo").setInputFiles(result);
  await page.getByRole("button", { name: "Save project", exact: true }).click();
  const options = page.getByText("Style and furniture", { exact: true });
  const preset = page.getByLabel("Style preset");
  const prompt = page.getByLabel("What would you change?");
  await options.click();
  await preset.selectOption({ label: "Modern retro" });
  await prompt.fill((await prompt.inputValue()) + "\nKeep the oak table");
  await expect(preset).toHaveValue("Modern retro");
  await preset.selectOption({ label: "Japandi" });
  await page.getByRole("button", { name: "Create design" }).click();
  await page.getByRole("button", { name: "Refine design" }).click();
  await expect(
    page.getByRole("button", { name: "Japandi", exact: true }),
  ).toHaveAccessibleDescription("Keep the oak table");
  expect(plans[0]).toContain("Keep the oak table");
  expect(plans[0]).toContain("Pair clay-toned plaster");
  expect(plans[0]).not.toContain("Pair walnut");
  await page.getByLabel("What should change?").fill("Add a lamp");
  await page.getByRole("button", { name: "Apply change" }).click();
  await expect(page.getByRole("button", { name: "Variant 2" })).toBeVisible();
  expect(plans[1]).not.toContain("Pair clay-toned plaster");
  await expect(page.getByText("Saved in this browser")).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Saved projects" }).click();
  await page.getByRole("button", { name: /^linear-gamma.png/ }).click();
  await page.getByRole("button", { name: "New variant" }).click();
  await options.click();
  await expect(preset).toHaveValue("Japandi");
  await preset.selectOption({ label: "No preset" });
  await expect(prompt).toHaveValue("Keep the oak table\n\nAdd a lamp");
  await page.getByRole("button", { name: "Create design" }).click();
  await expect(page.getByRole("button", { name: "Variant 3" })).toBeVisible();
  expect(plans[2]).not.toContain("Pair clay-toned plaster");
});
