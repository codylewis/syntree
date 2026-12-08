// Tests for js/syntree.js. Run them with `node --test` from the top folder.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// syntree.js is a browser script that defines globals, so it runs here in a sandbox. Laying out a
// tree only needs a canvas to measure text, so a stand-in gives every character the same width.
const char_width = 7;
const fake_ctx = {
	font: "",
	measureText: (text) => ({ width: String(text).length * char_width }),
};
const sandbox = {
	document: { createElement: () => ({ getContext: () => fake_ctx }) },
	window: { devicePixelRatio: 1 },
};
vm.createContext(sandbox);
const code = fs.readFileSync(path.join(__dirname, "..", "js", "syntree.js"), "utf8");
vm.runInContext(code.replace(/^﻿/, ""), sandbox);
const s = sandbox;

// Parses a tree the way go() does, with siblings linked and problems marked.
function tree(str) {
	const root = s.parse(s.hide_features(str));
	root.set_siblings(null);
	root.check_triangle();
	root.mark_problems();
	return root;
}

function find(node, value) {
	if (node.value == value) return node;
	for (const child of node.children) {
		const res = find(child, value);
		if (res) return res;
	}
	return null;
}

// Draws a tree as SVG with the app's default settings.
function svg(str, term_lines) {
	// Some of the layout reads this from a global the page sets.
	s.vert_space = 50;
	return s.go(str, 12, "12pt serif", "12pt serif", 50, 20, false, !!term_lines, true, true);
}

function svg_height(out) {
	return Number(/^<svg [^>]*height="([\d.]+)"/.exec(out)[1]);
}

// The movement lines in an SVG: where each one starts and ends, how low it dips, and the x it
// bends down at.
function movement_curves(out) {
	const curves = [];
	const n = "([\\d.-]+)";
	const re = new RegExp(`<path d="M${n} ${n}Q${n} ${n} ${n} ${n}Q${n} ${n} ${n} ${n}"`, "g");
	let m;
	while ((m = re.exec(out)))
		curves.push({
			x1: Number(m[1]),
			y1: Number(m[2]),
			side: Number(m[3]),
			x2: Number(m[9]),
			bottom: Number(m[4]),
		});
	return curves;
}

test("parse reads labels, text and children", () => {
	const root = tree("[S [NP Alice] [VP sleeps]]");
	assert.equal(root.value, "S");
	assert.equal(root.children.length, 2);
	assert.equal(root.children[0].value, "NP");
	assert.equal(root.children[0].children[0].value, "Alice");
	assert.equal(root.children[1].children[0].value, "sleeps");
});

test("parse joins the words of a text node with single spaces", () => {
	const root = tree("[NP the\n   big\tdog  barks]");
	assert.equal(root.children[0].value, "the big dog barks");
});

test("parse reads indices and movement labels in either order", () => {
	for (const str of ["[NP_i.a John]", "[NP.a_i John]"]) {
		const root = tree(str);
		assert.equal(root.value, "NP", str);
		assert.equal(root.index, "i", str);
		assert.equal(root.label, "a", str);
	}
	assert.equal(tree("[DP_*i/j him]").index, "*i/j");
});

test("parse reads a movement tail and takes it out of the text", () => {
	const t = tree("[NP t <a>]").children[0];
	assert.equal(t.value, "t");
	assert.equal(t.tail, "a");
});

test("a <a> on its own among a phrase's children makes the phrase the tail", () => {
	const dp = tree("[DP [D' [D the] [NP dog]] <a>]");
	assert.equal(dp.tail, "a");
	assert.equal(dp.children.length, 1);
	assert.equal(dp.children[0].value, "D'");
});

test("^ draws a triangle over the text", () => {
	const root = tree("[S [NP^ the big dog] [VP sleeps]]");
	const np = root.children[0];
	assert.equal(np.value, "NP");
	assert.ok(np.starred);
	assert.ok(np.children[0].draw_triangle);
	assert.ok(!root.children[1].children[0].draw_triangle);
});

test("features are read in either order and drawn Q first", () => {
	const c = tree("[CP [C_[+finite, -Q] that]]").children[0];
	assert.equal(c.value, "C");
	assert.equal(c.features.Q, "-");
	assert.equal(c.features.finite, "+finite");
	assert.equal(c.index, "[-Q, +finite]");
});

test("features keep the case finite was typed in", () => {
	const c = tree("[CP [C_[-Q, +Finite] that]]").children[0];
	assert.equal(c.index, "[-Q, +Finite]");
});

test("features can have spaces and line breaks in them", () => {
	const c = tree("[CP [C_\n  [ +Q ,\n -finite ] that]]").children[0];
	assert.equal(c.index, "[+Q, -finite]");
	assert.equal(c.children[0].value, "that");
});

