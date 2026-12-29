# Writing Hewn

This is everything an AI needs to turn a prompt into a scene. Hewn is a small
language for 3D scenes. The compiler does the heavy work once, so that weak GPUs
only have to draw a few triangles and look up light that was worked out beforehand.

## How to work

1. **Improve the prompt.** Decide what the person left open: the main subject, time of day, colours, camera position, three to six supporting things, and how big each is in metres. Say what you chose.
2. **Write** `scenes/<name>.hewn`.
3. **Check:** `node hewn.mjs check scenes/<name>.hewn --json`. Fix every error. Fix each warning too, or be able to say why it is fine.
4. **Look:** `node hewn.mjs look scenes/<name>.hewn`, then open the pictures in `out/`. Add `--eye x,y,z --target x,y,z` for a close-up. The checks cannot tell whether it looks right; only looking can.
5. **Improve and repeat** until it matches the prompt from every side.
6. The result is `out/<name>.html`, a single file that opens in any modern browser.

## Rules that prevent most mistakes

- y is up. One unit is one metre. Angles are in degrees.
- Every primitive **rests on y = 0** and is centred on x and z. The front of a thing faces +z.
- `.rotate_*` and `.scale` work around the origin, so rotate first and `.move` afterwards. Use `.center()` first to turn something around its own middle.
- Stack with `.on(other)` instead of working out heights. It only changes y.
- Parts must overlap a little to become one piece. Do not let two faces lie exactly on top of each other.
- Paint every part. The innermost `.paint` wins.
- `detail` is the size of the smallest feature kept, in metres. Halving it makes roughly four times the triangles. Parts of a `union` that are thinner get finer detail by themselves; holes, and edges made by `cut` or `blend`, do not.
- Put small ornate things in their own shape with their own fine `detail`, so the large plain things stay cheap.
- For copies use `scatter`, or `place` the same shape again. Copies share memory and are drawn together.
- For stripes use a material with `bands`, not many separate parts.
- `sun.direction` points **towards** the sun.
- Values for your own shapes need names: `tree(h = 4)`. Built-in ones never take names.
- `for i in 0..3:` includes both ends, so it runs four times.

## Making it look real

- **Give every material a `surface`.** Flat colour is what makes 3D look like a toy. Let `color` and `vary` differ clearly; real things are never one colour.
- **Keep colours dull.** Brick is `#5e3226`, not bright red. Nothing real is brighter than about `#e0e0e0` or darker than `#101010`. `joint` is the colour of mortar, gaps or rust.
- **`along`** is the way the grain or boards run: `z` for a boat hull, `y` for a door.
- **`metal 1`** only for bare metal. Painted or rusty metal is 0 to 0.7.
- **`wet`** from 0.3 darkens and shines; from about 0.6 puddles stand in hollows of level ground. Near `water` everything gets wet by itself.
- **`dirt`** collects in corners. 0.3 to 0.7 suits anything old and outdoors.
- **Light:** leave the colours of `sun` and `sky` alone; they follow from the sun's height and `haze`. A sun 15 to 30 degrees high (y about 0.25 to 0.5) shows relief best. Indoors, and at dusk, add `light` blocks. `power` 5 to 10 suits a street lamp. `size` is the radius of the lamp itself: shadows start there, so its glass must fit inside.
- **Size gives things away.** Bevel edges that are seen up close (`box(..., 0.03)`), add sills, straps, ropes and a few things that stand crooked.
- **What it does badly:** leaves, hair, faces and cloth. Keep plants small or far away when it has to look real.

## Water

`water` gives wind waves, ripples that spread from everything that moves and bounce
off walls and shores, reflections, and a view of the bottom through `clarity` metres.
`waves` is the height from trough to crest: 0.05 pond, 0.1 harbour, 0.4 open sea.

`place boat at (x, z) afloat density 0.3` lets something float. `density` is how much of
its volume is under water: 0.3 rowing boat, 0.5 wood, 0.9 ice. Hollow shapes float as
hulls and stay dry inside. At most 6 things can float; they drift on a short tether, and do
not collide with each other or with the quay, so leave a metre of room.

## A complete example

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

## Items in a file

