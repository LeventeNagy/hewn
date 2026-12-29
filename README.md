# Hewn

**A small language for realistic 3D scenes, written by AI and light enough for weak GPUs.**

![A brick harbour warehouse in evening light, with a rowing boat and a buoy floating in the water](docs/harbour.png)

You describe a scene in a sentence or two. An AI such as Claude writes it in Hewn. The
compiler checks it, builds it and takes pictures; the AI looks at the pictures and fixes
what is wrong. You get **one HTML file** that opens in any modern browser, with nothing to install.

No 3D-generating AI model is involved, and there are no downloaded models or photo textures.
Every object is carved from exact solid shapes in readable code, which is where the name comes from.

> **Status: early prototype (0.1).** It works, and both pictures on this page are real output, but
> there are only two full scenes so far and the language will still change.

## What it looks like

```hewn
scene "Two huts"

camera { eye (9, 5, 12) target (0, 1.5, 0) }
sun { direction (0.6, 0.7, 0.5) }

material grass { color #46622b vary #5f7a38 surface grass }
material wood  { color #7a5a3a vary #57401f surface planks dirt 0.5 }
material straw { color #a88d52 vary #7d6636 surface shingle }

shape meadow() {
  return ground(24, 1, 0.4, 5).paint(grass)
}

shape hut(r: 1..3 = 1.5) {
  detail 0.07
  let wall = cylinder(r, 2).paint(wood)
  let door = box(0.9, 1.6, 1).move(0, 0.2, r)
  let roof = cone(r + 0.5, 0, 1.8).on(wall).paint(straw)
  return union(cut(wall, door), roof)
}

place meadow at (0, 0, 0)
place hut on meadow at (-2.5, 0) turn 20 sink 0.2
place hut(r = 2) on meadow at (3, -1) turn -15 sink 0.2
```

The two full scenes are [harbour.hewn](scenes/harbour.hewn) and [lighthouse.hewn](scenes/lighthouse.hewn).
The lighthouse was written from this prompt: *"A lighthouse on a small rocky island at golden hour,
with a keeper's cottage, pine trees and a dock."*

![A striped lighthouse with a cottage, pine trees, a dock and a boat on a small island](docs/lighthouse.png)

## Try it