test("a feature comes before an index", () => {
	assert.equal(tree("[CP [C_[+Q]_i that]]").children[0].index, "[+Q],i");
});

test("is_embedded skips the C's own C' and CP", () => {
	assert.equal(s.is_embedded([]), false);
	assert.equal(s.is_embedded(["C'", "CP"]), false);
	assert.equal(s.is_embedded(["C'", "CP", "VP"]), true);
});

test("missing_features wants Q always and finite only when embedded", () => {
	assert.deepEqual({ ...s.missing_features(null, false) }, { Q: true, finite: false });
	assert.deepEqual({ ...s.missing_features({ Q: "+" }, false) }, { Q: false, finite: false });
	assert.deepEqual({ ...s.missing_features({ Q: "+" }, true) }, { Q: false, finite: true });
});

test("vps_missing_voice wants a lower VP and a V_active or V_passive in a topmost VP", () => {
	const missing = (str) => [...s.vps_missing_voice(s.hide_draft_features(str))];
	assert.deepEqual(missing("[S [NP Alice] [VP [V' [V_active ∅] [VP [V' [V eat]]]]]]"), []);
	assert.deepEqual(missing("[VP [V' [V go] [VP [V' [V_passive.a been] [V eaten]]]]]"), []);
	assert.deepEqual(missing("[VP [V' [V_Active ∅] [VP sleep]]]"), []);
	// No lower VP, then no V_active or V_passive.
	assert.deepEqual(missing("[S [NP Alice] [VP [V' [V_active ∅] [DP it]]]]"), [14]);
	assert.deepEqual(missing("[VP [V' [V ∅] [VP [V eat]]]]"), [0]);
	// V_activeX isn't V_active, and a lower VP isn't checked on its own.
	assert.deepEqual(missing("[VP [V_activeX ∅] [VP [V_active eat]]]"), []);
	assert.deepEqual(missing("[VP [V_activeX ∅] [VP [V eat]]]"), [0]);
	// Each topmost VP is checked, and unclosed ones too.
	assert.deepEqual(missing("[S [VP [V_active ∅] [VP x]] [CP [C_[+Q] that] [VP [V y]"), [46]);
	assert.deepEqual(missing("[S [NP Alice]]"), []);
	// A VP in an embedded CP is checked on its own and doesn't count for the VP above it.
	assert.deepEqual(missing("[VP [V_active ∅] [CP [C that] [S [NP x] [VP [V y]]]]]"), [0, 40]);
	assert.deepEqual(missing("[VP [V say] [CP [C that] [S [NP x] [VP [V_active ∅] [VP [V y]]]]]]"), [0]);
	// A triangle has nothing inside it to check.
	assert.deepEqual(missing("[S [NP Alice] [VP^ eats the cake]]"), []);
	// A raising V or A head like seems or likely has no voice, so its VP is left alone.
	assert.deepEqual(missing("[VP [V' [V seems] [CP [C ∅] [TP [T to] [VP [V' [V_active ∅] [VP [V win]]]]]]]]"), []);
	assert.deepEqual(missing("[VP [V' [V is] [AP [A' [A likely] [CP [C ∅] [TP [T to] [VP [V' [V_active ∅] [VP [V win]]]]]]]]]]"), []);
	assert.deepEqual(missing("[VP [V' [V is <b>] [VP [V' [V believed]] [CP [C ∅] [TP [T to] [VP [V' [V_passive been] [VP [V seen]]]]]]]]]"), []);
	// Believed counts only with a form of be above it, so active believed that still needs voice.
	assert.deepEqual(missing("[VP [V' [V believed] [CP [C' [C that] [TP x]]]]]"), [0]);
	assert.deepEqual(missing("[VP [V' [V_active ∅] [VP [V' [V believed] [CP [C' [C that] [TP x]]]]]]]"), []);
	assert.deepEqual(missing("[VP [V' [V was] [VP [V' [V believed] [CP [C' [C ∅] [TP x]]]]]]]"), []);
	assert.deepEqual(missing("[VP [V' [V is] [VP [V' [V rumored]] [CP [C' [C ∅] [TP x]]]]]]"), []);
	assert.deepEqual(missing("[VP [V' [V rumored] [CP [C' [C that] [TP x]]]]]"), [0]);
	// A raising word's TP complement is still checked on its own.
	assert.deepEqual(missing("[VP [V' [V seems] [TP [T to] [VP [V' [V win]]]]]]"), [29]);
	assert.deepEqual(missing("[VP [V' [V tends] [TP [T to] [VP [V' [V_active ∅] [VP [V win]]]]]]]"), []);
	// A raising word in the embedded clause doesn't excuse the VP above it, and a seemly V isn't seems.
	assert.deepEqual(missing("[VP [V say] [CP [C that] [S [NP x] [VP [V seems] [CP [C ∅]]]]]]"), [0]);
	assert.deepEqual(missing("[VP [V' [V seemsX] [VP [V go]]]]"), [0]);
	// A raising adjective inside an object, like the likely winner, doesn't excuse the VP.
	assert.deepEqual(missing("[VP [V' [V met] [DP [D the] [NP [AP [A likely]] [N winner]]]]]"), [0]);
	// A raising word only counts when it takes a clause, so It happened or It was believed is checked.
	assert.deepEqual(missing("[VP [V' [V happened]]]"), [0]);
	assert.deepEqual(missing("[VP [V' [V was] [VP [V' [V believed]]]]]"), [0]);
	assert.deepEqual(missing("[VP [V' [V happened] [PP [P' [P to] [DP me]]]]]"), [0]);
});

