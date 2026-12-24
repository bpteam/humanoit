# VRM export

**Export → VRM for desktop** and **Export → VRM for phones** write a VRM 1.0 file for `three-vrm` and other VRM runtimes. Assistants use `humanoit_export` with `preset: "vrm"` and `target: "desktop"` or `"mobile"`.

| Part | What the file contains |
| --- | --- |
| Pose | Strict T-pose with soles on the floor, 52 humanoid bones |
| Expressions | All VRM presets, plus all 52 ARKit shapes as custom expressions under their ARKit names. `mouthClose` works on top of `jawOpen`, as in ARKit |
| Gaze | Expression based. The rig has no eye bones |
| Hair | Desktop: every hair of the groom as its own ribbon, over textured cards if the hairstyle uses **Hybrid**. Phones: textured cards only. Both swing on spring chains from the hairstyle's own locks |
| Breasts | One spring on each side, tuned by the Dynamics settings |
| Clothing | Springs on skirts, dresses and other hanging parts. Fitted clothes follow the body |
| Necklaces | The front of a thin metal chain swings with its pendant. A collider under the skin keeps it off the chest |

The desktop file favors looks over size. A groom of 20,000 curly hairs takes about 2.5 million triangles and 100 MB. Turn on MSAA in the viewer, because single hairs are thinner than a pixel. For weaker devices export the phone version.

Skin hidden under opaque clothing is removed, so it cannot show through when a joint bends. Everything else in the desktop version keeps its full geometry, teeth included. The phone version has fewer triangles, fewer springs and 1024 px skin tiles.

Update the model every frame with `vrm.update(delta)`. Springs, expressions and the skirt constraints all run there.

The code is in `src/vrm/`. Hooks in shared files are kept to a few lines so upstream updates merge cleanly.
