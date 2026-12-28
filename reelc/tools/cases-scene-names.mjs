// Scope names the 3D state lives in (compile.js keeps __scene and __node in the scope): expressions see them.
const R = body => `<reel title="t">\n${body}\n</reel>`;
export const SCENE_NAME_CASES = [
  { name: 'scene names: outside any element', src: R('{__node}') },
  { name: 'scene names: in a plain element', src: R('<p>{__node}|{__scene}</p>') },
  { name: 'scene names: in a scene', src: R('<scene alt="x">{__scene}|{__node}<p>{__node}</p></scene>') },
  { name: 'scene names: in a mesh', src: R('<scene alt="x"><mesh shape="{__node}"><key at="0" pos="{__node}" /></mesh></scene>') },
  { name: 'scene names: in a beat', src: R('<scene alt="x"><beat at="0">{__node}</beat>{__node}</scene>') },
  { name: 'scene names: in an each', src: R('<scene alt="x"><each in="[1]" as="i"><mesh shape="box" pos="{__node} 0 0" /></each></scene>') },
  { name: 'scene names: null renders empty', src: R('<beat at="0">[{__node}]</beat>') },
  { name: 'scene names: a component', src: R('<component name="c"><p>{__scene}</p></component><scene alt="x"><c /></scene><c />') },
];