test("empty XPs and heads are marked, but an empty X' isn't", () => {
	const root = tree("[S [D ] [N' ] [NP wug]]");
	assert.equal(root.children[0].marked, true);
	assert.equal(root.children[1].marked, false);
	assert.equal(root.children[2].marked, false);
});

test("a landing site like [DP.a] isn't marked as empty", () => {
	const root = tree("[S [DP.a] [DP_i.b] [DP <a>] [VP <b>]]");
	assert.equal(root.children[0].marked, false);
	assert.equal(root.children[1].marked, false);
});

test("a C is marked until it has the features it needs", () => {
	assert.equal(tree("[CP [C that]]").children[0].marked, true);
	assert.equal(tree("[CP [C_[+Q] that]]").children[0].marked, false);
	// An embedded C also needs finite.
	const vp = "[VP [V said] [CP [C' [C_[-Q] that]]]]";
	assert.equal(find(tree(vp), "C").marked, true);
	const ok = "[VP [V said] [CP [C' [C_[-Q, +finite] that]]]]";
	assert.equal(find(tree(ok), "C").marked, false);
});

test("marked nodes are drawn in bold", () => {
	const c = tree("[CP [C that]]").children[0];
	assert.equal(c.font("12pt serif", "12pt serif"), "bold 12pt serif");
	assert.equal(c.font("12pt serif", "bold 12pt serif"), "bold 12pt serif");
});

test("a label with nothing under it, like a landing site, is drawn as a label", () => {
	const str = "[S [DP.a] [VP [V sleeps]]]";
	assert.equal(tree(str).children[0].font("12pt term", "12pt label"), "12pt label");
	// Drawn in color, as with Color in Options.
	s.vert_space = 50;
	const out = s.go(str, 12, "12pt serif", "12pt serif", 50, 20, true, false, true, true);
	assert.match(out, /fill="blue"[^>]*>DP</);
	assert.match(out, /fill="green"[^>]*>sleeps</);
});

test("a trace t is drawn in italics", () => {
	const t = tree("[NP t]").children[0];
	assert.equal(t.font("12pt serif", "12pt serif"), "italic 12pt serif");
	assert.equal(t.font("italic 12pt serif", "12pt serif"), "italic 12pt serif");
	assert.equal(tree("[NP to]").children[0].font("12pt serif", "12pt serif"), "12pt serif");
});

test("minify_brackets puts the tree on one line", () => {
	const str = "[S\n  [NP Alice]\n  [VP\n    [V sleeps]\n  ]\n]";
	assert.equal(s.minify_brackets(str), "[S [NP Alice] [VP [V sleeps]]]");
});

test("minify_brackets balances brackets and keeps features", () => {
	assert.equal(s.minify_brackets("[S [NP Alice"), "[S [NP Alice]]");
	assert.equal(s.minify_brackets("[CP [C_[+Q] that]]"), "[CP [C_[+Q] that]]");
});

test("format_brackets indents branching nodes and keeps unary ones on one line", () => {
	const out = s.format_brackets("[S [NP [N' [N Alice]]] [VP [V sleeps] [AdvP soundly]]]");
	assert.equal(
		out,
		[
			"[S",
			"  [NP [N' [N Alice]]]",
			"  [VP",
			"    [V sleeps]",
			"    [AdvP soundly]",
			"  ]",
			"]",
		].join("\n")
	);
});

test("format_brackets keeps features on the label's line, filled in or not", () => {
	assert.equal(
		s.format_brackets("[CP [C_[+Q] that] [TP it]]"),
		"[CP\n  [C_[+Q] that]\n  [TP it]\n]"
	);
	assert.equal(
		s.format_brackets("[CP [C_[Q, finite] that] [TP it]]"),
		"[CP\n  [C_[Q, finite] that]\n  [TP it]\n]"
	);
});

test("format_brackets and minify_brackets undo each other", () => {
	const str = "[S [NP^ the dog] [VP [V.a barks] [NP t <a>]]]";
	assert.equal(s.minify_brackets(s.format_brackets(str)), str);
});

