# Visual overhaul: ink, occlusion, warmer palette

## New in the frame pipeline (Medium and High graphics)
- **Ink pass** (`post.ts`, `InkShader`): one full-screen pass straight after the scene renders, reading the depth buffer.
  - **Ambient occlusion:**
    - It rebuilds view-space positions and the surface normal from depth.
    - A 12-tap spiral, about 1.5 m across in the world, darkens points that nearby surfaces overhang: wall bases, corners, gaps under props, crowded foliage.
    - Flat ground doesn't darken itself.
    - It fades out past about 120–500 m.
  - **Outlines:**
    - Silhouettes are drawn on the near side of depth jumps.
    - Creases are drawn where inverse depth stops being linear across the screen; it is linear on any flat surface.
    - Lines are about 1 px at 1080p and fade with distance.
  - **Soft materials:** grass, wildflowers and clouds write alpha 0 (`inkSoft()`). They get no lines (a meadow would turn into scribbles) and don't occlude.
- **Depth textures:** each of the composer's two buffers has its own. A cloned depth texture shares its GL texture, which would be a read/write feedback loop.
- **Low graphics:** unchanged (renders straight to the screen, no post).

## Lighting and colour
- **Toon rim light** (`installToonRim()` in `atmosphere.ts`):
  - Walls, trunks, rocks, props and characters catch a soft sky-blue edge along their silhouettes.
  - Only steep surfaces get it, so flat ground doesn't glow.
- **Grade:**
  - Vibrance instead of flat saturation, so dull colours gain and vivid ones don't go neon.
  - Greens lean slightly warm.
  - Cooler shadows, warmer highlights, a little more contrast and vignette.
- **Sky and sun:** a deeper sky, a warmer and slightly stronger sun, a bluer sky fill. Shadows read cool, sunlit faces warm.

## World
- **Ground:** large meadow patches you can read from the air (sun-bleached, lush, deep), plus stronger medium-scale variation. The fbm noise is contrast-stretched so the patches have edges.
- **Grass:**
  - Deep, cool roots and warm yellow tips.
  - Dull ground colours are lifted toward a healthy saturation, so no grey-sage fields.
- **Rock:** warmer stone with violet-grey shadows instead of flat grey.

## Lobby
- **Pipeline:** the same post pipeline as a match (bloom, ink, grade). Low graphics keeps direct rendering.
- **Scene:**
  - Brighter, fuller grass round the stage.
  - A warmer stone stage.
  - The sunset sky deepened to match the colour-managed finish.

## Cost
- **What it adds:** one full-screen pass, about 35 texture reads per pixel.
- **Frame-rate safety net:** dynamic resolution and the slow-frame fallback still apply.
