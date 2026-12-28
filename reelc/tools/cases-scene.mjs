// Scene pages (the lang worktree's test/fixtures/scene/cases.json sources), for the parity harness.
export const SCENE_CASES = [
 {
  "name": "scene-minimal",
  "src": "<reel title=\"Scene\">\n<scene alt=\"A vase on a table\">\n  <mesh shape=\"vase\" material=\"ceramic\" />\n</scene>\n</reel>\n"
 },
 {
  "name": "scene-empty",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Empty picture\"></scene>\n</reel>\n"
 },
 {
  "name": "scene-pinned-length",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Turning vase\" pin length=\"120%\">\n  <mesh shape=\"vase\" />\n</scene>\n</reel>\n"
 },
 {
  "name": "scene-pinned-default-length",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Vase\" pin><mesh shape=\"vase\" /></scene>\n</reel>\n"
 },
 {
  "name": "scene-id-class-height",
  "src": "<reel title=\"Scene\">\n<scene id=\"hero\" class=\"dark wide\" alt=\"A chair\" height=\"80svh\"><mesh shape=\"blob\" /></scene>\n</reel>\n"
 },
 {
  "name": "scene-env-bg-fog",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Dunes\" env=\"sunset\" bg=\"none\" fog=\"0.3\"><mesh shape=\"terrain\" material=\"matte\" /></scene>\n</reel>\n"
 },
 {
  "name": "scene-camera-path",
  "src": "<reel title=\"Scene\">\n<scene alt=\"A road\" pin camera=\"0 2 12, 0 3 2, 0 2 -8\" target=\"0 1 -2, 0 1 -6, 0 1 -12\" fov=\"40\"></scene>\n</reel>\n"
 },
 {
  "name": "scene-quality-dof-exposure-bloom",
  "src": "<reel title=\"Scene\">\n<scene alt=\"A lamp\" quality=\"low\" dof=\"0.2\" exposure=\"1.1\" bloom=\"0.6\"><lamp type=\"key\" /></scene>\n</reel>\n"
 },
 {
  "name": "scene-orbit-drift",
  "src": "<reel title=\"Scene\">\n<scene alt=\"A ring\" orbit=\"4\" drift=\"0.4\"><mesh shape=\"torus\" material=\"gold\" /></scene>\n</reel>\n"
 },
 {
  "name": "scene-snap-attribute",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Stop here\" pin snap=\"0 0.5 1\"></scene>\n</reel>\n"
 },
 {
  "name": "scene-snap-child",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Stop here\" pin><snap points=\"0 1\" /><mesh shape=\"sphere\" /></scene>\n</reel>\n"
 },
 {
  "name": "scene-scrub-out",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Hand-off\" pin scrub=\"1.5\" out=\"fade\"></scene>\n</reel>\n"
 },
 {
  "name": "scene-data-attributes",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Data\" data-mood=\"calm\" data-x=\"1\"><mesh shape=\"sphere\" /></scene>\n</reel>\n"
 },
 {
  "name": "scene-escapes",
  "src": "<reel title=\"Scene\">\n<scene alt=\"A &quot;best&quot; <chair> & table\" class=\"a&quot;b\"><mesh shape=\"box\" name=\"x &amp; y\" /></scene>\n</reel>\n"
 },
 {
  "name": "scene-expressions",
  "src": "<reel title=\"Scene\">\n<let name=\"n\" value=\"{3}\" /><scene alt=\"{n} vases\" camera=\"0 1 {n + 2}\"><mesh shape=\"vase\" pos=\"{n} 0 0\" /></scene>\n</reel>\n"
 },
 {
  "name": "scene-overlay-motion-split",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Words\" pin><h1 split=\"words\" from=\"opacity:0\" to=\"opacity:1\" at=\"0.1\">Hello there</h1><p from=\"y:40\" to=\"y:0\" at=\"0.4\">Copy</p></scene>\n</reel>\n"
 },
 {
  "name": "scene-beat-overlay",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Beats\" pin><beat at=\"0\" pos=\"bottom-left\"><h2>Title</h2></beat><beat at=\"0.6\" pos=\"right\"><p>Second</p></beat></scene>\n</reel>\n"
 },
 {
  "name": "mesh-all-attributes",
  "src": "<reel title=\"Scene\">\n<scene alt=\"All mesh attributes\"><mesh shape=\"rounded-box\" material=\"glass\" color=\"#88aaff\" pos=\"0 1 0\" rot=\"10 20 30\" scale=\"1.2\" size=\"2 1 2\" detail=\"4\" seed=\"7\" opacity=\"0.8\" rough=\"0.2\" metal=\"0\" glow=\"0.5\" spin=\"0 8 0\" float=\"0.3\" count=\"3\" vary=\"0.1\" name=\"pane\" /></scene>\n</reel>\n"
 },
 {
  "name": "mesh-scatter-sphere",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Pearls\"><mesh shape=\"sphere\" material=\"pearl\" scale=\"0.2\" scatter=\"sphere 40\" vary=\"0.3\" /></scene>\n</reel>\n"
 },
 {
  "name": "mesh-scatter-box",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Blocks\"><mesh shape=\"box\" scatter=\"box 4 2 4\" /></scene>\n</reel>\n"
 },
 {
  "name": "mesh-lathe-points",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Vase profile\"><mesh shape=\"lathe\" material=\"ceramic\" points=\"0 0, 0.6 0.1, 0.8 1, 0.5 2, 0.3 2.2\" /></scene>\n</reel>\n"
 },
 {
  "name": "mesh-tube-points",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Pipe\"><mesh shape=\"tube\" material=\"copper\" points=\"0 0 0, 1 0 0, 1 1 0\" /></scene>\n</reel>\n"
 },
 {
  "name": "mesh-custom-points-faces",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Triangle\"><mesh shape=\"custom\" material=\"wire\" points=\"[[0,0,0],[1,0,0],[0,1,0]]\" faces=\"[[0,1,2]]\" /></scene>\n</reel>\n"
 },
 {
  "name": "mesh-children-keys",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Turning cube\"><mesh shape=\"box\" material=\"metal\" pos=\"0 1 0\"><key at=\"0\" rot=\"0 0 0\" /><key at=\"1\" rot=\"0 360 0\" /></mesh></scene>\n</reel>\n"
 },
 {
  "name": "group-with-meshes",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Pair\"><group pos=\"0 0 0\" rot=\"0 45 0\" scale=\"1\" spin=\"0 4 0\" float=\"0.2\" name=\"pair\"><mesh shape=\"sphere\" pos=\"-1 0 0\" /><mesh shape=\"sphere\" pos=\"1 0 0\" /></group></scene>\n</reel>\n"
 },
 {
  "name": "lamp-types",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Lights\"><lamp type=\"key\" pos=\"3 5 4\" power=\"2\" /><lamp type=\"fill\" pos=\"-4 2 3\" power=\"0.6\" color=\"#dfe9ff\" /><lamp type=\"rim\" pos=\"-2 4 -4\" power=\"1.4\" /></scene>\n</reel>\n"
 },
 {
  "name": "lamp-area-spot",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Area\"><lamp type=\"area\" pos=\"0 4 0\" size=\"2 3\" shadow=\"soft\" /><lamp type=\"spot\" pos=\"4 4 0\" target=\"0 0 0\" /></scene>\n</reel>\n"
 },
 {
  "name": "particles-dust",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Dust\"><particles type=\"dust\" count=\"60\" area=\"6 4 6\" color=\"#ffffff\" /></scene>\n</reel>\n"
 },
 {
  "name": "particles-embers-speed",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Embers\"><particles type=\"embers\" count=\"40\" size=\"0.05\" speed=\"0.2\" /></scene>\n</reel>\n"
 },
 {
  "name": "ground-mirror",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Floor\"><ground type=\"mirror\" color=\"#111111\" y=\"-0.2\" size=\"30\" rough=\"0.1\" /></scene>\n</reel>\n"
 },
 {
  "name": "ground-default",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Floor\"><ground /></scene>\n</reel>\n"
 },
 {
  "name": "key-camera-in-scene",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Camera\" pin><key at=\"0\" pos=\"0 1 6\" target=\"0 1 0\" fov=\"35\" /><key at=\"1\" pos=\"3 2 2\" target=\"0 1 0\" /></scene>\n</reel>\n"
 },
 {
  "name": "key-ease-opacity",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Fade\" pin><mesh shape=\"sphere\"><key at=\"0.2\" opacity=\"0\" ease=\"power2.out\" /><key at=\"0.8\" opacity=\"1\" /></mesh></scene>\n</reel>\n"
 },
 {
  "name": "key-in-group-and-lamp",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Moves\"><group><key at=\"0\" pos=\"0 0 0\" /></group><lamp><key at=\"0.5\" power=\"3\" /></lamp></scene>\n</reel>\n"
 },
 {
  "name": "nodes-in-each",
  "src": "<reel title=\"Scene\">\n<data src=\"colours.json\" as=\"colours\" />\n<scene alt=\"Colours\"><each in=\"colours\" as=\"c\" index=\"i\"><mesh shape=\"sphere\" color=\"{c.hex}\" pos=\"{i * 1.5} 1 0\" /></each></scene>\n</reel>\n",
  "files": {
   "colours.json": "[{\"hex\": \"#c9a227\"}, {\"hex\": \"#7a8b99\"}, {\"hex\": \"#e9e4d8\"}]\n"
  }
 },
 {
  "name": "nodes-in-if-else",
  "src": "<reel title=\"Scene\">\n<let name=\"fancy\" value=\"{true}\" /><scene alt=\"Choice\"><if test=\"fancy\"><mesh shape=\"gem\" /></if><else><mesh shape=\"box\" /></else></scene>\n</reel>\n"
 },
 {
  "name": "nodes-in-when",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Responsive\"><when desktop><particles type=\"dust\" count=\"120\" /></when><when phone><particles type=\"dust\" count=\"30\" /></when></scene>\n</reel>\n"
 },
 {
  "name": "nodes-in-component-slot",
  "src": "<reel title=\"Scene\">\n<component name=\"orb\" props=\"x\"><mesh shape=\"sphere\" pos=\"{x} 1 0\"><slot /></mesh></component><scene alt=\"Orbs\"><orb x=\"2\"><key at=\"0\" /></orb><orb x=\"3\" /></scene>\n</reel>\n"
 },
 {
  "name": "nodes-in-beat",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Beat with a model\" pin><beat at=\"0\"><mesh shape=\"box\" /></beat></scene>\n</reel>\n"
 },
 {
  "name": "modeler-line-object",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Chair\" pin>\nimport from modeler (Chair Shop) (chair)\n</scene>\n</reel>\n"
 },
 {
  "name": "modeler-line-no-object",
  "src": "<reel title=\"Scene\">\nimport from modeler (Chair Shop)\n</reel>\n"
 },
 {
  "name": "modeler-line-bare-and-quoted",
  "src": "<reel title=\"Scene\">\nimport from modeler \"Chair Shop\" chair\nimport from modeler Lamp \"desk lamp\"\n</reel>\n"
 },
 {
  "name": "modeler-line-indented-crlf",
  "src": "<reel title=\"Scene\">\r\n<scene alt=\"Lamp\">\r\n    import from modeler (Lamps) (desk)\r\n</scene>\r\n</reel>\r\n"
 },
 {
  "name": "modeler-line-inside-script-untouched",
  "src": "<reel title=\"Scene\">\n<script>\nimport from modeler (X)\n</script>\n</reel>\n"
 },
 {
  "name": "modeler-line-inside-pre-untouched",
  "src": "<reel title=\"Scene\">\n<pre>\nimport from modeler (X)\n</pre>\n</reel>\n"
 },
 {
  "name": "modeler-line-in-comment-untouched",
  "src": "<reel title=\"Scene\">\n<!--\nimport from modeler (X)\n-->\n<p>after</p>\n</reel>\n"
 },
 {
  "name": "modeler-line-mid-sentence-untouched",
  "src": "<reel title=\"Scene\">\n<p>We import from modeler (Chair) today.</p>\n</reel>\n"
 },
 {
  "name": "modeler-tag-node-in-scene",
  "src": "<reel title=\"Scene\">\n<scene alt=\"The chair, turning\" pin>\n  <import from=\"modeler\" project=\"Chair Shop\" object=\"chair\" pos=\"0 0 0\" spin=\"0 6 0\" name=\"chair\"><key at=\"0\" rot=\"0 0 0\" /><key at=\"1\" rot=\"0 360 0\" /></import>\n  <ground />\n</scene>\n</reel>\n"
 },
 {
  "name": "modeler-tag-model-outside",
  "src": "<reel title=\"Scene\">\n<import from=\"modeler\" project=\"Chair Shop\" object=\"chair\" />\n</reel>\n"
 },
 {
  "name": "modeler-tag-escapes-project",
  "src": "<reel title=\"Scene\">\n<scene alt=\"Odd name\"><import from=\"modeler\" project=\"A &quot;B&quot; &amp; C\" /></scene>\n</reel>\n"
 },
 {
  "name": "text-only-h1-and-section",
  "src": "<reel title=\"Scene\">\n<section><h1>Plain page text</h1></section>\n</reel>\n"
 },
 {
  "name": "template-scene-product",
  "src": "<reel title=\"[Product name]\"\n      description=\"[One sentence: what it is and who it is for.]\"\n      bg=\"#0c0b0a\" ink=\"#f3efe7\" dim=\"#9b968b\" accent=\"#d9b77a\"\n      fonts=\"https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,300..500&family=Inter:wght@400;500&display=swap\">\n\n  <nav brand=\"[Brand]\" mark=\"[Mark]\" href=\"#top\">\n    <a href=\"#top\">Overview</a>\n    <a href=\"#buy\">Buy</a>\n  </nav>\n\n  <scene id=\"top\" alt=\"[What the product looks like, in one sentence]\"\n         env=\"studio\" pin length=\"220\" fov=\"32\" dof=\"0.12\" quality=\"high\"\n         camera=\"0 1.1 6\" target=\"0 0.9 0\">\n    <lamp type=\"key\" pos=\"3 5 4\" power=\"2\" />\n    <lamp type=\"rim\" pos=\"-4 3 -3\" color=\"#cfe0ff\" power=\"1.4\" />\n    <ground type=\"shadow\" />\n    <mesh shape=\"vase\" material=\"ceramic\" color=\"#efe9de\" pos=\"0 0.9 0\" scale=\"1.1\">\n      <key at=\"0\" rot=\"0 0 0\" />\n      <key at=\"1\" rot=\"0 200 0\" />\n    </mesh>\n    <particles type=\"dust\" count=\"50\" area=\"6 4 6\" />\n    <key at=\"0\" pos=\"0 1.1 6\" target=\"0 0.9 0\" />\n    <key at=\"0.5\" pos=\"2.6 1.4 3.6\" target=\"0 0.9 0\" />\n    <key at=\"1\" pos=\"0.4 0.8 2.6\" target=\"0 0.9 0\" />\n\n    <beat at=\"0\" pos=\"bottom-left\">\n      <p class=\"eyebrow\">[Line · year]</p>\n      <h1>[Product name]</h1>\n    </beat>\n    <beat at=\"0.5\" pos=\"right\">\n      <p class=\"big\">[The one thing it does better.]</p>\n    </beat>\n    <beat at=\"0.85\" pos=\"bottom-left\">\n      <p>[Price, or where to get it.]</p>\n    </beat>\n  </scene>\n\n  <end id=\"buy\">\n    <light>[Product name]</light>\n    <cta href=\"https://example.com\">[See it in a shop]</cta>\n  </end>\n</reel>\n"
 },
 {
  "name": "template-scene-landscape",
  "src": "<reel title=\"[Place or project name]\"\n      description=\"[One sentence: what this place or project is.]\"\n      bg=\"#0d1116\" ink=\"#eef1f4\" dim=\"#97a0aa\" accent=\"#e8a86b\"\n      fonts=\"https://fonts.googleapis.com/css2?family=Newsreader:opsz,wght@6..72,300..500&family=Inter:wght@400;500&display=swap\">\n\n  <nav brand=\"[Brand]\" href=\"#top\">\n    <a href=\"#top\">Start</a>\n    <a href=\"#end\">Contact</a>\n  </nav>\n\n  <scene id=\"top\" alt=\"[What the landscape looks like at this time of day, in one sentence]\"\n         env=\"sunset\" pin length=\"300\" fog=\"0.35\" exposure=\"1.05\" quality=\"high\"\n         camera=\"0 6 14, 0 4 4, 0 2.5 -2\" target=\"0 1 -4, 0 1 -8, 0 1 -12\">\n    <lamp type=\"key\" pos=\"-6 5 -4\" color=\"#ffd4a0\" power=\"2.4\" />\n    <lamp type=\"fill\" pos=\"6 3 4\" color=\"#a9c4ff\" power=\"0.6\" />\n    <ground type=\"water\" y=\"-0.4\" size=\"60\" />\n    <mesh shape=\"terrain\" material=\"matte\" color=\"#8c7f72\" pos=\"0 -1 -6\" scale=\"10\" seed=\"7\" />\n    <mesh shape=\"rock\" material=\"concrete\" color=\"#b8aa9a\" pos=\"-2 0 -2\" scale=\"0.8\" />\n    <particles type=\"embers\" count=\"40\" area=\"14 5 14\" speed=\"0.2\" />\n\n    <beat at=\"0\" pos=\"bottom-left\">\n      <p class=\"eyebrow\">[Place · year]</p>\n      <h1>[Place or project name]</h1>\n    </beat>\n    <beat at=\"0.5\" pos=\"right\">\n      <p class=\"big\">[What you notice when you stand here.]</p>\n    </beat>\n    <beat at=\"0.9\" pos=\"bottom-left\">\n      <p>[What happens next.]</p>\n    </beat>\n  </scene>\n\n  <end id=\"end\">\n    <light>[Place or project name]</light>\n    <cta href=\"https://example.com\">[Get in touch]</cta>\n  </end>\n</reel>\n"
 },
 {
  "name": "error-mesh-outside-scene",
  "src": "<reel title=\"Scene\">\n<mesh shape=\"box\" />\n</reel>\n"
 },
 {
  "name": "error-group-outside-scene",
  "src": "<reel title=\"Scene\">\n<group><p>x</p></group>\n</reel>\n"
 },
 {
  "name": "error-key-outside-node",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\"><beat at=\"0\"><key at=\"0\" /></beat></scene>\n</reel>\n"
 },
 {
  "name": "error-key-top-level",
  "src": "<reel title=\"Scene\">\n<key at=\"0\" />\n</reel>\n"
 },
 {
  "name": "error-key-needs-at",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\"><mesh shape=\"box\"><key /></mesh></scene>\n</reel>\n"
 },
 {
  "name": "error-scene-needs-alt",
  "src": "<reel title=\"Scene\">\n<scene pin><mesh shape=\"box\" /></scene>\n</reel>\n"
 },
 {
  "name": "error-scene-nested",
  "src": "<reel title=\"Scene\">\n<scene alt=\"a\"><scene alt=\"b\" /></scene>\n</reel>\n"
 },
 {
  "name": "error-shape-unknown",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\"><mesh shape=\"blobby\" /></scene>\n</reel>\n"
 },
 {
  "name": "error-material-unknown",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\"><mesh material=\"shiny\" /></scene>\n</reel>\n"
 },
 {
  "name": "error-vector-two-numbers",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\"><mesh shape=\"box\" pos=\"1 2\" /></scene>\n</reel>\n"
 },
 {
  "name": "error-unit-range",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\"><mesh shape=\"box\" float=\"1.5\" /></scene>\n</reel>\n"
 },
 {
  "name": "error-points-missing-lathe",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\"><mesh shape=\"lathe\" /></scene>\n</reel>\n"
 },
 {
  "name": "error-faces-out-of-range",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\"><mesh shape=\"custom\" points=\"[[0,0,0],[1,0,0]]\" faces=\"[[0,1,5]]\" /></scene>\n</reel>\n"
 },
 {
  "name": "error-height-not-css",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\" height=\"100\"><mesh shape=\"box\" /></scene>\n</reel>\n"
 },
 {
  "name": "error-modeler-no-project",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\">\nimport from modeler\n</scene>\n</reel>\n"
 },
 {
  "name": "error-modeler-bad-grammar",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\">\nimport from modeler (Chair Shop) and more words\n</scene>\n</reel>\n"
 },
 {
  "name": "error-modeler-tag-no-project",
  "src": "<reel title=\"Scene\">\n<scene alt=\"x\"><import from=\"modeler\" object=\"chair\" /></scene>\n</reel>\n"
 },
 {
  "name": "error-modeler-unknown-source",
  "src": "<reel title=\"Scene\">\n<import from=\"sketchfab\" project=\"x\" />\n</reel>\n"
 }
];
