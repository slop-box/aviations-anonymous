# Builds the game's low-poly 3D models in Blender and exports them for the browser.
#
#   "C:\Program Files\Blender Foundation\Blender 5.2\blender.exe" -b -P art/build_models.py
#
# - Each model is built from simple prisms with flat colours, in its own collection.
# - Saves art/models.blend, so the models can be tweaked by hand in Blender. To export hand edits
#   instead of rebuilding, run with  -- --export-only  on that file:
#     blender -b art/models.blend -P art/build_models.py -- --export-only
# - Exports public/models/<name>.json: flat arrays of triangle positions and colours, in metres,
#   with Blender's axes (X right, Y forward, Z up). The browser turns them into three.js meshes.
# - Renders public/assets/cockpit-frame.png, the window frame drawn over the windshield view.

import bpy
import bmesh
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
MODELS = os.path.join(ROOT, 'public', 'models')
ASSETS = os.path.join(ROOT, 'public', 'assets')
EXPORT_ONLY = '--export-only' in sys.argv

COLORS = {
    'white': (0.92, 0.93, 0.95), 'grey': (0.55, 0.58, 0.63), 'dark': (0.16, 0.18, 0.22),
    'glass': (0.18, 0.32, 0.45), 'red': (0.85, 0.16, 0.14), 'orange': (0.98, 0.55, 0.1),
    'teal': (0.1, 0.6, 0.6), 'yellow': (0.98, 0.78, 0.15), 'roof': (0.62, 0.64, 0.66),
    'concrete': (0.72, 0.7, 0.66), 'leaf': (0.2, 0.42, 0.18), 'leaf2': (0.27, 0.5, 0.2),
    'trunk': (0.36, 0.24, 0.14), 'panel': (0.13, 0.14, 0.17), 'frame': (0.22, 0.24, 0.28),
}


def material(name):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    c = COLORS[name]
    mat.diffuse_color = (c[0], c[1], c[2], 1)
    return mat


def collection(name):
    col = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(col)
    return col


def prism(col, name, color, quad_a, quad_b):
    """A solid between two quads (4 corners each, same winding): wings, tails, boxes."""
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    va = [bm.verts.new(p) for p in quad_a]
    vb = [bm.verts.new(p) for p in quad_b]
    bm.faces.new(va)
    bm.faces.new(list(reversed(vb)))
    for i in range(4):
        j = (i + 1) % 4
        bm.faces.new([va[i], vb[i], vb[j], va[j]])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(material(color))
    col.objects.link(obj)
    return obj


def box(col, name, color, x0, x1, y0, y1, z0, z1):
    return prism(col, name, color,
                 [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0)],
                 [(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)])


def flat_wing(col, name, color, root_y0, root_y1, tip_y0, tip_y1, root_x, tip_x, z, thick, side):
    """A thin wing from root to tip; side is +1 for right, -1 for left. y0/y1 are trailing/leading edges."""
    s = side
    a = [(s * root_x, root_y0, z), (s * tip_x, tip_y0, z), (s * tip_x, tip_y1, z), (s * root_x, root_y1, z)]
    b = [(p[0], p[1], p[2] + thick) for p in a]
    return prism(col, name, color, a, b)


def tube(col, name, color, radius, y0, y1, sides=8, z=0, taper0=1.0, taper1=1.0):
    """A fuselage along Y from y0 to y1, as a many-sided prism, optionally tapered at the ends."""
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    ring0, ring1 = [], []
    for i in range(sides):
        a = 2 * math.pi * i / sides + math.pi / sides
        ring0.append(bm.verts.new((math.cos(a) * radius * taper0, y0, z + math.sin(a) * radius * taper0)))
        ring1.append(bm.verts.new((math.cos(a) * radius * taper1, y1, z + math.sin(a) * radius * taper1)))
    for i in range(sides):
        j = (i + 1) % sides
        bm.faces.new([ring0[i], ring0[j], ring1[j], ring1[i]])
    bm.faces.new(list(reversed(ring0)))
    bm.faces.new(ring1)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(material(color))
    col.objects.link(obj)
    return obj


def cone(col, name, color, radius, z0, z1, sides=6, x=0, y=0):
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    ring = [bm.verts.new((x + math.cos(2 * math.pi * i / sides) * radius, y + math.sin(2 * math.pi * i / sides) * radius, z0)) for i in range(sides)]
    tip = bm.verts.new((x, y, z1))
    for i in range(sides):
        bm.faces.new([ring[i], ring[(i + 1) % sides], tip])
    bm.faces.new(list(reversed(ring)))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    obj.data.materials.append(material(color))
    col.objects.link(obj)
    return obj


# ---------- the models ----------