test("remove_extra_bars takes out an X' that nothing was adjoined to", () => {
	assert.equal(s.remove_extra_bars("[AdjP [Adj' [Adj' [Adj tall]]]]"), "[AdjP [Adj' [Adj tall]]]");
	assert.equal(s.remove_extra_bars("[VP [V' [V' [V' [V eat]]]]]"), "[VP [V' [V eat]]]");
	assert.equal(s.remove_extra_bars("[V' [V' eat]]"), "[V' eat]");
});

test("remove_extra_bars keeps an X' with an adjunct, and X' over a different X'", () => {
	const adjunct = "[VP [V' [V' [V eat]] [AdvP [Adv' [Adv quickly]]]]]";
	assert.equal(s.remove_extra_bars(adjunct), s.format_brackets(adjunct));
	assert.equal(s.remove_extra_bars("[V' [N' [N dog]]]"), "[V' [N' [N dog]]]");
});

test("remove_extra_bars keeps features and formats the tree", () => {
	assert.equal(
		s.remove_extra_bars("[CP [C' [C' [C_[+Q] that]]]]"),
		"[CP [C' [C_[+Q] that]]]"
	);
	assert.equal(
		s.remove_extra_bars("[DP [D' [D the]] [NP [N' [N' [N dog]]]]]"),
		"[DP\n  [D' [D the]]\n  [NP [N' [N dog]]]\n]"
	);
});

test("go draws a tree as SVG", () => {
	const out = svg("[S [NP Alice] [VP sleeps]]");
	assert.match(out, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg"/);
	for (const word of ["S", "NP", "Alice", "VP", "sleeps"])
		assert.match(out, new RegExp(">" + word + "<"));
});

test("go escapes text for SVG", () => {
	assert.match(svg("[S [NP a&b]]"), />a&amp;b</);
});

test("go draws a movement line from a tail to its head", () => {
	const out = svg("[CP [DP.a who] [C' [C_[+Q] did] [VP [V see] [DP t <a>]]]]");
	assert.equal(movement_curves(out).length, 1);
});

test("go doesn't draw a movement line to a head above its tail", () => {
	const out = svg("[VP.a [V see] [DP t <a>]]");
	assert.equal(movement_curves(out).length, 0);
});

test("the image is tall enough for movement lines below the tree", () => {
	const str =
		"[T' [T.b Phóg] [VP [DP^ Máire] [V' [V.a ∅ <b>] " +
		"[VP [V' [V t <a>] [DP^ an lucharachán]]]]]]";
	for (const term_lines of [false, true]) {
		const out = svg(str, term_lines);
		const height = svg_height(out);
		const curves = movement_curves(out);
		assert.equal(curves.length, 2);
		for (const curve of curves)
			assert.ok(curve.bottom < height, curve.bottom + " is below " + height);
	}
});

// The x of a word's text in an SVG.
function text_x(out, word) {
	return Number(new RegExp('<text x="([\\d.]+)"[^>]*>' + word + "<").exec(out)[1]);
}

test("a movement line is centered on a node it has to itself", () => {
	const out = svg("[CP [DP.a who] [C' [C_[+Q] did] [VP [V see] [DP t <a>]]]]");
	const [curve] = movement_curves(out);
	assert.equal(curve.x1, text_x(out, "t"));
	assert.equal(curve.x2, text_x(out, "who"));
});

test("movement lines that meet at the same spot sit side by side", () => {
	// The line into V.a meets it under ∅, where the line out of ∅ starts.
	const out = svg(
		"[T' [T.b Phóg] [VP [DP Máire] [V' [V.a ∅ <b>] [VP [V' [V t <a>] [DP him]]]]]]"
	);
	const null_x = text_x(out, "∅");
	const curves = movement_curves(out);
	const from_t = curves.find((c) => c.x1 == text_x(out, "t"));
	const from_null = curves.find((c) => c.x2 == text_x(out, "Phóg"));
	assert.ok(from_t && from_null, JSON.stringify(curves));
	assert.equal(from_t.x2, null_x + 3);
	assert.equal(from_null.x1, null_x - 3);
});

test("a phrase's movement line leaves the side of its label and bends down outside it", () => {
	const out = svg("[TP [DP.a] [T' [T will] [VP [DP [D' [D the] [NP dog]] <a>] [V' [V bark]]]]]");
	const [curve] = movement_curves(out);
	const the_y = Number(/<text x="[\d.]+" y="([\d.]+)"[^>]*>the</.exec(out)[1]);
	assert.ok(curve.y1 < the_y, curve.y1 + " is below " + the_y);
	assert.ok(curve.side < text_x(out, "the"), curve.side + " is inside the DP");
	assert.ok(curve.x1 > curve.side && curve.x1 < text_x(out, "the") + 20);
	assert.ok(curve.bottom < the_y, "the line dips below the DP's words");
});
