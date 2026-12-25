# VRM export

**Export → VRM for desktop** and **Export → VRM for phones** write a VRM 1.0 file for `three-vrm` and other VRM runtimes. Assistants use `humanoit_export` with `preset: "vrm"` and `target: "desktop"` or `"mobile"`.

| Part | What the file contains |
| --- | --- |
| Pose | Strict T-pose with soles on the floor, 52 humanoid bones |
| Expressions | All VRM presets, plus all 52 ARKit shapes as custom expressions under their ARKit names. `mouthClose` works on top of `jawOpen`, as in ARKit |
| Gaze | Expression based. The rig has no eye bones |
| Shoulders | Ten extra expressions, `leftArmDown` to `rightArmAcross`, hold the shoulder, chest and clothing shape of the editor for five directions of each arm. See [Shoulder shapes](#shoulder-shapes) |
| Hair | Desktop: every hair of the groom as its own ribbon, over textured cards if the hairstyle uses **Hybrid**. Phones: a quarter of the hairs, wider, over the cards of a **Hybrid** hairstyle. Both swing on spring chains from the hairstyle's own locks. Hair combed flat to the scalp stays with the head |
| Breasts | One spring on each side, tuned by the Dynamics settings |
| Clothing | Springs on skirts, dresses and other hanging parts. The untucked hem, sleeves and collar points of a loose top lag behind the body, by no more than the room between cloth and skin allows. Fitted clothes follow the body |
| Necklaces | The front of a thin metal chain swings with its pendant. A collider under the skin keeps it off the chest |
| Earrings | Hoops and drops swing from the ear lobe. Studs stay still |

The desktop file favors looks over size. A groom of 20,000 curly hairs takes about 2.5 million triangles and 100 MB. Turn on MSAA in the viewer and draw at a pixel ratio of 2, because single hairs are thinner than a pixel. For weaker devices export the phone version.

VRM cannot store shaders or lights, so the export bakes what the editor computes. Hair gets its shading under the current lights of the project as plain color and is not lit again (`KHR_materials_unlit`): it does not darken in a dark scene, and its highlights stay in place when the head turns. Woven cloth keeps the editor's weak highlight. The desktop file uses skin tiles of at least 4096 px, even if a smaller size is set.

The lights themselves go into the glTF extension `MOVIVA_avatar`, as `presentation.render`: no tone mapping, ambient, key, fill and rim light with positions relative to the point they look at, and the shadow strength. Moviva applies it. In another viewer set the same lights to get the look of the editor.

The bite and the lip thickness set under **Raw rig controls** stay in the neutral face, other saved expressions do not. A smile saved in the project stays too, softened to at most 35%. Strong smiles, frowns and rounded lips replace it. Teeth and tongue get darker with depth, as in the editor, because most viewers cast no shadow into the mouth. Skin hidden under opaque clothing is removed, so it cannot show through when a joint bends. Everything else in the desktop version keeps its full geometry, teeth included. The phone version has fewer triangles, fewer springs and 1024 px skin tiles. Hands keep every triangle, watches and jewelry most of theirs.

Both files pack their geometry with `EXT_meshopt_compression`, which removes no vertices and lets 4096 px skin tiles fit. The viewer needs a meshopt decoder: `new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)`. Programs without one cannot open the file.

Update the model every frame with `vrm.update(delta)`. Springs, expressions and the skirt constraints all run there.

The code is in `src/vrm/`. Hooks in shared files are kept to a few lines so upstream updates merge cleanly.

## Shoulder shapes

The editor reshapes shoulders, chest and fitted clothes for every arm pose. The humanoid skeleton has no joints for that, so with bones alone a lowered or raised arm thins the shoulder and lets skin through a neckline. The file stores the difference as expressions, and the glTF extension `HUMANOIT_pose_correctives` says when each one applies:

```json
{"specVersion": "1.0", "drivers": [
  {"bone": "leftUpperArm", "rest": [0.61, -0.79, 0.03],
   "poses": [{"expression": "leftArmDown", "direction": [0.15, -0.99, 0.03]}]}
]}
```

Directions run from the shoulder to the elbow, relative to the upper chest: X to the character's left, Y up, Z forward. At `rest`, the pose the skin was made in, every weight is 0. At a listed direction its expression has weight 1 and the others 0. Blend between them by the angle to the current direction, each frame before `vrm.update`. A viewer that ignores the extension shows the same character without the shapes.

The export also turns the shoulder joints up to reach the T-pose. Turn them back to the slope stored in the skin's inverse bind matrices before lowering the arms.
