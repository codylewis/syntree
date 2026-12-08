// MIT license

var debug = true;
var margin = 15; // Number of pixels from tree to edge on each side.
var padding_above_text = 6; // Lines will end this many pixels above text.
var padding_below_text = 6;
var index_scale = 0.75; // Size of an index like the 1 in NP_1, relative to the label.
var index_drop = 0.25; // How far the index sits below the baseline, as a share of the font size.

// The font for a node's index: the label's font at a smaller size. This takes the font as it
// was given, since a canvas reports its font back in px rather than pt.
function index_font(font) {
	return font.replace(/(\d+(?:\.\d+)?)pt/, function (match, size) {
		return Math.round(size * index_scale * 100) / 100 + "pt";
	});
}

// Features on a label, as in C_[+Q] or C_[-Q, +finite]: [+Q] or [-Q], [+finite] or [-finite], or
// one of each in either order. Finite can be in any case, as in [-Q, +Finite] or [-Q, -FINITE].
// Spaces and line breaks are allowed around and inside them, as in "[C_\n  [-Q, +finite]". Their
// brackets aren't tree brackets, so before the brackets are read the features are swapped for
// stand-ins of the same length, with filler for any space, so positions in the string still line up.
var feature_re = (function () {
	var q = "[+-]\\s*Q";
	var finite =
		"[+-]\\s*" +
		"finite".replace(/\w/g, function (c) {
			return "[" + c + c.toUpperCase() + "]";
		});
	var list = q + "(?:\\s*,\\s*" + finite + ")?|" + finite + "(?:\\s*,\\s*" + q + ")?";
	return new RegExp("_(\\s*)\\[(\\s*(?:" + list + ")\\s*)\\]", "g");
})();
var hidden_feature_re = /_\uE002*\uE000([^\uE001]*)\uE001/;

function hide_features(str) {
	return str.replace(feature_re, function (match, gap, inner) {
		return "_" + gap.replace(/\s/g, "\uE002") + "\uE000" + inner.replace(/\s/g, "\uE002") + "\uE001";
	});
}

// Reads hidden features like "-Q,\uE002+Finite" into { Q: "-", finite: "+Finite" }. Q keeps just its
// sign, and finite is kept in the case it was typed.
function read_features(inner) {
	var features = {};
	inner
		.replace(/\uE002/g, "")
		.split(",")
		.forEach(function (f) {
			if (/Q$/.test(f)) features.Q = f[0];
			else features.finite = f;
		});
	return features;
}

// Features as they're drawn and written out, Q first, e.g. "[-Q, +finite]".
function feature_text(features) {
	var parts = [];
	if (features.Q) parts.push(features.Q + "Q");
	if (features.finite) parts.push(features.finite);
	return "[" + parts.join(", ") + "]";
}

// Also hides features that aren't filled in yet, like the [Q, finite] in C_[Q, finite], so
// formatting keeps them on the label's line. They're marked with \uE003 rather than \uE000, since
// the tree reads them as brackets.
function hide_draft_features(str) {
	return hide_features(str).replace(/_(\s*)\[([\w\s,+-]*)\]/g, function (match, gap, inner) {
		if (!/\b(?:Q|finite)\b/i.test(inner)) return match;
		return "_" + gap.replace(/\s/g, "\uE002") + "\uE003" + inner.replace(/\s/g, "\uE002") + "\uE001";
	});
}

function show_features(str) {
	return str
		.replace(/\uE000([^\uE001]*)\uE001/g, function (match, inner) {
			return feature_text(read_features(inner));
		})
		.replace(/\uE003([^\uE001]*)\uE001/g, function (match, inner) {
			var parts = inner.replace(/\uE002/g, " ").split(",");
			return "[" + parts.map(function (part) {
				return part.trim();
			}).join(", ") + "]";
		})
		.replace(/\uE002/g, "");
}

