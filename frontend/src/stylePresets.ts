export type StylePreset = { name: string; description: string };

export const stylePresets: StylePreset[] = [
  {
    name: "Warm minimal",
    description: "Use pale oak, linen and warm white plaster. Keep the surfaces simple.",
  },
  {
    name: "Modern retro",
    description: "Pair walnut with muted olive, rounded edges and warm amber lighting.",
  },
  { name: "Quiet color", description: "Use soft sage and sand tones with a touch of rust." },
  {
    name: "Light Scandinavian",
    description: "Use warm white walls, pale oak and a small amount of blue.",
  },
  {
    name: "Japandi",
    description: "Pair clay-toned plaster with dark wood, simple lines and woven textures.",
  },
  { name: "Modern classic", description: "Use ivory paint, fine trim and aged brass." },
  {
    name: "Soft industrial",
    description: "Pair matte plaster with wood and brushed steel. Keep any exposed brick.",
  },
  { name: "Natural boho", description: "Use sandy walls, woven textures, linen and terracotta." },
  {
    name: "Mediterranean",
    description: "Use white plaster, olive green, honey-colored wood and narrow stripes.",
  },
  {
    name: "Art deco",
    description: "Pair deep teal and walnut with fluted glass, curves and brushed brass.",
  },
  {
    name: "Eclectic color",
    description: "Combine cobalt, rust and cream with patterned fabric and vintage wood.",
  },
];

// Before presets were stored separately the app appended these sentences to the brief.
const previousPresets: StylePreset[] = [
  {
    name: "Warm minimal",
    description:
      "Warm minimal interior with natural oak, linen, soft plaster and subtle warm accents.",
  },
  {
    name: "Modern retro",
    description:
      "Modern retro interior with sculptural furniture, walnut, muted olive and warm accent lighting.",
  },
  {
    name: "Quiet color",
    description:
      "Add a restrained earthy color palette and layered textiles with well-placed, comfortable furniture.",
  },
  {
    name: "Light Scandinavian",
    description:
      "Use warm white walls, pale oak, practical built-in storage and washed linen. Add one muted blue accent and leave the window clear.",
  },
  {
    name: "Japandi",
    description:
      "Pair clay-toned plaster with dark wood, simple low furniture and woven fabric. Use one soft paper lamp and keep the circulation open.",
  },
  {
    name: "Modern classic",
    description:
      "Combine ivory, fine framed cabinetry and aged brass. Use balanced furniture groupings and retain the architectural details visible in the photo.",
  },
  {
    name: "Soft industrial",
    description:
      "Pair matte mineral finishes with warm timber and brushed steel. Expose masonry only where it already exists and keep the room's natural light.",
  },
  {
    name: "Natural boho",
    description:
      "Use sandy walls, relaxed linen, a woven shade and a terracotta accent. Choose a few tactile pieces scaled to the room.",
  },
  {
    name: "Mediterranean",
    description:
      "Use chalky whites, olive green, earthenware and honey-toned wood. Add a striped textile and retain the existing windows and floor plan.",
  },
  {
    name: "Art deco",
    description:
      "Pair deep teal with walnut, fluted glass and a small brushed brass detail. Repeat a curved silhouette in the furniture and lighting.",
  },
  {
    name: "Eclectic color",
    description:
      "Build the room around cobalt, russet and cream. Mix a vintage wood piece with contemporary seating and anchor the mix with a graphic rug.",
  },
];

export function designBrief(prompt: string, preset: StylePreset | null) {
  return [prompt.trim(), preset?.description].filter(Boolean).join("\n\n");
}

type VariantBrief = { brief: string; preset?: StylePreset | null };

export function variantDraft([original, ...changes]: VariantBrief[]) {
  let preset = original.preset ?? null;
  let prompt = original.brief;
  if (original.preset === undefined) {
    // Migrate only intact preset lines. Preserve edited text and all follow-up instructions.
    const known = [...stylePresets, ...previousPresets];
    const lines = prompt.split("\n").filter((line) => {
      const match = known.find(({ description }) => description === line.trim());
      if (!match) return true;
      preset = match;
      return false;
    });
    prompt = lines.join("\n").trim();
  }
  return {
    prompt: [prompt, ...changes.map(({ brief }) => brief)].filter(Boolean).join("\n\n"),
    preset,
  };
}
