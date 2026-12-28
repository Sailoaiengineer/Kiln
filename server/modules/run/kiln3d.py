"""kiln3d: build a Kiln 3D model in Python with the standard library only.

    import kiln3d as k
    s = k.Scene()
    s.add(k.Mesh('sphere', material='gloss', color='#F97316', pos=(0, 1, 0), size=0.8))
    s.add(k.custom(vertices, faces, material='metal'))
    s.export()

Nodes use Reel's shape, material and attribute names. export() prints one line, "@@kiln3d " followed by the JSON
node specs, which Kiln turns into the model. Vectors are "x y z" strings; a number means all three.
"""
import json

MARK = '@@kiln3d '
VECTORS = ('pos', 'rot', 'scale', 'spin', 'target')


def _num(v):
    f = float(v)
    return str(int(f)) if f.is_integer() else repr(round(f, 6))


def _text(key, v):
    if key in VECTORS:
        return ' '.join([_num(v)] * 3) if isinstance(v, (int, float)) else ' '.join(_num(c) for c in v)
    if isinstance(v, (list, tuple, dict)):
        return json.dumps(v)  # points and faces of a custom mesh are JSON arrays
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, (int, float)):
        return _num(v)
    return str(v)


class Node(dict):
    def __init__(self, kind, **attrs):
        super().__init__(node=kind)
        for key, v in attrs.items():
            if v is not None:
                self[key.rstrip('_')] = _text(key.rstrip('_'), v)  # float_ is the attribute float

    def add(self, *children):
        self.setdefault('children', []).extend(children)
        return self


class Group(Node):
    def __init__(self, **attrs):
        super().__init__('group', **attrs)


class Mesh(Node):
    def __init__(self, shape, **attrs):
        super().__init__('mesh', shape=shape, **attrs)


def custom(vertices, faces, **attrs):
    """A mesh from vertices [[x, y, z], ...] and faces [[a, b, c], ...] (indices into vertices)."""
    return Mesh('custom', points=[[float(c) for c in v] for v in vertices], faces=[[int(i) for i in f] for f in faces], **attrs)


def lathe(profile, **attrs):
    """A surface of revolution around y from a profile [(x, y), ...]."""
    return Mesh('lathe', points=', '.join(f'{_num(x)} {_num(y)}' for x, y in profile), **attrs)


def extrude(outline, depth=1, **attrs):
    """A 2D outline [(x, y), ...] pushed out by depth along z."""
    return Mesh('extrude', points=', '.join(f'{_num(x)} {_num(y)}' for x, y in outline), size=depth, **attrs)


class Scene(list):
    def add(self, *nodes):
        self.extend(nodes)
        return self

    def export(self):
        print(MARK + json.dumps(list(self)))


def export(nodes):
    Scene(nodes).export()