// Whether a C head is in an embedded clause, given the labels above it, nearest first. Its own
// C' and CP don't count, so a C is embedded if anything is above its CP.
function is_embedded(ancestors) {
	var i = 0;
	while (i < ancestors.length && /^C'*P?$/.test(ancestors[i])) i++;
	return i < ancestors.length;
}

// What a C head still needs: [+Q] or [-Q] always, and [+finite] or [-finite] in an embedded clause.
function missing_features(features, embedded) {
	features = features || {};
	return { Q: !features.Q, finite: embedded && !features.finite };
}

// Where each topmost VP, one with no VP above it, starts in str, if it's missing a lower VP or a
// V_active or V_passive somewhere inside it. A CP starts afresh, so a VP in an embedded clause is
// checked on its own and doesn't count for the VP above the clause. A VP drawn as a triangle, like [VP^ eats it], has
// nothing inside it to check, so it's left alone, and so is one whose V or A head is a raising word
// like seems or likely and that takes a clause, a CP or TP on the same spine, since a raising
// predicate has no voice. Without the clause, as in It happened or It was believed, the VP is
// checked as usual. A passive raising word like believed or rumored counts only with a form of be above it
// on the spine, as in is believed to, since active believed, as in I believed that, has voice.
// str has its features hidden, so its brackets are the tree's.
var no_voice_words = /^(?:seem|seems|seemed|appear|appears|appeared|happen|happens|happened|tend|tends|tended|likely|unlikely|certain|sure)$/i;
var passive_raising_words = /^(?:believed|rumored)$/i;
var be_words = /^(?:is|was|are|were|am|be|been|being)$/i;

function vps_missing_voice(str) {
	var node = /\[([^\s\[\]]*)([^\[\]]*)|\]/g;
	var open = [];
	var starts = [];
	var m;
	while ((m = node.exec(str))) {
		if (m[0] == "]") {
			var done = open.pop();
			if (done && done.top && !(done.raising && done.clausal) && !(done.vp && done.voice)) starts.push(done.start);
			continue;
		}
		var name = m[1].replace(/_\uE002*[\uE000\uE003][^\uE001]*\uE001/, "").replace(/\^/, "");
		var base = name.replace(/(?:[_.][^\s\[\]_.]*)+$/, "");
		var voice = base == "V" && /_(?:active|passive)(?=[_.]|$)/i.test(name);
		var top = null;
		for (var i = open.length - 1; i >= 0 && !top && !open[i].clause; i--)
			if (open[i].top) top = open[i];
		if (top) {
			if (base == "VP") top.vp = true;
			if (voice) top.voice = true;
			// Only a V or A on the VP's own verbal or adjectival spine counts, not one inside an NP
			// or DP like the likely in [DP the [NP [AP [A likely]] [N winner]]].
			var parent = open[open.length - 1];
			var on_spine = parent.top || parent.spine;
			var words = (base == "V" || base == "A") && on_spine ? m[2].split(/\s+/) : [];
			var raising = words.some(function (word) {
				return no_voice_words.test(word) || (top.be && passive_raising_words.test(word));
			});
			if (raising) top.raising = true;
			if (base == "V" && words.some(function (word) {
				return be_words.test(word);
			}))
				top.be = true;
			// The clause a raising word takes, like the CP in [V' [V seems] [CP ...]].
			if (on_spine && (base == "CP" || base == "TP")) top.clausal = true;
		}
		var top_vp = base == "VP" && !top && m[1].indexOf("^") == -1;
		var up = open[open.length - 1];
		var spine = !!top && !!up && (up.top || up.spine) && /^(?:VP|V'|AP|A')$/.test(base);
		// A TP on the spine, like the one a raising word takes in [V' [V seems] [TP [T to] [VP ...]]],
		// starts afresh like a CP, so the VP inside it is still checked when the raising VP is excused.
		var clause = base == "CP" || (base == "TP" && !!top && !!up && (up.top || up.spine));
		open.push({ start: m.index, top: top_vp, clause: clause, vp: false, voice: false, raising: false, clausal: false, be: false, spine: spine });
	}
	// Brackets left open are closed at the end, as the tree does.
	while (open.length > 0) {
		var done = open.pop();
		if (done.top && !(done.raising && done.clausal) && !(done.vp && done.voice)) starts.push(done.start);
	}
	return starts.sort(function (a, b) {
		return a - b;
	});
}

function TreeNode() {
	this.value = null;
	this.index = null; // An index like the 1 in NP_1 or a feature, drawn as a subscript after the value.
	this.step = null; // Horizontal distance between children.
	this.draw_triangle = null;
	this.label = null; // Head of movement, like the a in NP.a.
	this.tail = null; // Tail of movement.
	this.max_y = null; // Distance of the descendent of this node that is farthest from root.
	this.children = new Array();
	this.has_children;
	this.first = null;
	this.last = null;
	this.parent = null;
	this.next = null;
	this.previous = null;
	this.x = null; // Where the node will eventually be drawn.
	this.y = null;
	this.head_chain = null;
	this.tail_chain = null;
	this.starred = null;
	this.bracketed = false; // Written as [label ...] rather than as text.
	this.features = null; // Features like [+Q] and [-finite], as in C_[+Q] or C_[-Q, +finite].
	this.marked = false; // Drawn in red and bold as an empty node or a C missing a feature.
}

// A bracketed XP or head with nothing under it, like [D ]. An empty X' is fine, and so is a
// landing site like [DP.a], which a phrase moves into.
TreeNode.prototype.is_empty = function () {
	return this.bracketed && !this.has_children && this.value.indexOf("'") == -1 && this.label == null;
};

// A C head that doesn't say whether its clause is a question, like [C that] or [C_ that], or,
// in an embedded clause, whether it's finite.
TreeNode.prototype.lacks_feature = function () {
	if (!this.bracketed || this.value.replace(/_$/, "") != "C") return false;
	var ancestors = [];
	for (var n = this.parent; n; n = n.parent) ancestors.push(n.value);
	var missing = missing_features(this.features, is_embedded(ancestors));
	return missing.Q || missing.finite;
};

// Marks empty nodes and C heads missing [+Q] or [-Q], or [+finite] or [-finite] in an embedded
// clause, to be drawn in red and bold so they stand out on screen.
TreeNode.prototype.mark_problems = function () {
	this.marked = this.is_empty() || this.lacks_feature();
	for (var i = 0; i < this.children.length; i++) this.children[i].mark_problems();
};

TreeNode.prototype.font = function (term_font, nonterm_font) {
	if (this.marked) return /\bbold\b/.test(nonterm_font) ? nonterm_font : "bold " + nonterm_font;
	var font = this.bracketed ? nonterm_font : term_font;
	// A trace is always in italics.
	if (this.value == "t" && !/\bitalic\b/.test(font)) font = "italic " + font;
	return font;
};

TreeNode.prototype.set_siblings = function (parent) {
	for (var i = 0; i < this.children.length; i++) this.children[i].set_siblings(this);

	this.has_children = this.children.length > 0;
	this.parent = parent;

	if (this.has_children) {
		this.first = this.children[0];
		this.last = this.children[this.children.length - 1];
	}

	for (var i = 0; i < this.children.length - 1; i++) this.children[i].next = this.children[i + 1];

	for (var i = 1; i < this.children.length; i++) this.children[i].previous = this.children[i - 1];
};

TreeNode.prototype.check_triangle = function () {
	this.draw_triangle = 0;
	if (!this.has_children && this.parent && this.parent.starred) this.draw_triangle = 1;

	for (var child = this.first; child != null; child = child.next) child.check_triangle();
};

TreeNode.prototype.set_width = function (ctx, vert_space, hor_space, term_font, nonterm_font) {
	var font = this.font(term_font, nonterm_font);
	ctx.font = font;

	this.value_width = ctx.measureText(this.value).width;
	this.index_width = 0;
	if (this.index) {
		ctx.font = index_font(font);
		this.index_width = ctx.measureText(this.index).width;
	}
	// The label is centered on the node and the index hangs off its right side.
	var val_left = this.value_width / 2;
	var val_right = this.value_width / 2 + this.index_width;

	for (var child = this.first; child != null; child = child.next)
		child.set_width(ctx, vert_space, hor_space, term_font, nonterm_font);

	if (!this.has_children) {
		this.left_width = val_left;
		this.right_width = val_right;
		return;
	}

	// Figure out how wide apart the children should be placed.
	// The spacing between them should be equal.
	this.step = 0;
	for (var child = this.first; child != null && child.next != null; child = child.next) {
		var space = child.right_width + hor_space + child.next.left_width;
		this.step = Math.max(this.step, space);
	}

	this.left_width = 0.0;
	this.right_width = 0.0;

	if (this.has_children) {
		var sub = ((this.children.length - 1) / 2) * this.step;
		this.left_width = sub + this.first.left_width;
		this.right_width = sub + this.last.right_width;
	}

	this.left_width = Math.max(this.left_width, val_left);
	this.right_width = Math.max(this.right_width, val_right);
};

TreeNode.prototype.find_height = function () {
	this.max_y = this.y;
	for (var child = this.first; child != null; child = child.next)
		this.max_y = Math.max(this.max_y, child.find_height());
	return this.max_y;
};

TreeNode.prototype.assign_location = function (x, y, font_size, term_lines) {
	// floor + 0.5 for antialiasing
	this.x = Math.floor(x) + 0.5;
	this.y = Math.floor(y) + 0.5;

	if (this.has_children) {
		var left_start = x - this.step * ((this.children.length - 1) / 2);
		for (var i = 0; i < this.children.length; i++)
			this.children[i].assign_location(
				left_start + i * this.step,
				y + vert_space,
				font_size,
				term_lines
			);
	} else {
		if (this.parent && !term_lines && this.parent.children.length == 1 && !this.draw_triangle)
			this.y = this.parent.y + padding_above_text + padding_below_text + font_size;
	}
};

TreeNode.prototype.draw = function (ctx, font_size, term_font, nonterm_font, color, term_lines) {
	var font = this.font(term_font, nonterm_font);
	ctx.font = font;

	ctx.fillStyle = "black";
	if (color) {
		ctx.fillStyle = "green";
		if (this.bracketed) ctx.fillStyle = "blue";
	}
	if (this.marked) ctx.fillStyle = "#d92d20";

	// Center the label on the node so lines meet it squarely, with the index trailing it.
	ctx.fillText(this.value, this.x, this.y);
	if (this.index) {
		ctx.font = index_font(font);
		ctx.fillText(
			this.index,
			this.x + this.value_width / 2 + this.index_width / 2,
			this.y + font_size * index_drop
		);
	}
	for (var child = this.first; child != null; child = child.next)
		child.draw(ctx, font_size, term_font, nonterm_font, color, term_lines);

	if (!this.parent) return;

	if (this.draw_triangle) {
		ctx.beginPath();
		ctx.moveTo(this.parent.x, this.parent.y + padding_below_text);
		ctx.lineTo(this.x - this.left_width, this.y - font_size - padding_above_text);
		ctx.lineTo(this.x + this.right_width, this.y - font_size - padding_above_text);
		ctx.lineTo(this.parent.x, this.parent.y + padding_below_text);
		ctx.stroke();
		return;
	}

	if (!this.has_children && !term_lines && this.parent.children.length == 1) return;

	ctx.beginPath();
	ctx.moveTo(this.parent.x, this.parent.y + padding_below_text);
	ctx.lineTo(this.x, this.y - font_size - padding_above_text);
	ctx.stroke();
};

TreeNode.prototype.find_head = function (label) {
	for (var child = this.first; child != null; child = child.next) {
		var res = child.find_head(label);
		if (res != null) return res;
	}

	if (this.label == label) return this;
	return null;
};

TreeNode.prototype.find_movement = function (mlarr, root) {
	for (var child = this.first; child != null; child = child.next)
		child.find_movement(mlarr, root);

	if (this.tail != null) {
		var m = new MovementLine();
		m.tail = this;
		m.head = root.find_head(this.tail);
		mlarr.push(m);
	}
};

TreeNode.prototype.reset_chains = function () {
	this.head_chain = null;
	this.tail_chain = null;

	for (var child = this.first; child != null; child = child.next) child.reset_chains();
};

TreeNode.prototype.find_intervening_height = function (leftwards) {
	var max_y = this.y;

	var n = this;
	while (true) {
		if (leftwards) {
			n = n.previous;
		} else {
			n = n.next;
		}
		if (!n) break;
		if (n.head_chain || n.tail_chain) return max_y;
		max_y = Math.max(max_y, n.max_y);
	}

	max_y = Math.max(max_y, this.parent.find_intervening_height(leftwards));
	return max_y;
};

function MovementLine() {
	this.head = null;
	this.tail = null;
	this.lca = null;
	this.dest_x = null;
	this.dest_y = null;
	this.bottom_y = null;
	this.max_y = null;
	this.should_draw = null;
	this.leftwards = null;
	this.tail_shared = false; // Whether another line meets the tail's spot.
	this.head_shared = false;
}

// Where the line starts and ends, as keys for counting the lines that meet there.
MovementLine.prototype.tail_spot = function () {
	return this.tail.x + "," + this.tail.y;
};

MovementLine.prototype.head_spot = function () {
	return this.head.x + "," + this.head.max_y;
};

MovementLine.prototype.set_up = function () {
	this.should_draw = 0;
	if (this.tail == null || this.head == null) return;

	// Check to see if head is parent of tail,
	if (!this.check_head()) return;

	// Find the last common ancestor.
	this.find_lca();
	if (this.lca == null) return;

	// Find out the greatest intervening height.
	this.find_intervening_height();

	this.dest_x = this.head.x;
	this.dest_y = this.head.max_y;
	this.bottom_y = this.max_y + vert_space;
	this.should_draw = 1;
	return;
};

MovementLine.prototype.check_head = function () {
	var n = this.tail;
	n.tail_chain = 1;
	while (n.parent != null) {
		n = n.parent;
		if (n == this.head) return 0;
		n.tail_chain = 1;
	}
	return 1;
};

MovementLine.prototype.find_lca = function () {
	var n = this.head;
	n.head_chain = 1;
	this.lca = null;
	while (n.parent != null) {
		n = n.parent;
		n.head_chain = 1;
		if (n.tail_chain) {
			this.lca = n;
			break;
		}
	}
};

MovementLine.prototype.find_intervening_height = function () {
	for (var child = this.lca.first; child != null; child = child.next) {
		if (child.head_chain || child.tail_chain) {
			this.leftwards = false;
			if (child.head_chain) this.leftwards = true;
			break;
		}
	}

	this.max_y = Math.max(
		this.tail.find_intervening_height(this.leftwards),
		this.head.find_intervening_height(!this.leftwards),
		this.head.max_y
	);
};

MovementLine.prototype.draw = function (ctx, hor_space) {
	// Where two lines meet, they sit side by side, toward the way each one goes, so they don't
	// overlap. A line with its spot to itself is in the middle.
	var shift = this.leftwards ? -3 : 3;
	var tail_x = this.tail.x;
	if (this.tail_shared) tail_x += shift;
	if (this.head_shared) this.dest_x -= shift;

	var tip_y = this.dest_y + padding_below_text;
	var base_y = tip_y + 10;

	// The line stops at the base of the arrowhead, so it doesn't stick out past the point.
	ctx.beginPath();
	if (this.tail.has_children) {
		// A phrase's branches are right under its label, so its line leaves the bottom corner of the
		// label toward the head and bends down past the edge of the phrase, in the space before the
		// next one.
		var t = this.tail;
		var side = this.leftwards ? -1 : 1;
		var label_edge = this.leftwards ? t.value_width / 2 : t.value_width / 2 + t.index_width;
		tail_x = t.x + side * ((this.leftwards ? t.left_width : t.right_width) + hor_space / 2);
		ctx.moveTo(t.x + side * label_edge, t.y + padding_below_text);
	} else {
		ctx.moveTo(tail_x, this.tail.y + padding_below_text);
	}
	ctx.quadraticCurveTo(tail_x, this.bottom_y, (tail_x + this.dest_x) / 2, this.bottom_y);
	ctx.quadraticCurveTo(this.dest_x, this.bottom_y, this.dest_x, base_y);
	ctx.stroke();
	// Arrowhead
	ctx.beginPath();
	ctx.moveTo(this.dest_x + 3, base_y);
	ctx.lineTo(this.dest_x - 3, base_y);
	ctx.lineTo(this.dest_x, tip_y);
	ctx.closePath();
	ctx.fillStyle = "#000000";
	ctx.fill();
};

// Stands in for a canvas context and records what is drawn as SVG, so the SVG comes from the
// same layout and drawing code as the PNG. It supports only the calls this file makes.
function SvgContext(width, height) {
	this.width = width;
	this.height = height;
	this.parts = [];
	this.path = "";
	this.dx = 0;
	this.dy = 0;
	this.font = "10px sans-serif";
	this.fillStyle = "#000000";
	this.strokeStyle = "#000000";
	this.lineWidth = 1;
	this.lineCap = "butt";
	this.lineJoin = "miter";
	this.textAlign = "start";
}

function svg_escape(str) {
	return String(str)
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

SvgContext.prototype.point = function (x, y) {
	return x + this.dx + " " + (y + this.dy);
};

SvgContext.prototype.translate = function (x, y) {
	this.dx += x;
	this.dy += y;
};

SvgContext.prototype.fillRect = function (x, y, w, h) {
	this.parts.push(
		'<rect x="' +
			(x + this.dx) +
			'" y="' +
			(y + this.dy) +
			'" width="' +
			w +
			'" height="' +
			h +
			'" fill="' +
			svg_escape(this.fillStyle) +
			'"/>'
	);
};

SvgContext.prototype.fillText = function (text, x, y) {
	var anchor = { center: "middle", right: "end", end: "end" }[this.textAlign] || "start";
	this.parts.push(
		'<text x="' +
			(x + this.dx) +
			'" y="' +
			(y + this.dy) +
			'" text-anchor="' +
			anchor +
			'" fill="' +
			svg_escape(this.fillStyle) +
			'" style="font: ' +
			svg_escape(this.font) +
			'" xml:space="preserve">' +
			svg_escape(text) +
			"</text>"
	);
};

SvgContext.prototype.beginPath = function () {
	this.path = "";
};

SvgContext.prototype.moveTo = function (x, y) {
	this.path += "M" + this.point(x, y);
};

// As on a canvas, a line with no starting point just sets one.
SvgContext.prototype.lineTo = function (x, y) {
	this.path += (this.path ? "L" : "M") + this.point(x, y);
};

SvgContext.prototype.quadraticCurveTo = function (cx, cy, x, y) {
	this.path += "Q" + this.point(cx, cy) + " " + this.point(x, y);
};

SvgContext.prototype.closePath = function () {
	this.path += "Z";
};

SvgContext.prototype.stroke = function () {
	if (!this.path) return;
	this.parts.push(
		'<path d="' +
			this.path +
			'" fill="none" stroke="' +
			svg_escape(this.strokeStyle) +
			'" stroke-width="' +
			this.lineWidth +
			'" stroke-linecap="' +
			this.lineCap +
			'" stroke-linejoin="' +
			this.lineJoin +
			'"/>'
	);
	this.path = "";
};

SvgContext.prototype.fill = function () {
	if (!this.path) return;
	this.parts.push('<path d="' + this.path + '" fill="' + svg_escape(this.fillStyle) + '"/>');
	this.path = "";
};

SvgContext.prototype.to_svg = function () {
	return (
		'<svg xmlns="http://www.w3.org/2000/svg" width="' +
		this.width +
		'" height="' +
		this.height +
		'" viewBox="0 0 ' +
		this.width +
		" " +
		this.height +
		'">' +
		this.parts.join("") +
		"</svg>"
	);
};

// Returns the tree as a PNG image, or with as_svg as the text of an SVG file.
function go(
	str,
	font_size,
	term_font,
	nonterm_font,
	vert_space,
	hor_space,
	color,
	term_lines,
	as_svg,
	plain // Leave problem nodes unmarked, for copying and downloading.
) {
	// Clean up the string
	str = hide_features(str).replace(/^\s+/, "");
	var open = 0;
	for (var i = 0; i < str.length; i++) {
		if (str[i] == "[") open++;
		if (str[i] == "]") open--;
	}
	while (open < 0) {
		str = "[" + str;
		open++;
	}
	while (open > 0) {
		str = str + "]";
		open--;
	}

	var root = parse(str);
	root.set_siblings(null);
	root.check_triangle();
	if (!plain) root.mark_problems();

	var canvas;
	var ctx;

	try {
		// Make a new canvas. Required for IE compatability.
		canvas = document.createElement("canvas");
		ctx = canvas.getContext("2d");
	} catch (err) {
		throw "canvas";
	}

	// Find out dimensions of the tree.
	root.set_width(ctx, vert_space, hor_space, term_font, nonterm_font);
	root.assign_location(0, 0, font_size, term_lines);
	root.find_height();

	var movement_lines = new Array();
	root.find_movement(movement_lines, root);
	for (var i = 0; i < movement_lines.length; i++) {
		root.reset_chains();
		movement_lines[i].set_up();
	}
	// Count the lines that meet at each spot, so a spot with just one can have it in the middle.
	// A line into a head meets it under its lowest node, so it can share a spot with a line out of
	// that node, as with [V.a ∅ <b>].
	var line_ends = {};
	for (var i = 0; i < movement_lines.length; i++) {
		var m = movement_lines[i];
		if (!m.should_draw) continue;
		line_ends[m.tail_spot()] = (line_ends[m.tail_spot()] || 0) + 1;
		line_ends[m.head_spot()] = (line_ends[m.head_spot()] || 0) + 1;
	}
	for (var i = 0; i < movement_lines.length; i++) {
		var m = movement_lines[i];
		if (!m.should_draw) continue;
		m.tail_shared = line_ends[m.tail_spot()] > 1;
		m.head_shared = line_ends[m.head_spot()] > 1;
	}

	// Set up the canvas.
	var width = root.left_width + root.right_width + 2 * margin;
	// Movement lines can dip below the lowest node, so make room for the lowest one.
	var bottom = root.max_y;
	for (var i = 0; i < movement_lines.length; i++)
		if (movement_lines[i].should_draw) bottom = Math.max(bottom, movement_lines[i].bottom_y);
	var height = bottom + font_size + 2 * margin;

	// Draw at least at 2x, or the screen's pixel density if higher, then show the image at its
	// normal size, so the tree stays sharp on any screen without taking up more room.
	var scale = Math.max(2, window.devicePixelRatio || 1);
	width = Math.ceil(width);
	height = Math.ceil(height);
	canvas.id = "canvas";
	canvas.width = Math.ceil(width * scale);
	canvas.height = Math.ceil(height * scale);
	if (as_svg) ctx = new SvgContext(width, height);
	else ctx.scale(scale, scale);
	ctx.fillStyle = "rgb(255, 255, 255)";
	ctx.fillRect(0, 0, width, height);
	ctx.fillStyle = "rgb(0, 0, 0)";
	// A little over a pixel, with rounded ends, so slanted lines don't look stepped.
	ctx.lineWidth = 1.2;
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	ctx.textAlign = "center";
	var x_shift = Math.floor(root.left_width + margin);
	var y_shift = Math.floor(font_size + margin);
	ctx.translate(x_shift, y_shift);

	root.draw(ctx, font_size, term_font, nonterm_font, color, term_lines);
	for (var i = 0; i < movement_lines.length; i++)
		if (movement_lines[i].should_draw) movement_lines[i].draw(ctx, hor_space);

	if (as_svg) return ctx.to_svg();
	// Swap out the image
	var img = Canvas2Image.saveAsPNG(canvas, true);
	img.width = width;
	img.height = height;
	return img;
}

function parse(str) {
	var n = new TreeNode();

	if (str[0] != "[") {
		// Text node
		// Get any movement information.
		// Make sure to collapse any spaces around <X> to one space, even if there is no space.
		str = str.replace(/\s*<(\w+)>\s*/, function (match, tail) {
			n.tail = tail;
			return " ";
		});
		str = str.replace(/^\s+/, "");
		str = str.replace(/\s+$/, "");
		str = str.replace(/\s+/g, " ");
		n.value = show_features(str);
		return n;
	}

	n.bracketed = true;
	var i = 1;
	while (i < str.length && !/[\s\[\]]/.test(str[i])) i++;
	n.value = str.substr(1, i - 1);
	n.value = n.value.replace(hidden_feature_re, function (match, inner) {
		n.features = read_features(inner);
		return "";
	});
	n.value = n.value.replace(/\^/, function () {
		n.starred = true;
		return "";
	});
	// An index, as in NP_1, NP_i or DP_*i/j, is drawn after the value. It can hold anything but _
	// and ., which start the next part. A movement label, as in NP.a, isn't drawn and is only where
	// a <a> points. A node can have both, in either order: NP_i.a or NP.a_i.
	for (var k = 0; k < 2; k++)
		n.value = n.value.replace(/(?:_([^\s\[\]_.]+)|\.([^\W_]+))$/, function (match, index, label) {
			if (index != null && n.index == null) n.index = index;
			else if (label != null && n.label == null) n.label = label;
			else return match;
			return "";
		});
	if (n.features) {
		var feature = feature_text(n.features);
		n.index = n.index ? feature + "," + n.index : feature;
	}
	n.value = show_features(n.value);

	while (/\s/.test(str[i])) i++;
	if (str[i] != "]") {
		var level = 1;
		var start = i;
		for (; i < str.length; i++) {
			var temp = level;
			if (str[i] == "[") level++;
			if (str[i] == "]") level--;
			if ((temp == 1 && level == 2) || (temp == 1 && level == 0)) {
				if (str.substring(start, i).search(/[^\s]/) > -1)
					n.children.push(parse(str.substring(start, i)));
				start = i;
			}
			if (temp == 2 && level == 1) {
				n.children.push(parse(str.substring(start, i + 1)));
				start = i + 1;
			}
		}
	}
	// A <a> on its own among a phrase's children, as in [DP [D' ...] <a>], marks the phrase as the
	// tail, rather than a blank word under it.
	if (n.children.length > 1 && n.tail == null)
		n.children = n.children.filter(function (child) {
			if (child.bracketed || child.value != "" || child.tail == null || n.tail != null) return true;
			n.tail = child.tail;
			return false;
		});
	return n;
}

// Parse bracket notation loosely into a list of top-level nodes and text,
// balancing any unmatched brackets first.
function read_brackets(str) {
	str = hide_draft_features(str).replace(/^\s+/, "");
	var open = 0;
	for (var i = 0; i < str.length; i++) {
		if (str[i] == "[") open++;
		if (str[i] == "]") open--;
	}
	while (open < 0) {
		str = "[" + str;
		open++;
	}
	while (open > 0) {
		str = str + "]";
		open--;
	}

	var pos = 0;

	function read_text() {
		var start = pos;
		while (pos < str.length && str[pos] != "[" && str[pos] != "]") pos++;
		return str.substring(start, pos).replace(/\s+/g, " ").replace(/^ | $/g, "");
	}

	function read_node() {
		pos++;
		var start = pos;
		while (pos < str.length && !/[\s\[\]]/.test(str[pos])) pos++;
		var node = { label: str.substring(start, pos), children: [] };
		while (pos < str.length) {
			if (str[pos] == "]") {
				pos++;
				break;
			}
			if (str[pos] == "[") {
				node.children.push(read_node());
				continue;
			}
			var text = read_text();
			if (text != "") node.children.push(text);
		}
		return node;
	}

	var parts = [];
	while (pos < str.length) {
		if (str[pos] == "[") {
			parts.push(read_node());
		} else {
			var text = read_text();
			if (text != "") parts.push(text);
			if (str[pos] == "]") pos++;
		}
	}
	return parts;
}

// Write a node and everything under it on one line, e.g. "[VP [V is] [NP a wug]]".
function write_inline(node) {
	var out = "[" + node.label;
	for (var i = 0; i < node.children.length; i++) {
		var child = node.children[i];
		out += " " + (typeof child == "string" ? child : write_inline(child));
	}
	return out + "]";
}

// Whether a node never branches, like an XP or X' with no complements or adjuncts:
// "[NP [N' [N wug]]]" fits on one line.
function is_unary(node) {
	if (node.children.length == 0) return true;
	if (node.children.length > 1) {
		for (var i = 0; i < node.children.length; i++)
			if (typeof node.children[i] != "string") return false;
		return true;
	}
	var child = node.children[0];
	return typeof child == "string" || is_unary(child);
}

function format_brackets(str, indent_unit) {
	if (indent_unit == null) indent_unit = "  ";

	function write_node(node, indent) {
		if (is_unary(node)) return write_inline(node);
		var out = "[" + node.label;
		var inner = indent + indent_unit;
		for (var i = 0; i < node.children.length; i++) {
			var child = node.children[i];
			out += "\n" + inner + (typeof child == "string" ? child : write_node(child, inner));
		}
		return out + "\n" + indent + "]";
	}

	return show_features(
		read_brackets(str)
			.map(function (part) {
				return typeof part == "string" ? part : write_node(part, "");
			})
			.join("\n")
	);
}

// Put the whole tree on one line, e.g. "[S [NP This] [VP [V is] [^NP a wug]]]".
function minify_brackets(str) {
	return show_features(
		read_brackets(str)
			.map(function (part) {
				return typeof part == "string" ? part : write_inline(part);
			})
			.join(" ")
	);
}

// Take out the extra X' that the phrase templates leave for adjuncts wherever nothing was
// adjoined to it, so "[AdjP [Adj' [Adj' [Adj tall]]]]" becomes "[AdjP [Adj' [Adj tall]]]". An X'
// goes only when its one child is an X' with the same label. The tree is then formatted.
function remove_extra_bars(str) {
	function trim(node) {
		while (
			/'$/.test(node.label) &&
			node.children.length == 1 &&
			typeof node.children[0] != "string" &&
			node.children[0].label == node.label
		)
			node = node.children[0];
		node.children = node.children.map(function (child) {
			return typeof child == "string" ? child : trim(child);
		});
		return node;
	}

	return format_brackets(
		show_features(
			read_brackets(str)
				.map(function (part) {
					return typeof part == "string" ? part : write_inline(trim(part));
				})
				.join(" ")
		)
	);
}