def airliner(name, length, span, radius, tail_color, engines):
    """A jet: fuselage, nose and tail cones, swept wings, tailplane, fin and engines. Nose toward +Y."""
    col = collection(name)
    half = length / 2
    tube(col, name + '_body', 'white', radius, -half * 0.75, half * 0.8)
    tube(col, name + '_nose', 'white', radius, half * 0.8, half, taper1=0.25)
    tube(col, name + '_tailcone', 'white', radius, -half, -half * 0.75, taper0=0.3, z=radius * 0.15)
    tube(col, name + '_windows', 'glass', radius * 0.6, half * 0.86, half * 0.93, z=radius * 0.55, taper0=0.9, taper1=0.6)
    root = radius * 0.9
    for s in (1, -1):
        flat_wing(col, name + '_wing' + str(s), 'grey', -half * 0.15, half * 0.15, -half * 0.45, -half * 0.33, root, span / 2, -radius * 0.4, radius * 0.18, s)
        flat_wing(col, name + '_stab' + str(s), 'grey', -half * 0.98, -half * 0.8, -half * 1.0, -half * 0.92, radius * 0.5, span * 0.18, radius * 0.2, radius * 0.1, s)
    # The fin, in the airline's colour.
    prism(col, name + '_fin', tail_color,
          [(-0.15, -half * 0.98, radius * 0.6), (-0.15, -half * 0.65, radius * 0.6), (-0.15, -half * 0.85, radius * 3.2), (-0.15, -half * 1.02, radius * 3.2)],
          [(0.15, -half * 0.98, radius * 0.6), (0.15, -half * 0.65, radius * 0.6), (0.15, -half * 0.85, radius * 3.2), (0.15, -half * 1.02, radius * 3.2)])
    for i, ex in enumerate(engines):
        for s in (1, -1):
            tube(col, name + '_eng%d%d' % (i, s), 'dark', radius * 0.38, -half * 0.05 - ex * 0.15, half * 0.2 - ex * 0.15, z=-radius * 0.85)
            obj = col.objects[name + '_eng%d%d' % (i, s)]
            obj.location.x = s * ex
    return col


def light_plane():
    col = collection('plane_light')
    tube(col, 'light_body', 'white', 0.75, -3.5, 2.2, sides=6)
    tube(col, 'light_nose', 'red', 0.75, 2.2, 3.2, sides=6, taper1=0.4)
    tube(col, 'light_tail', 'white', 0.75, -4.2, -3.5, sides=6, taper0=0.3)
    box(col, 'light_cabin', 'glass', -0.6, 0.6, 0.0, 1.6, 0.5, 1.2)
    for s in (1, -1):
        flat_wing(col, 'light_wing' + str(s), 'white', -0.3, 1.2, -0.2, 1.0, 0.6, 5.5, 1.1, 0.15, s)
        flat_wing(col, 'light_stripe' + str(s), 'red', 0.9, 1.2, 0.8, 1.0, 0.6, 5.5, 1.26, 0.02, s)
        flat_wing(col, 'light_stab' + str(s), 'white', -4.2, -3.4, -4.2, -3.6, 0.3, 1.9, 0.2, 0.1, s)
    prism(col, 'light_fin', 'red',
          [(-0.08, -4.2, 0.4), (-0.08, -3.2, 0.4), (-0.08, -3.9, 1.9), (-0.08, -4.3, 1.9)],
          [(0.08, -4.2, 0.4), (0.08, -3.2, 0.4), (0.08, -3.9, 1.9), (0.08, -4.3, 1.9)])
    box(col, 'light_prop', 'dark', -1.0, 1.0, 3.2, 3.3, -0.1, 0.1)
    return col


def tower():
    col = collection('tower')
    box(col, 'tower_shaft', 'concrete', -3, 3, -3, 3, 0, 32)
    box(col, 'tower_cab', 'glass', -6, 6, -6, 6, 32, 38)
    box(col, 'tower_roof', 'dark', -7, 7, -7, 7, 38, 39.5)
    box(col, 'tower_mast', 'red', -0.3, 0.3, -0.3, 0.3, 39.5, 46)
    return col


def hangar():
    col = collection('hangar')
    box(col, 'hangar_walls', 'grey', -30, 30, -25, 25, 0, 10)
    # A gable roof as a prism.
    prism(col, 'hangar_roof', 'roof',
          [(-31, -26, 10), (31, -26, 10), (31, -26, 10.01), (0, -26, 18)],
          [(-31, 26, 10), (31, 26, 10), (31, 26, 10.01), (0, 26, 18)])
    box(col, 'hangar_door', 'dark', -24, 24, 24.9, 25.2, 0, 9)
    return col


def tree():
    col = collection('tree')
    box(col, 'tree_trunk', 'trunk', -0.6, 0.6, -0.6, 0.6, 0, 3)
    cone(col, 'tree_low', 'leaf', 4.5, 2.5, 9)
    cone(col, 'tree_high', 'leaf2', 3.2, 6, 13)
    return col


