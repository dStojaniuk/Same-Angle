---
name: Same Angle
description: A photo-first workspace for comparing room redesigns from the same viewpoint.
colors:
  background: "#f7f5ef"
  canvas: "#e9e6de"
  paper: "#fcfbf7"
  surface-raised: "#e7e9df"
  ink: "#262b25"
  muted: "#565f55"
  border: "#cccfc3"
  accent: "#324f3c"
  accent-hover: "#23432f"
  accent-ink: "#ffffff"
  selected-variant: "#324f3c"
  danger: "#8c3026"
typography:
  display:
    fontFamily: "Georgia, Times New Roman, serif"
    fontSize: "clamp(48px, 5.3vw, 83px)"
    fontWeight: 400
    lineHeight: 0.99
    letterSpacing: "-0.04em"
  headline:
    fontFamily: "Georgia, Times New Roman, serif"
    fontSize: "clamp(30px, 3.2vw, 50px)"
    fontWeight: 400
    lineHeight: 1.03
    letterSpacing: "-0.035em"
  title:
    fontFamily: "Georgia, Times New Roman, serif"
    fontSize: "21px"
    fontWeight: 400
    lineHeight: 1.06
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Avenir Next, Segoe UI, sans-serif"
    fontSize: "16px"
    lineHeight: 1.45
  action:
    fontFamily: "Avenir Next, Segoe UI, sans-serif"
    fontSize: "14px"
    fontWeight: 620
rounded:
  thumbnail: "0"
  small-control: "5px"
  button: "7px"
  preview: "0"
  panel: "12px"
  example: "0"
spacing:
  variant-gap: "8px"
  variant-content-gap: "11px"
  panel-padding: "18px"
  studio-gap: "22px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-ink}"
    typography: "{typography.action}"
    rounded: "{rounded.button}"
    padding: "9px 14px"
  button-primary-hover:
    backgroundColor: "{colors.accent-hover}"
  button-secondary:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    typography: "{typography.action}"
    rounded: "{rounded.button}"
    padding: "9px 14px"
  button-text:
    textColor: "{colors.accent}"
    typography: "{typography.action}"
    rounded: "{rounded.button}"
    padding: "9px 5px"
  navigation:
    backgroundColor: "{colors.background}"
    textColor: "{colors.ink}"
  direction-field:
    backgroundColor: "{colors.background}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.button}"
    padding: "11px"
  direction-chip:
    textColor: "{colors.muted}"
    rounded: "{rounded.small-control}"
    padding: "4px 8px"
  variant-card:
    backgroundColor: "{colors.background}"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
    padding: "5px 0 8px"
  variant-card-selected:
    backgroundColor: "{colors.background}"
  project-card:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
---

# Same Angle studio

The light workspace uses a warm paper background, charcoal text and deep green for primary actions, focus and selection. Georgia titles identify the room or collection. Controls use the system sans serif. Photo overlays have their own contrast against both bright walls and dark furniture.

## Entering the studio

Show the original and the Natural textures example at the same scale in a working comparison. The photo caption opens the furnished demo. The adjacent upload action starts a project with the user's own room. On small screens the comparison precedes the upload area.

## Working with a room

A new photo opens alongside the design brief. Once proposals exist, the current variant name and view controls sit above the photograph. Comparison settings, refinement, download and geometry inspection sit below. A separate gallery shows each variant as a large image and name. A green rule identifies the selected image.

On narrow screens the frame uses the available width. Variants follow in a two-column gallery. The submit button stays in the form. Opening a brief brings the text field into view. Switching variants retains the unfinished brief within the open room.

## Connected and local actions

Local projects, the demo and geometry inspection remain available without an image provider. When generation is unavailable, the gallery explains the limitation and the composer shows availability beside its submit action and checks again automatically. Rendering remains an explicit action.