You need [Node](https://nodejs.org) 22 or newer. There are no packages to install.

```sh
git clone https://github.com/LeventeNagy/hewn.git
cd hewn
node hewn.mjs build scenes/harbour.hewn
```

Open `out/harbour.html` in a browser. Drag to look around, scroll to zoom, and click the water
to make ripples.

| command | what it does |
|---|---|
| `node hewn.mjs check <scene>` | finds problems, builds nothing |
| `node hewn.mjs build <scene>` | writes `out/<scene>.html` |
| `node hewn.mjs look <scene>` | builds, then takes pictures from several sides |
| `node hewn.mjs bench <scene> --gpu low` | builds, then times it on the weaker GPU |
| `node hewn.mjs reference` | lists everything the language has |
| `node --test` | runs the tests |

`look` and `bench` also need Chrome or Edge. If it is not found, set `HEWN_BROWSER` to its full path.

### Writing a scene with an AI

Give your AI assistant [GUIDE.md](GUIDE.md) and describe what you want. The guide holds the whole
language and the way of working: improve the prompt, write, check, look, improve. It works best with
an assistant that can run commands and look at pictures. So far it has only been tested with Claude.

## What it can do

- **Shapes:** ten basic solids that can be cut, joined, melted together, hollowed out and roughened, plus your own shapes with parameters.
- **Materials:** 20 surfaces such as brick, stone, wood, rust, metal and rope, with real relief that catches the light. Wetness, puddles, dirt in corners and moss or snow on top. All made from formulas.
- **Light:** the colours of sky and sun follow from the height of the sun. Light bounces between surfaces up to three times, sun and lamps cast shadows, and exposure adapts like an eye.
- **Water:** wind waves, ripples that spread and bounce off walls, reflections, a view of the bottom, and foam. Floating things are carried by the water according to their volume and density, and push back on it.

## Strengths today

- **It runs on weak graphics.** Both scenes reach about 60 fps at 1080p on graphics built into a laptop processor, though the harbour only just does. See [the measurements](#measured).
- **Small results.** A finished scene is a single file of 1.3 to 2.6 MB that needs no server.
- **Made for AI to write.** The language is small and regular, and fits in one guide. Errors have codes, positions and often a suggested fix, and can be printed as JSON.
- **It catches mistakes that are hard to see in code,** such as things that float in the air, parts that are too thin, or a scene that goes over its budget.
- **People can read it too.** A scene is a short text file, so you can check it, change a number and build again.
- **Quick to rebuild.** The first build of a scene can take up to about half a minute. After that, unchanged shapes are reused and it takes a few seconds.
- **No dependencies,** neither in the compiler nor in the finished page.

## Limitations today

**What it cannot show well**

- Trees and grass look stylised. Buildings, boats, props and stonework come out best.
- No people, animals or cloth.
- No real glass, no image textures, and no import of existing 3D models.
- The result is good game quality, not a photo.

**Movement and water**

- Only floating things move. There is no animation or game logic.
- Floating things do not collide with each other or with the shore. At most six can float.
- The water is a surface: no splashes, pouring, rivers or breaking waves.
- Bounced light is worked out for things that stand still. Moving things receive it but do not change it, and cast no shadow from lamps.

**Speed and testing**

- `harbour` is close to the limit: its slowest frames on the built-in graphics take 17 to 24 ms, which can show as a small stutter.
- A GPU is required. Without one, a frame takes over 2 seconds.
- A scene can have at most 32 materials and 4 lamps.
- Developed and tested only on one Windows 11 laptop. Not tested on macOS, Linux, phones or older Intel graphics.

**What it is not:** a general-purpose language. You cannot write an app or a server in it, only 3D scenes.

## Measured

1920x1080, one full turn around the scene, time per frame, headless Chrome on
Windows 11. 60 fps needs 16.7 ms or less.

| scene | graphics | median | worst |
|---|---|---|---|
| `harbour` | RTX 3080 Laptop | 3.5 ms | 5.8 ms |
| `harbour` | AMD Radeon built into a Ryzen 9 5900HS | 14 to 15 ms | 17 to 24 ms |
| `lighthouse` | RTX 3080 Laptop | 2.8 ms | 3.4 ms |
| `lighthouse` | AMD Radeon built into a Ryzen 9 5900HS | 11.3 ms | 14 ms |

Runs differ by about 1 ms, and by far more when something else uses the GPU. The RTX
numbers are from just before the last change to the water. `harbour` takes about
2 seconds to start.

## Why it is light

The compiler does the hard work once, so the GPU does not have to do it for every frame.

| the compiler does, once | so the GPU does not have to |
|---|---|
| finds the surface of the exact shapes and removes triangles that make no visible difference | draw hundreds of thousands of triangles |
| makes coarser versions of each shape for when it is far away | draw detail nobody can see |
| traces how light bounces between surfaces, and how open every corner is | work out indirect light for every pixel |
| works out the colours of sky and sunlight from the height of the sun | simulate the air |
| cuts floating things into upright sticks | do physics on triangles |
| writes a shader containing only what the scene uses | run code for unused features |

When the page opens, the GPU draws the material patterns, the shadows of everything
that stands still and a picture of the surroundings for reflections, once. After that
each frame draws depth first, so the costly shading runs only for what is really seen,
and the resolution drops by itself if the GPU cannot keep up.

## How it is made

The compiler is plain JavaScript on Node. The finished page uses WebGL2 without any 3D library.
Shapes are signed distance functions: formulas that say how far any point is from a surface.

| file in `src/` | job |
|---|---|
| `parse.mjs`, `evaluate.mjs` | read the text and check it |
| `solid.mjs` | the shapes |
| `mesh.mjs`, `geometry.mjs` | turn shapes into triangles |
| `sky.mjs`, `trace.mjs`, `light.mjs` | work out the light |
| `hull.mjs` | prepare what floats |
| `compile.mjs`, `page.mjs` | put the scene and the page together |
| `surfaces.js`, `water.js`, `shaders.js`, `runtime.js` | run in the page: materials, water physics, GPU programs, and the rest |
| `chrome.mjs` | take the pictures and measure |

The language, the compiler and both scenes were written by Claude, directed by
[LeventeNagy](https://github.com/LeventeNagy).

## Next

- Livelier water in the harbour scene, without losing speed.
- More realistic trees and plants.
- More scenes, to find out what the language is missing.

## Licence

[MIT](LICENSE): you may use, change and share this, also commercially, as long as you keep the copyright notice.