def windsock():
    col = collection('windsock')
    box(col, 'sock_pole', 'white', -0.15, 0.15, -0.15, 0.15, 0, 7)
    tube(col, 'sock_a', 'orange', 0.7, 0, 1.6, sides=6, z=6.5, taper1=0.85)
    tube(col, 'sock_b', 'white', 0.6, 1.6, 3.0, sides=6, z=6.5, taper0=1.0, taper1=0.8)
    for o in col.objects:
        if o.name.startswith('sock_') and o.name != 'sock_pole':
            o.rotation_euler = (0, 0, -math.pi / 2)
            o.location.x = 0.15
    return col


def build():
    for c in list(bpy.data.collections):
        bpy.data.collections.remove(c)
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o)
    light_plane()
    airliner('plane_medium', 38, 34, 2.0, 'orange', [6.5])
    airliner('plane_heavy', 68, 62, 3.2, 'teal', [10, 20])
    tower()
    hangar()
    tree()
    windsock()


# ---------- export ----------

def export():
    os.makedirs(MODELS, exist_ok=True)
    depsgraph = bpy.context.evaluated_depsgraph_get()
    for col in bpy.data.collections:
        if col.name == 'cockpit':
            continue
        positions, colors = [], []
        for obj in col.all_objects:
            if obj.type != 'MESH':
                continue
            ev = obj.evaluated_get(depsgraph)
            mesh = ev.to_mesh()
            bm = bmesh.new()
            bm.from_mesh(mesh)
            bmesh.ops.triangulate(bm, faces=bm.faces)
            m = obj.matrix_world
            for f in bm.faces:
                mat = obj.material_slots[f.material_index].material if obj.material_slots else None
                c = mat.diffuse_color if mat else (1, 0, 1, 1)
                for v in f.verts:
                    p = m @ v.co
                    positions += [round(p.x, 3), round(p.y, 3), round(p.z, 3)]
                    colors += [round(c[0], 3), round(c[1], 3), round(c[2], 3)]
            bm.free()
            ev.to_mesh_clear()
        with open(os.path.join(MODELS, col.name + '.json'), 'w') as fh:
            json.dump({'name': col.name, 'positions': positions, 'colors': colors}, fh, separators=(',', ':'))
        print('exported', col.name, len(positions) // 9, 'triangles')


# ---------- the cockpit window frame ----------

def cockpit_frame():
    """Renders the frame around the windshield (glare shield, pillars, roof edge) with the windows
    left transparent, small enough that scaling it up gives chunky pixels."""
    col = collection('cockpit')
    # Seen from a camera at the origin looking along +Y. The window opening is left empty.
    box(col, 'ck_glare', 'panel', -6, 6, 2.0, 4.0, -3.0, -1.35)       # glare shield along the bottom
    box(col, 'ck_lip', 'frame', -6, 6, 2.0, 2.4, -1.45, -1.2)         # its rounded front lip
    box(col, 'ck_roof', 'frame', -6, 6, 2.0, 4.0, 1.45, 3.0)          # roof edge along the top
    for s in (1, -1):
        # Side pillars lean in toward the top.
        prism(col, 'ck_pillar' + str(s), 'frame',
              [(s * 2.15, 2.0, -1.4), (s * 2.6, 2.0, -1.4), (s * 2.3, 2.0, 1.5), (s * 1.85, 2.0, 1.5)],
              [(s * 2.15, 2.3, -1.4), (s * 2.6, 2.3, -1.4), (s * 2.3, 2.3, 1.5), (s * 1.85, 2.3, 1.5)])
        box(col, 'ck_side' + str(s), 'panel', s * 2.55, s * 6, 2.0, 4.0, -3, 3) if s > 0 else box(col, 'ck_side' + str(s), 'panel', -6, -2.55, 2.0, 4.0, -3, 3)
    # No centre post: it would hide the runway straight ahead.
    # A compass and two screws on the glare shield, for a bit of life.
    box(col, 'ck_compass', 'dark', -0.25, 0.25, 2.05, 2.3, -1.25, -1.0)
    scene = bpy.context.scene
    cam_data = bpy.data.cameras.new('ck_cam')
    cam_data.lens = 18
    cam = bpy.data.objects.new('ck_cam', cam_data)
    cam.rotation_euler = (math.pi / 2, 0, 0)
    col.objects.link(cam)
    scene.camera = cam
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'MATERIAL'
    scene.display.shading.show_cavity = True
    scene.render.film_transparent = True
    scene.render.resolution_x = 320
    scene.render.resolution_y = 128
    scene.render.resolution_percentage = 100
    scene.render.filter_size = 0.0  # hard edges: no anti-aliasing, for the pixel look
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    scene.render.filepath = os.path.join(ASSETS, 'cockpit-frame.png')
    # Hide everything else while rendering the frame.
    for c in bpy.data.collections:
        if c.name != 'cockpit':
            c.hide_render = True
    bpy.ops.render.render(write_still=True)
    for c in bpy.data.collections:
        c.hide_render = False
    print('rendered cockpit-frame.png')


if not EXPORT_ONLY:
    build()
export()
if not EXPORT_ONLY:
    cockpit_frame()
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(HERE, 'models.blend'))
    print('saved art/models.blend')
