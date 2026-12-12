import { expect, test } from "@playwright/test";

import { designBrief, stylePresets, variantDraft } from "../../src/stylePresets";

const retro =
  "Modern retro interior with sculptural furniture, walnut, muted olive and warm accent lighting.";

test("recovers a legacy style separately from a saved brief and follow-up edits", () => {
  const draft = variantDraft([
    { brief: `Keep the window.\n\n${retro}\nKeep the oak table.` },
    { brief: "Add a cushion." },
  ]);
  expect(draft.preset).toEqual({ name: "Modern retro", description: retro });
  expect(draft.prompt).toBe("Keep the window.\n\nKeep the oak table.\n\nAdd a cushion.");
  expect(designBrief(draft.prompt, null)).toBe(draft.prompt);
});

test("preserves edited instructions and explicit free text even if it matches a preset", () => {
  const edited = retro.replace("walnut", "teak");
  expect(variantDraft([{ brief: edited }])).toEqual({ prompt: edited, preset: null });
  expect(variantDraft([{ brief: retro, preset: null }])).toEqual({ prompt: retro, preset: null });
});

test("keeps the last intact choice in older stacked style prompts", () => {
  const selected = stylePresets[4];
  const draft = variantDraft([{ brief: `${retro}\nKeep the sofa.\n\n${selected.description}` }]);
  expect(draft).toEqual({ prompt: "Keep the sofa.", preset: selected });
  expect(designBrief(draft.prompt, draft.preset)).toBe("Keep the sofa.\n\n" + selected.description);
});
