# VRM export

**Export → VRM for desktop** and **Export → VRM for phones** write a VRM 1.0 file for `three-vrm` and other VRM runtimes. Assistants use `humanoit_export` with `preset: "vrm"` and `target: "desktop"` or `"mobile"`.

| Part | What the file contains |
| --- | --- |
| Pose | Strict T-pose with soles on the floor, 52 humanoid bones |
| Expressions | All VRM presets, plus all 52 ARKit shapes as custom expressions under their ARKit names. `mouthClose` works on top of `jawOpen`, as in ARKit |
| Gaze | Expression based. The rig has no eye bones |
| Hair | Spring chains from the hairstyle's own locks |
| Breasts | One spring on each side, tuned by the Dynamics settings |
| Clothing | Springs on skirts, dresses and other hanging parts. Fitted clothes follow the body |

Skin hidden under opaque clothing is removed. The phone version has fewer triangles, fewer springs and 1024 px skin tiles.

Update the model every frame with `vrm.update(delta)`. Springs, expressions and the skirt constraints all run there.

The code is in `src/vrm/`. Hooks in shared files are kept to a few lines so upstream updates merge cleanly.