| item | form |
|---|---|
| title | `scene "Name"` |
| settings | `camera { ... }`, and optionally `sun`, `sky`, `fog`, `water`, `budget`, and up to 4 `light` blocks |
| material | `material name { ... }`, up to 32 |
| shape | `shape name(param: low..high = default) { detail n  let x = ...  return solid }` |
| one copy | `place name at (x, y, z)`, then optionally `turn degrees`, `scale n`, `sink n`, `floating` (nothing holds it up, on purpose) |
| on the water | `place name at (x, z) afloat density 0.3`: see Water |
| on a surface | `place name on other at (x, z)`: finds the height by itself; `other` must be placed earlier |
| many copies | `scatter name on other { count 20 ... }`: keeps clear of everything already placed |

A shape may use other shapes: `union(hut(r = 1), hut(r = 2).move(5, 0, 0))`.
`grain` stretches the large colour patches per axis; larger is finer. `top` colours
upward-facing surfaces with `top_surface`, for grass or snow, up to `top_from` degrees of slope.
`bands` is the height of one pair of stripes.

`budget` makes the build fail when the scene is too heavy. Set it from the
weakest machine it must run on.

## Reference

Printed by `node hewn.mjs reference`, from the tables the compiler itself uses.

### Primitives

| call | what it is |
|---|---|
| `sphere(radius)` | Ball. |
| `box(width, height, depth, round = 0)` | Block: width is x, height is y, depth is z. |
| `cylinder(radius, height, round = 0)` | Upright cylinder. |
| `cone(bottom, top, height)` | Cone or tapered column. bottom and top are radii; use 0 for a point. |
| `capsule(radius, height)` | Upright pill. height is the total height. |
| `torus(ring, tube)` | Ring lying flat. ring is the radius to the middle of the tube. |
| `prism(sides, radius, height)` | Upright column with a regular polygon outline; radius reaches the corners. |
| `gable(width, height, depth)` | Pitched roof: a triangle across x, extended along z. |
| `island(radius, height, rough = 0.5, seed = 1)` | Natural hill that falls below y = 0 at its edge. y = 0 is sea level. |
| `ground(size, height, rough = 0.5, seed = 1)` | Square of rolling land, size wide, with hills up to height. |

### Combining

| call | what it does |
|---|---|
| `union(parts...)` | Everything together. |
| `cut(base, holes...)` | base with the others removed. Cut faces keep the paint of base unless the hole is painted. |
| `intersect(a, others...)` | Only where all of them overlap. |
| `blend(radius, parts...)` | Like union, but parts melt into each other over radius. |

### Methods on a solid

| call | what it does |
|---|---|
| `.move(x, y, z)` | Shift. |
| `.rotate_x(degrees)` | Turn around the x axis through the origin. |
| `.rotate_y(degrees)` | Turn around the vertical axis through the origin. |
| `.rotate_z(degrees)` | Turn around the z axis through the origin. |
| `.scale(factor)` | Resize evenly from the origin. |
| `.stretch(x, y, z)` | Resize each axis separately from the origin. |
| `.center()` | Put the middle at the origin. Use before rotating around the middle. |
| `.on(other)` | Lift or lower so this rests on the top of other. x and z do not change. |
| `.mirror_x()` | Keep the x > 0 side and copy it to x < 0. |
| `.mirror_z()` | Keep the z > 0 side and copy it to z < 0. |
| `.inflate(by)` | Grow outwards; corners become round. |
| `.shell(wall)` | Hollow out, leaving a wall this thick. |
| `.roughen(amount, size, seed = 1)` | Natural bumps: amount high, size apart. Good for rocks and bark. |
| `.paint(material)` | Set the material of every part that has none yet. |

### Maths

`+ - * /` and `sin`, `cos`, `sqrt`, `abs`, `floor`, `min`, `max`, `mod`, `mix`, `random`. Angles are in degrees. `random(n)` gives the same number from 0 to 1 every time for the same n.

### Surfaces

| name | metres per tile | what it is |
|---|---|---|
| `smooth` | 1 | Paint, plastic, glazed things. Almost flat. |
| `stone` | 2 | Natural rock with cracks. |
| `brick` | 1 | Rows of bricks with mortar. |
| `block` | 2 | Large cut stones, as in quays, towers and castles. |
| `cobble` | 1.2 | Rounded paving stones with earth between them. |
| `tiles` | 1.2 | Square floor tiles. |
| `shingle` | 1.6 | Overlapping roof tiles or wooden shingles. Rows run along the slope. |
| `wood` | 0.8 | One solid piece of timber. Grain runs along the "along" axis. |
| `planks` | 1 | Boards side by side, with nails. Boards run along the "along" axis. |
| `bark` | 0.7 | Tree bark, with deep upright ridges. |
| `plaster` | 1.6 | Rendered walls: slightly uneven, with stains. |
| `concrete` | 2 | Cast concrete with small holes and stains. |
| `metal` | 0.8 | Bare metal with fine scratches and smudges. Set metal 1. |
| `rust` | 1 | Metal or painted metal that is rusting through. joint is the rust colour. |
| `fabric` | 0.25 | Woven cloth or canvas. |
| `rope` | 0.2 | Twisted rope or cable. The twist runs along the "along" axis. |
| `sand` | 2 | Sand with wind ripples. |
| `gravel` | 1 | Small loose stones and earth. |
| `grass` | 1.2 | Short grass seen from standing height. |
| `leaves` | 0.9 | Dense foliage, for hedges and tree crowns. |

### Settings

**budget**

| setting | type | default | allowed |
|---|---|---|---|
| `triangles` | number | 200000 | 100..100000000 |
| `draws` | number | 100 | 1..100000 |
| `download` | number | 4 | 0.01..1000 |

**camera**

| setting | type | default | allowed |
|---|---|---|---|
| `eye` | vec3 | **required** |  |
| `target` | vec3 | **required** |  |
| `fov` | number | 40 | 5..120 |
| `exposure` | number | 0 | -5..5 |

**sun**

| setting | type | default | allowed |
|---|---|---|---|
| `direction` | vec3 | (0.5, 0.8, 0.4) |  |
| `color` | color | off |  |
| `strength` | number | 1 | 0..10 |

**sky**

| setting | type | default | allowed |
|---|---|---|---|
| `haze` | number | 0.25 | 0..1 |
| `clouds` | number | 0.3 | 0..1 |
| `stars` | number | 0 | 0..1 |
| `strength` | number | 1 | 0..10 |
| `zenith` | color | off |  |
| `horizon` | color | off |  |
| `ground` | color | #4a463c |  |

**fog**

| setting | type | default | allowed |
|---|---|---|---|
| `density` | number | 0.002 | 0..1 |

**water**

| setting | type | default | allowed |
|---|---|---|---|
| `level` | number | 0 | -1000..1000 |
| `color` | color | #1d5a5e |  |
| `clarity` | number | 3 | 0.1..100 |
| `waves` | number | 0.12 | 0..4 |
| `wind` | vec2 | (1, 0.4) |  |

**light**

| setting | type | default | allowed |
|---|---|---|---|
| `at` | vec3 | **required** |  |
| `color` | color | #ffd9a0 |  |
| `power` | number | 5 | 0..100000 |
| `radius` | number | 8 | 0.5..1000 |
| `size` | number | 0.15 | 0.05..5 |
| `halo` | number | 0 | 0..100 |

**material**

| setting | type | default | allowed |
|---|---|---|---|
| `color` | color | **required** |  |
| `vary` | color | off |  |
| `surface` | choice | smooth | see Surfaces |
| `size` | number | off | 0.02..100 |
| `relief` | number | 1 | 0..4 |
| `joint` | color | off |  |
| `along` | choice | y | x, y, z |
| `rough` | number | 0.8 | 0.03..1 |
| `metal` | number | 0 | 0..1 |
| `wet` | number | 0 | 0..1 |
| `dirt` | number | 0.3 | 0..1 |
| `emit` | number | 0 | 0..1000 |
| `grain` | vec3 | (1, 1, 1) |  |
| `top` | color | off |  |
| `top_from` | number | 35 | 0..90 |
| `top_surface` | choice | grass | see Surfaces |
| `bands` | number | 0 | 0..1000 |

**scatter**

| setting | type | default | allowed |
|---|---|---|---|
| `count` | number | **required** | 1..20000 |
| `seed` | number | 1 | 0..1000000 |
| `center` | vec2 | (0, 0) |  |
| `radius` | number | off | 0.1..10000 |
| `height` | range | any |  |
| `slope` | range | (0, 90) | 0..90 |
| `scale` | range | (1, 1) | 0.001..1000 |
| `spacing` | number | 1 | 0..1000 |
| `sink` | number | 0.05 | -10..100 |
