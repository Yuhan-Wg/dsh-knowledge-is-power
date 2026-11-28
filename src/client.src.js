/**
 * Knowledge Base — Client half.
 *
 * Adds a "知识力量" entry to the sidebar panel list and a matching central page
 * that lists Markdown files from the Host-scanned roots. The page carries its
 * own settings drawer for adding a local directory or a GitHub repository.
 */

window.__ModuleLoader__.load({
	id: "dsh-knowledge-is-power",
	factory(require) {
		const React = require("react");
		const h = React.createElement;
		const { useCallback, useEffect, useMemo, useRef, useState } = React;

		const API = "/knowledge-is-power";
		const PANEL_ID = "knowledge";
		const NS = "knowledge-is-power";

		/*__PIMD__*/

		/* ---------------------------------------------------------------
		   Tag helpers
		   --------------------------------------------------------------- */

		/* Container tags whose inner content survives in plain Markdown mode. */
		const CONTAINER_TAGS = [
			"hero", "stats", "toc", "callout", "collapse", "quiz",
			"figure", "cards", "answer",
		];

		/**
		 * Remove our own markers so a plain Markdown preview keeps the prose but
		 * loses the tutorial chrome. Content inside a container tag is kept.
		 */
		/* Strip every frontmatter block. Line-based and fence-aware, so a YAML
		   example inside a code fence is never mistaken for frontmatter, and
		   only `key: value` lines between the --- rules count as one. */
		function stripFrontmatterBlocks(text) {
			const lines = String(text).split("\n");
			const out = [];
			let inFence = false;
			let i = 0;
			while (i < lines.length) {
				const line = lines[i];
				if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
				const blankBefore = i === 0 || !lines[i - 1].trim();
				if (!inFence && blankBefore && line.trim() === "---") {
					// Scan to the closing fence instead of insisting every line be a
					// key: `scope: |-` and friends carry multi-line values, and
					// stopping at the first such line left the whole block in the body.
					const head = lines[i + 1];
					if (head && /^[A-Za-z_][\w-]*:\s*/.test(head)) {
						let j = i + 1;
						let closed = -1;
						while (j < lines.length) {
							if (lines[j].trim() === "---") {
								closed = j;
								break;
							}
							// A heading or a fence means this was not frontmatter.
							if (/^\s*#{1,6}\s/.test(lines[j]) || /^\s*(```|~~~)/.test(lines[j])) break;
							j++;
						}
						if (closed > i + 1) {
							i = closed + 1;
							continue;
						}
					}
				}
				out.push(line);
				i++;
			}
			return out.join("\n");
		}

		/**
		 * Read the document's own frontmatter into fields.
		 *
		 * A merged file carries one block per chapter; the first one describes the
		 * document, so that is the one used for the header.
		 */
		function parseFrontmatter(text) {
			const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
			if (!lines.length || lines[0].trim() !== "---") return null;
			let end = -1;
			for (let i = 1; i < lines.length; i += 1) {
				if (lines[i].trim() === "---") {
					end = i;
					break;
				}
			}
			if (end < 2) return null;

			const fields = [];
			let current = null;
			for (let i = 1; i < end; i += 1) {
				const line = lines[i];
				const match = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
				if (match) {
					const raw = match[2].trim();
					const block = /^[|>][+-]?$/.test(raw);
					current = { key: match[1], value: block ? [] : raw, block };
					fields.push(current);
					continue;
				}
				// Continuation of a block scalar (indented) or a wrapped value.
				if (current && current.block && line.trim()) current.value.push(line.trim());
			}

			const tidy = (value) => {
				if (Array.isArray(value)) return value.join(" ");
				let text = String(value || "").trim();
				if (/^\[.*\]$/.test(text)) {
					return text
						.slice(1, -1)
						.split(",")
						.map((item) => item.trim().replace(/^["']|["']$/g, ""))
						.filter(Boolean);
				}
				return text.replace(/^["']|["']$/g, "");
			};

			const result = {};
			for (const field of fields) result[field.key] = tidy(field.value);
			return result;
		}

		/** The metadata header shown above a document's body. */
		function frontmatterHtml(meta, withTitle) {
			if (!meta) return "";
			const esc = (v) => PiMD.esc(String(v == null ? "" : v));
			const parts = [];
			// HTML mode already prints the chapter title above the body, so the card
			// must not repeat it; Markdown has no such heading and needs it here.
			if (withTitle && meta.title) parts.push('<h1 class="kb-meta-title">' + esc(meta.title) + "</h1>");
			if (meta.tags && meta.tags.length) {
				parts.push(
					'<div class="kb-meta-tags">' +
						meta.tags.map((tag) => '<span class="kb-meta-tag">' + esc(tag) + "</span>").join("") +
						"</div>"
				);
			}
			const gauges = [];
			if (meta.genre) gauges.push(esc(meta.genre));
			if (meta.created) gauges.push("创建 " + esc(meta.created));
			if (meta.updated) gauges.push("更新 " + esc(meta.updated));
			if (gauges.length) parts.push('<div class="kb-meta-line">' + gauges.join(" · ") + "</div>");
			if (meta.scope) {
				const flat = String(meta.scope).replace(/\s+/g, " ").trim();
				parts.push('<p class="kb-meta-scope">' + PiMD.inline(flat) + "</p>");
			}
			if (!parts.length) return "";
			return '<div class="kb-meta">' + parts.join("") + "</div>";
		}

		function stripCustomTags(markdown) {
			let text = String(markdown || "").replace(/\r\n?/g, "\n");

			// Every frontmatter block (merged files carry one per chapter)
			text = stripFrontmatterBlocks(text);

			// Paired containers: drop the markers, keep the body.
			for (const tag of CONTAINER_TAGS) {
				const open = new RegExp("<!--\\s*" + tag + "[^>]*-->\\n?", "g");
				const close = new RegExp("<!--\\s*/\\s*" + tag + "\\s*-->\\n?", "g");
				text = text.replace(open, "").replace(close, "");
			}

			// A node marker keeps the node's name as ordinary text — unless the line
			// already spells it out, which is the common `- **名字** <!-- node 名字 -->`
			// shape. Injecting it again would duplicate the label.
			text = text
				.split("\n")
				.map((line) =>
					line.replace(
						/<!--\s*node\s+([^|>]*)(?:\|[^>]*)?-->/g,
						(match, name, offset) => {
							const label = String(name || "").trim();
							// Strip trailing emphasis/code markers too: the label is usually **bold**.
							const before = line.slice(0, offset).replace(/[\s*_\x60]+$/, "");
							return label && before.endsWith(label) ? "" : label;
						}
					)
				)
				.join("\n");

			// Edge connectors and single-use metadata carry no prose.
			text = text.replace(/<!--\s*edges\s*-->/g, "");
			text = text.replace(/<!--\s*meta[\s\S]*?-->/g, "");

			// Any remaining marker of ours.
			text = text.replace(/<!--\s*(?!\!)[^>]*?-->/g, "");

			return text
				.split("\n")
				// Keep a trailing double space: it is a Markdown hard line break.
				.map((line) => (/ {2,}$/.test(line) ? line.replace(/[ \t]+$/, "  ") : line.replace(/[ \t]+$/, "")))
				.join("\n")
				.replace(/\n{3,}/g, "\n\n")
				.trim();
		}

		/* ---------------------------------------------------------------
		   Section splitting
		   A document splits on `#` into sections, and each section splits on
		   `##` into collapsible blocks. Headings inside fenced code are
		   ignored.
		   --------------------------------------------------------------- */

		function splitByHeading(lines, marker) {
			const parts = [];
			// Content before the first heading accumulates here instead of
			// becoming one fragment per line.
			let current = { title: "", lines: [] };
			let inFence = false;

			for (const line of lines) {
				if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;

				const match = !inFence && new RegExp("^" + marker + "\\s+(.+)$").exec(line);
				if (match) {
					if (current.title || current.lines.join("").trim()) parts.push(current);
					current = { title: match[1].trim(), lines: [] };
					continue;
				}

				current.lines.push(line);
			}
			if (current.title || current.lines.join("").trim()) parts.push(current);

			return parts;
		}

		function splitSections(markdown) {
			// Frontmatter blocks are metadata, not sections — strip them all.
			const text = stripFrontmatterBlocks(String(markdown || "").replace(/\r\n?/g, "\n"));
			const parts = splitByHeading(text.split("\n"), "#");

			// Content before the first heading belongs to the first section, not to
			// a nameless section of its own.
			if (parts.length > 1 && !parts[0].title) {
				const preamble = parts.shift();
				parts[0].lines = preamble.lines.concat(parts[0].lines);
			}
			return parts;
		}

		function splitBlocks(lines) {
			return splitByHeading(lines, "##");
		}

		/* ---------------------------------------------------------------
		   Plain Markdown preview
		   Markdown mode shows the document itself: headings keep their
		   original level and a blockquote stays a blockquote. PiMD is the
		   tutorial renderer — it demotes every heading by one and turns the
		   opening quote into a lead paragraph — so blocks are parsed here and
		   only the inline formatter is shared.
		   --------------------------------------------------------------- */

		// The info string can be any text (`bash:安装（macOS）`), so it is matched
		// loosely and the language is taken from its first token.
		/* ============ Markdown: full native syntax ============
		   One renderer for the preview mode. It deliberately escapes raw HTML
		   except for a small allowlist, so a document cannot run code. */

		const MD_FENCE = /^\s*(```|~~~)(.*)$/;
		const MD_ATX = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
		const MD_SETEXT = /^\s{0,3}(=+|-+)\s*$/;
		const MD_HR = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/;
		const MD_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
		const MD_QUOTE = /^\s{0,3}>\s?/;
		const MD_TABLE_DELIM = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
		const MD_REF_DEF = /^\s{0,3}\[([^\]]+)\]:\s*(\S+)(?:\s+["'(](.*?)["')])?\s*$/;
		const MD_TASK = /^\[([ xX])\]\s+([\s\S]*)$/;

		function mdFenceLang(info) {
			const first = String(info || "").trim().split(/[:\s]/)[0] || "";
			return first || "text";
		}

		/** Tags a document may use; everything else is escaped. */
		const MD_SAFE_TAGS = {
			kbd: 1, br: 1, sub: 1, sup: 1, mark: 1, small: 1, abbr: 1, span: 1,
			b: 1, i: 1, em: 1, strong: 1, code: 1, del: 1, ins: 1, u: 1, s: 1,
			details: 1, summary: 1, p: 1, div: 1, a: 1, img: 1,
		};
		const MD_SAFE_ATTR = {
			class: 1, title: 1, lang: 1, id: 1, align: 1, colspan: 1, rowspan: 1,
			href: 1, src: 1, alt: 1, width: 1, height: 1, open: 1, hidden: 1,
		};
		const MD_SAFE_URL = /^(?:https?:|mailto:|#|\/|\.{0,2}\/)/i;

		function mdEscapeHtml(text) {
			return String(text == null ? "" : text)
				.replace(/&/g, "&amp;")
				.replace(/</g, "&lt;")
				.replace(/>/g, "&gt;")
				.replace(/"/g, "&quot;");
		}

		/**
		 * Rebuild one raw HTML tag, keeping only allowlisted tags/attributes and
		 * dropping anything that could run code (scripts, handlers, javascript:).
		 */
		function mdSafeTag(raw) {
			const match = /^<\s*(\/?)\s*([A-Za-z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>$/.exec(raw);
			if (!match) return mdEscapeHtml(raw);
			const closing = match[1] === "/";
			const name = match[2].toLowerCase();
			if (!MD_SAFE_TAGS[name]) return mdEscapeHtml(raw);
			if (closing) return "</" + name + ">";
			if (name === "br") return "<br>";

			const attrs = [];
			const attrRe = /([A-Za-z_:][\w:.-]*)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
			let attr;
			while ((attr = attrRe.exec(match[3] || ""))) {
				const key = attr[1].toLowerCase();
				if (!MD_SAFE_ATTR[key]) continue;
				let value = attr[2] == null ? "" : attr[2].replace(/^["']|["']$/g, "");
				if (/^on/i.test(key)) continue;
				if ((key === "href" || key === "src") && !MD_SAFE_URL.test(value.trim())) continue;
				attrs.push(key + '="' + mdEscapeHtml(value) + '"');
			}
			return "<" + name + (attrs.length ? " " + attrs.join(" ") : "") + ">";
		}

		/** Escape text but let allowlisted inline HTML through, sanitized. */
		function mdSafeText(text) {
			const raw = String(text == null ? "" : text);
			let out = "";
			let i = 0;
			while (i < raw.length) {
				const ch = raw[i];
				if (ch !== "<") {
					out += mdEscapeHtml(ch);
					i += 1;
					continue;
				}
				const close = raw.indexOf(">", i);
				if (close < 0) {
					out += mdEscapeHtml(raw.slice(i));
					break;
				}
				out += mdSafeTag(raw.slice(i, close + 1));
				i = close + 1;
			}
			return out;
		}

		/** Collect `[label]: url "title"` definitions and drop those lines. */
		function mdCollectRefs(lines) {
			const refs = {};
			const kept = [];
			for (let i = 0; i < lines.length; i += 1) {
				const def = MD_REF_DEF.exec(lines[i]);
				if (def) {
					const key = def[1].trim().toLowerCase();
					if (!(key in refs)) refs[key] = { href: def[2].trim(), title: def[3] || "" };
					continue;
				}
				kept.push(lines[i]);
			}
			return { refs, lines: kept };
		}

		/** Inline rendering: code, escapes, emphasis, links, images, breaks. */
		function mdInline(text, refs) {
			const table = refs || {};
			const raw = String(text == null ? "" : text);
			const slots = [];
			const hold = (html) => {
				slots.push(html);
				return "\u0000" + (slots.length - 1) + "\u0000";
			};

			let work = raw;
			// Code spans first: nothing inside them is markdown.
			work = work.replace(/(`+)([^\n]*?)\1/g, (all, ticks, body) =>
				hold("<code>" + mdEscapeHtml(body.replace(/^ | $/g, "")) + "</code>")
			);
			// Backslash escapes.
			work = work.replace(/\\([\\`*_{}\[\]()#+\-.!>~|])/g, (all, ch) => hold(mdEscapeHtml(ch)));
			// Autolinks first: `<https://…>` is a link, not an HTML tag.
			work = work.replace(/<((?:https?:\/\/|mailto:)[^ >]+)>/g, (all, url) =>
				hold('<a href="' + mdEscapeHtml(url) + '">' + mdEscapeHtml(url) + "</a>")
			);
			// Allowlisted inline HTML, everything else escaped.
			work = work.replace(/<[^>]+>/g, (all) => hold(mdSafeTag(all)));
			// Images, then inline links, then reference links.
			work = work.replace(/!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+["'](.*?)["'])?\s*\)/g, (all, alt, src, title) =>
				MD_SAFE_URL.test(src)
					? hold(
							'<img src="' + mdEscapeHtml(src) + '" alt="' + mdEscapeHtml(alt) + '"' +
								(title ? ' title="' + mdEscapeHtml(title) + '"' : "") + ">"
					  )
					: mdEscapeHtml(all)
			);
			work = work.replace(/\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+["'](.*?)["'])?\s*\)/g, (all, label, href, title) =>
				MD_SAFE_URL.test(href)
					? hold(
							'<a href="' + mdEscapeHtml(href) + '"' +
								(title ? ' title="' + mdEscapeHtml(title) + '"' : "") + ">" +
								mdEscapeHtml(label) + "</a>"
					  )
					: mdEscapeHtml(all)
			);
			work = work.replace(/\[([^\]]+)\]\[([^\]]*)\]/g, (all, label, key) => {
				const ref = table[(key || label).trim().toLowerCase()];
				return ref ? hold('<a href="' + mdEscapeHtml(ref.href) + '">' + mdEscapeHtml(label) + "</a>") : mdEscapeHtml(all);
			});
			work = work.replace(/\[([^\]]+)\]/g, (all, label) => {
				const ref = table[label.trim().toLowerCase()];
				return ref ? hold('<a href="' + mdEscapeHtml(ref.href) + '">' + mdEscapeHtml(label) + "</a>") : mdEscapeHtml(all);
			});
			// Hard line break: two trailing spaces or a trailing backslash.
			work = work.replace(/(?: {2,}|\\)\n/g, () => hold("<br>"));

			// Everything left is text.
			work = mdSafeText(work);
			// GFM emphasis set.
			work = work
				.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>")
				.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
				.replace(/__([^_]+)__/g, "<strong>$1</strong>")
				.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
				.replace(/(^|[^_\w])_([^_\n]+)_/g, "$1<em>$2</em>")
				.replace(/~~([^~]+)~~/g, "<del>$1</del>");

			let out = work;
			for (let guard = 0; guard < 10000; guard += 1) {
				const at = out.indexOf("\u0000");
				if (at < 0) break;
				const close = out.indexOf("\u0000", at + 1);
				if (close < 0) break;
				const index = Number(out.slice(at + 1, close));
				out = out.slice(0, at) + (slots[index] || "") + out.slice(close + 1);
			}
			return out;
		}

		function mdSplitRow(line) {
			let row = line.trim();
			if (row.startsWith("|")) row = row.slice(1);
			if (row.endsWith("|")) row = row.slice(0, -1);
			return row.split("|").map((cell) => cell.trim());
		}

		function mdIsBlockStart(line, next) {
			return (
				MD_FENCE.test(line) ||
				MD_ATX.test(line) ||
				MD_HR.test(line) ||
				MD_QUOTE.test(line) ||
				MD_ITEM.test(line) ||
				Boolean(next && /\|/.test(line) && MD_TABLE_DELIM.test(next))
			);
		}

		/** Render a list, recursing into nested items. */
		function mdList(lines, start, refs) {
			const first = MD_ITEM.exec(lines[start]);
			const base = first ? first[1].length : 0;
			const ordered = /^\s*\d+[.)]\s+/.test(lines[start]);
			const startAt = ordered ? Number(/^\s*(\d+)/.exec(lines[start])[1]) : 1;
			const items = [];
			let i = start;

			while (i < lines.length) {
				const match = MD_ITEM.exec(lines[i]);
				if (!match || match[1].length !== base) break;
				if (ordered !== /^\d+[.)]$/.test(match[2]) ) {
					if (!(ordered && /^\d+[.)]$/.test(match[2]))) break;
				}

				let body = match[3];
				let task = null;
				const taskMatch = MD_TASK.exec(body);
				if (taskMatch) {
					task = taskMatch[1].toLowerCase() === "x";
					body = taskMatch[2];
				}
				const chunk = [body];
				i += 1;

				// Continuation lines: more indented, or lazy text that is not a new block.
				while (i < lines.length) {
					const line = lines[i];
					if (!line.trim()) {
						// A blank line keeps the item open only if more indented text follows.
						if (lines[i + 1] && (/^\s+/.test(lines[i + 1]) || MD_ITEM.test(lines[i + 1]))) {
							if (/^\s+/.test(lines[i + 1])) {
								chunk.push("");
								i += 1;
								continue;
							}
						}
						break;
					}
					const indent = /^\s*/.exec(line)[0].length;
					if (indent > base) {
						chunk.push(line.replace(new RegExp("^\\s{0," + (base + 2) + "}"), ""));
						i += 1;
						continue;
					}
					if (mdIsBlockStart(line, lines[i + 1])) break;
					chunk.push(line.trim());
					i += 1;
				}

				items.push({ lines: chunk, task });
				// Skip the blank line that separates items.
				if (i < lines.length && !lines[i].trim()) {
					const nextItem = MD_ITEM.exec(lines[i + 1] || "");
					if (nextItem && nextItem[1].length === base) i += 1;
					else break;
				}
			}

			const inner = items
				.map((item) => {
					const nested = [];
					const text = [];
					for (const line of item.lines) {
						if (MD_ITEM.test(line) || MD_QUOTE.test(line)) nested.push(line);
						else text.push(line);
					}
					let html = text.length ? renderPlainMarkdown(text.join("\n"), refs) : "";
					if (nested.length) html += renderPlainMarkdown(nested.join("\n"), refs);
					if (item.task !== null) {
						const box =
							'<input type="checkbox" disabled' + (item.task ? " checked" : "") + ">";
						html = html.replace(/^<p>/, "<p>" + box + " ");
						if (html.indexOf("<p>") !== 0) html = box + " " + html;
					}
					// A leading single paragraph is unwrapped, the way Markdown lists
					// render; a nested list may follow it.
					const firstClose = html.indexOf("</p>");
					if (html.indexOf("<p>") === 0 && firstClose > 0 && html.indexOf("<p>", 3) < 0) {
						html = html.slice(3, firstClose) + html.slice(firstClose + 4);
					}
					return "<li>" + html + "</li>";
				})
				.join("");

			const tag = ordered ? "ol" : "ul";
			const attrs = ordered && startAt !== 1 ? ' start="' + startAt + '"' : "";
			return { html: "<" + tag + attrs + ">" + inner + "</" + tag + ">", end: i };
		}

		function renderPlainMarkdown(markdown, refs) {
			const collected = refs || {};
			const lines = String(markdown || "").replace(/\r\n?/g, "\n").split("\n");
			const out = [];
			let i = 0;

			while (i < lines.length) {
				const line = lines[i];

				if (!line.trim()) {
					i += 1;
					continue;
				}

				/* fenced code */
				const fence = MD_FENCE.exec(line);
				if (fence) {
					const mark = fence[1];
					const lang = mdFenceLang(fence[2]);
					const buf = [];
					i += 1;
					while (i < lines.length && !new RegExp("^\\s*" + mark).test(lines[i])) {
						buf.push(lines[i]);
						i += 1;
					}
					i += 1;
					out.push(
						'<pre class="kb-code"><code data-lang="' + mdEscapeHtml(lang) + '">' +
							mdEscapeHtml(buf.join("\n")) + "</code></pre>"
					);
					continue;
				}

				/* indented code block */
				if (/^(?: {4}|\t)/.test(line)) {
					const buf = [];
					while (i < lines.length && (/^(?: {4}|\t)/.test(lines[i]) || !lines[i].trim())) {
						buf.push(lines[i].replace(/^(?: {4}|\t)/, ""));
						i += 1;
					}
					while (buf.length && !buf[buf.length - 1].trim()) buf.pop();
					out.push('<pre class="kb-code"><code data-lang="text">' + mdEscapeHtml(buf.join("\n")) + "</code></pre>");
					continue;
				}

				/* ATX heading */
				const heading = MD_ATX.exec(line);
				if (heading) {
					const level = heading[1].length;
					out.push("<h" + level + ">" + mdInline(heading[2], collected) + "</h" + level + ">");
					i += 1;
					continue;
				}

				/* setext heading: text followed by === or --- */
				if (i + 1 < lines.length && MD_SETEXT.test(lines[i + 1]) && line.trim() && !mdIsBlockStart(line, lines[i + 1])) {
					const level = lines[i + 1].trim().startsWith("=") ? 1 : 2;
					out.push("<h" + level + ">" + mdInline(line.trim(), collected) + "</h" + level + ">");
					i += 2;
					continue;
				}

				/* thematic break */
				if (MD_HR.test(line)) {
					out.push("<hr>");
					i += 1;
					continue;
				}

				/* blockquote (nesting comes from recursion) */
				if (MD_QUOTE.test(line)) {
					const buf = [];
					while (i < lines.length && (MD_QUOTE.test(lines[i]) || (lines[i].trim() && !mdIsBlockStart(lines[i], lines[i + 1])))) {
						buf.push(lines[i].replace(MD_QUOTE, ""));
						i += 1;
					}
					out.push("<blockquote>" + renderPlainMarkdown(buf.join("\n"), collected) + "</blockquote>");
					continue;
				}

				/* GFM table */
				if (/\|/.test(line) && i + 1 < lines.length && MD_TABLE_DELIM.test(lines[i + 1])) {
					const head = mdSplitRow(line);
					const align = mdSplitRow(lines[i + 1]);
					i += 2;
					const body = [];
					while (i < lines.length && lines[i].trim() && /\|/.test(lines[i])) {
						body.push(mdSplitRow(lines[i]));
						i += 1;
					}
					const cell = (tag, text, idx) => {
						const a = (align[idx] || "").replace(/\s/g, "");
						let style = "";
						if (a.startsWith(":") && a.endsWith(":")) style = ' style="text-align:center"';
						else if (a.endsWith(":")) style = ' style="text-align:right"';
						else if (a.startsWith(":")) style = ' style="text-align:left"';
						return "<" + tag + style + ">" + mdInline(text, collected) + "</" + tag + ">";
					};
					let table = '<div class="table-wrap"><table><thead><tr>';
					head.forEach((c, idx) => {
						table += cell("th", c, idx);
					});
					table += "</tr></thead><tbody>";
					body.forEach((row) => {
						table += "<tr>";
						head.forEach((_, idx) => {
							table += cell("td", row[idx] || "", idx);
						});
						table += "</tr>";
					});
					table += "</tbody></table></div>";
					out.push(table);
					continue;
				}

				/* list */
				if (MD_ITEM.test(line)) {
					const listed = mdList(lines, i, collected);
					out.push(listed.html);
					i = listed.end > i ? listed.end : i + 1;
					continue;
				}

				/* paragraph */
				const buf = [];
				while (i < lines.length && lines[i].trim() && !mdIsBlockStart(lines[i], lines[i + 1])) {
					if (MD_SETEXT.test(lines[i]) && buf.length) break;
					buf.push(lines[i]);
					i += 1;
				}
				if (buf.length) {
					const text = buf.join("\n");
					out.push("<p>" + mdInline(text, collected) + "</p>");
				} else {
					i += 1;
				}
			}

			return out.join("\n");
		}

		/** Wire the node graph inside a rendered document. */
		function initNodeGraphs(root) {
			if (!root) return;
			root.querySelectorAll(".ng-node").forEach((node) => {
				if (node.dataset.bound) return;
				node.dataset.bound = "1";
				node.addEventListener("click", (e) => {
					e.stopPropagation();
					const id = node.getAttribute("data-detail");
					if (!id) return;
					const detail = root.querySelector('[id="' + id + '"]');
					if (!detail) return;
					const wasOpen = detail.classList.contains("show");
					const layer = node.closest(".ng-layer");
					if (layer) {
						layer.querySelectorAll(".ng-detail").forEach((d) => d.classList.remove("show"));
					}
					if (!wasOpen) detail.classList.add("show");
				});
			});
		}


		/**
		 * Scan the rendered body for elements that carry a border or a tinted
		 * background without being one of the known components. Such an element
		 * means a host stylesheet leaked in and the page reads cramped.
		 */
		function auditBodyStyles(root) {
			if (!root || !root.querySelectorAll) return [];
			const KNOWN = /\b(table|codeblock|figure|fig-|callout|toc|co-|collapse|cards|card-|quiz|qa-|q-|codeblock-head|pre|code|ch-meta|stats|st\b|hero|ng-|kb-)/;
			const found = [];
			const nodes = root.querySelectorAll(".kb-doc *");
			for (let i = 0; i < nodes.length; i++) {
				const el = nodes[i];
				const cls = (el.className && el.className.baseVal) || el.className || "";
				if (typeof cls !== "string") continue;
				if (KNOWN.test(cls)) continue;
				// Inline elements legitimately carry tinted backgrounds.
				if (!/^(div|details|section|article|aside|figure|blockquote)$/.test(el.tagName.toLowerCase())) continue;
				const cs = getComputedStyle(el);
				const bw = parseFloat(cs.borderTopWidth) || 0;
				const bg = cs.backgroundColor;
				const hasBg = bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent";
				if (bw > 0 || (hasBg && cs.borderRadius !== "0px")) {
					found.push(
						el.tagName.toLowerCase() +
							(cls ? "." + cls.split(/\s+/).join(".") : "") +
							" border=" + cs.borderTopWidth + " " + cs.borderTopStyle +
							" bg=" + bg +
							" radius=" + cs.borderRadius
					);
				}
				if (found.length >= 4) break;
			}
			return found;
		}

		/* ---------------------------------------------------------------
		   Data access
		   --------------------------------------------------------------- */

		async function api(path, options) {
			const opts = options || {};
			const init = {
				credentials: "same-origin",
				headers: Object.assign({ accept: "application/json" }, opts.headers || {}),
				method: opts.method || "GET",
			};
			// Every state-changing call carries the marker; deriving it from the
			// method means a POST without a body cannot silently lose it.
			if (opts.body !== undefined || opts.write || init.method !== "GET") {
				init.headers["x-mdb-write"] = "1";
			}
			if (opts.body !== undefined) {
				init.headers["content-type"] = "application/json";
				init.body = JSON.stringify(opts.body);
			}
			const res = await fetch(API + path, init);
			const body = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(body.error || "HTTP " + res.status);
			return body;
		}

		/* ---------------------------------------------------------------
		   Styles
		   --------------------------------------------------------------- */

		/* Inline so it shows even when the sheet failed to install. */
		const CSS_WARN_STYLE = {
			marginLeft: "8px",
			padding: "2px 8px",
			borderRadius: "4px",
			fontSize: "11px",
			fontWeight: 600,
			color: "#fff",
			background: "#c0392b",
			whiteSpace: "nowrap",
		};

		const CSS = /*__STYLES__*/"";

/* Styles are installed twice over: a constructed stylesheet where the root
		   can adopt one, plus a real <style> element. The element is the reliable
		   path — an adopted sheet can be accepted silently and still not apply. */
		let sharedSheet;

		function buildSheet() {
			try {
				if (typeof CSSStyleSheet === "function") {
					if (!sharedSheet) {
						sharedSheet = new CSSStyleSheet();
						sharedSheet.__kb = true;
					}
					// A hot module swap leaves the old sheet behind; re-sync it.
					sharedSheet.replaceSync(CSS);
					return sharedSheet;
				}
			} catch (e) {
				sharedSheet = null;
			}
			return sharedSheet;
		}

		function styleHost(root) {
			return root && root.head ? root.head : root;
		}

		function hasStyleTag(root) {
			const host = styleHost(root);
			return Boolean(host && host.querySelector && host.querySelector('style[data-kb="1"]'));
		}

		function findStyleTag(root) {
			const host = styleHost(root);
			return host && host.querySelector ? host.querySelector('style[data-kb="1"]') : null;
		}

		function stylesPresent(root) {
			if (!root) return false;
			if (hasStyleTag(root)) return true;
			try {
				const adopted = root.adoptedStyleSheets;
				if (adopted && Array.prototype.some.call(adopted, (sh) => sh && sh.__kb)) return true;
			} catch (e) {
				/* ignore */
			}
			return false;
		}

		/**
		 * Install the sheet into one document or shadow root.
		 *
		 * A hot module swap leaves the previous module's stylesheet behind. Its
		 * rules keep applying even for declarations the new CSS no longer makes,
		 * because a rule that is simply absent from the new sheet does not undo
		 * the old one. So stale sheets are dropped, not merely shadowed.
		 */
		function installStyles(root) {
			if (!root) return;
			const host = styleHost(root);
			const sheet = buildSheet();

			// 1) Adopt the current sheet, dropping any sheet left by an earlier build.
			if (root !== host && "adoptedStyleSheets" in root) {
				if (sheet) {
					try {
						const current = Array.prototype.slice.call(root.adoptedStyleSheets || []);
						const kept = current.filter((sh) => sh === sheet || !(sh && sh.__kb));
						if (kept.indexOf(sheet) < 0) kept.push(sheet);
						if (kept.length !== current.length || current.indexOf(sheet) < 0) {
							root.adoptedStyleSheets = kept;
						}
					} catch (e) {
						/* the <style> element below still covers us */
					}
				}
			}

			// 2) Keep exactly one <style> element, holding the current CSS.
			if (host && host.querySelectorAll && host.removeChild) {
				const tags = host.querySelectorAll('style[data-kb="1"]');
				const first = tags[0];
				for (let i = 1; i < tags.length; i += 1) tags[i].remove();
				if (first) {
					if (first.textContent !== CSS) first.textContent = CSS;
				} else {
					const el = document.createElement("style");
					el.setAttribute("data-kb", "1");
					el.textContent = CSS;
					host.appendChild(el);
				}
			}
		}

		function injectStyles() {
			installStyles(document);
		}

		/**
		 * A slot may render inside a shadow root, where a sheet installed on the
		 * document never reaches it. Install into whatever root the node lives in,
		 * and keep the document sheet too so portalled layers are covered.
		 */
		function injectStylesInto(node) {
			if (!node || !node.getRootNode) return;
			let root;
			try {
				root = node.getRootNode();
			} catch (e) {
				return;
			}
			if (root && root !== document && root.querySelector) installStyles(root);
			installStyles(document);
		}

		const attachStyles = (el) => {
			if (el) injectStylesInto(el);
		};

		injectStyles();

		/* ---------------------------------------------------------------
		   Sidebar icon
		   --------------------------------------------------------------- */

		function KnowledgeIcon(props) {
			const size = (props && props.size) || 18;
			return h(
				"svg",
				{
					width: size,
					height: size,
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					strokeWidth: 1.7,
					strokeLinecap: "round",
					strokeLinejoin: "round",
					"aria-hidden": "true",
				},
				h("path", { d: "M4 5.5A1.5 1.5 0 0 1 5.5 4H10v16H5.5A1.5 1.5 0 0 1 4 18.5Z" }),
				h("path", { d: "M20 5.5A1.5 1.5 0 0 0 18.5 4H14v16h4.5a1.5 1.5 0 0 0 1.5-1.5Z" }),
				h("path", { d: "M7 8h1.5M7 11h1.5M15.5 8H17M15.5 11H17" })
			);
		}

		/* ---------------------------------------------------------------
		   Settings drawer
		   --------------------------------------------------------------- */

		function KnowledgeSettingsSection(props) {
			const pickDirectory = props && props.pickDirectory;
			const t = props && props.t ? props.t : (key) => key;

			const [cfg, setCfg] = useState({
				mode: "local",
				local: { name: "", path: "" },
				repo: { url: "" },
				refresh: { interval: 30 },
			});
			const [keyInfo, setKeyInfo] = useState(null);
			const [checking, setChecking] = useState(false);
			const [checkResult, setCheckResult] = useState(null);
			const [copied, setCopied] = useState(false);
			const [busy, setBusy] = useState(false);
			const [msg, setMsg] = useState(null);
			const [loading, setLoading] = useState(true);

			/** Last path segment, used as the display name. */
			const pathName = (p) => String(p || "").split("/").filter(Boolean).pop() || "";

			useEffect(() => {
				let alive = true;
				(async () => {
					try {
						const next = await api("/config");
						if (!alive) return;
						setCfg({
							mode: next.mode || "local",
							local: next.local || { name: "", path: "" },
							repo: next.repo || { url: "" },
							refresh: next.refresh || { interval: 30 },
						});
						setKeyInfo(next.key || null);
					} catch (e) {
						if (alive) setMsg({ kind: "error", text: t("loadFailed") + (e && e.message ? e.message : e) });
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
				};
			}, [t]);

			/** Write the source settings. */
			const persist = useCallback(
				async (next) => {
					setBusy(true);
					setMsg(null);
					try {
						const out = await api("/config", { method: "POST", body: next });
						const incomplete = out && out.notice;
						setCfg({
							mode: out.mode || next.mode,
							local: out.local || next.local,
							repo: out.repo || next.repo,
							refresh: out.refresh || next.refresh,
						});
						setKeyInfo(out.key || keyInfo);
						// The panel keeps its open document and scroll in module scope;
						// a source change makes those meaningless, so it is told to reset.
						view.sourceChanged = true;
						// The change is already in effect and visible in the controls, so
						// only an incomplete source needs saying out loud.
						setMsg(incomplete ? { kind: "notice", text: incomplete } : null);
					} catch (e) {
						setMsg({ kind: "error", text: t("saveFailed") + (e && e.message ? e.message : e) });
					} finally {
						setBusy(false);
					}
				},
				[keyInfo, t]
			);

			/** Copy the public half; the key itself is never printed on the page. */
			const copyKey = async () => {
				const text = (keyInfo && keyInfo.publicKey) || "";
				if (!text) return;
				try {
					if (navigator.clipboard && navigator.clipboard.writeText) {
						await navigator.clipboard.writeText(text);
					} else {
						const box = document.createElement("textarea");
						box.value = text;
						box.style.position = "fixed";
						box.style.opacity = "0";
						document.body.appendChild(box);
						box.select();
						document.execCommand("copy");
						document.body.removeChild(box);
					}
					setCopied(true);
					setTimeout(() => setCopied(false), 1800);
				} catch (e) {
					setMsg({ kind: "error", text: t("copyFailed") });
				}
			};

			/** Ask the Host to probe gh/git and the repository's read/write reach. */
			const runCheck = async () => {
				setChecking(true);
				setCheckResult(null);
				try {
					const out = await api("/check", { method: "POST" });
					setCheckResult(out);
				} catch (e) {
					setMsg({ kind: "error", text: t("checkFailed") + (e && e.message ? e.message : e) });
				} finally {
					setChecking(false);
				}
			};

			const pickLocal = async () => {
				if (!pickDirectory) return;
				try {
					const dir = await pickDirectory();
					if (!dir) return;
					const next = { ...cfg, local: { name: pathName(dir), path: dir } };
					setCfg(next);
					await persist(next);
				} catch (e) {
					setMsg({ kind: "error", text: t("pickFailed") + (e && e.message ? e.message : e) });
				}
			};

			/** One settings row: label block on the left, control on the right.
			 *  A note that does not fit beside the control spans the whole row. */
			const row = (title, description, control, note) =>
				h(
					"div",
					{ className: "kb-row-wrap" },
					h(
						"div",
						{ className: "kb-row" },
						h(
							"div",
							{ className: "kb-row-text" },
							h("div", { className: "kb-row-title" }, title),
							description ? h("div", { className: "kb-row-desc" }, description) : null
						),
						h("div", { className: "kb-row-control" }, control)
					),
					note ? h("div", { className: "kb-row-note" }, note) : null
				);

			/**
			 * One line per probe. The block is tinted as a whole: red when the
			 * repository cannot be read, blue when it can be read but not
			 * written, green when both work. A missing write permission is a
			 * normal state for a read-only deploy key, not a failure.
			 */
			const checkSummary = (result, tr) => {
				const readOk = Boolean(result.read && result.read.ok);
				const writeOk = Boolean(result.write && result.write.ok);
				const tone = !readOk ? "blocked" : writeOk ? "good" : "readonly";
				const line = (label, value, text) =>
					h(
						"div",
						{ className: "kb-check-line" },
						h("span", { className: "kb-check-name" }, label),
						h("span", { className: "kb-check-value" }, value),
						text ? h("span", { className: "kb-check-text" }, text) : null
					);
				const flag = (ok) => (ok === true ? "✓" : ok === false ? "✗" : "·");
				return h(
					"div",
					{ className: "kb-check", "data-tone": tone },
					line(
						tr("checkGit"),
						flag(result.git && result.git.installed),
						result.git && result.git.installed ? result.git.version : tr("notInstalled")
					),
					line(
						tr("checkGh"),
						flag(result.gh && result.gh.installed),
						result.gh && result.gh.installed
							? result.gh.version + (result.gh.authed ? " · " + (result.gh.user || tr("loggedIn")) : " · " + tr("notLoggedIn"))
							: tr("notInstalled")
					),
					line(tr("checkRead"), flag(result.read && result.read.ok), (result.read && result.read.message) || ""),
					line(tr("checkWrite"), flag(result.write && result.write.ok), (result.write && result.write.message) || "")
				);
			};

			const mode = cfg.mode;
			const isRepo = mode === "repo";
			const target = repoFromUrl(cfg.repo.url);
			const key = keyInfo || {};

			return h(
				"div",
				{ className: "kb-section", ref: attachStyles },
				h("h3", { className: "kb-section-title" }, t("settingsTitle")),
				h("p", { className: "kb-section-intro" }, t("settingsIntro")),

				h(
					"div",
					{ className: "kb-rows" },
					row(
						t("modeHeading"),
						null,
						h(
							"select",
							{
								className: "kb-input kb-select",
								value: mode,
								disabled: Boolean(busy),
								onChange: (e) => {
									const next = { ...cfg, mode: e.target.value };
									setCfg(next);
									void persist(next);
								},
							},
							[
								["local", t("modeLocal")],
								["repo", t("modeRepo")],
							].map((pair) => h("option", { key: pair[0], value: pair[0] }, pair[1]))
						)
					),

					row(
						t("refreshHeading"),
						t("refreshDesc"),
						h(
							"div",
							{ className: "kb-row-control" },
							h(
								"select",
								{
									className: "kb-input kb-select kb-interval",
									value: String(cfg.refresh && cfg.refresh.interval ? cfg.refresh.interval : 0),
									disabled: Boolean(busy),
									onChange: (e) => {
										const interval = Number(e.target.value);
										const next = { ...cfg, refresh: { interval } };
										setCfg(next);
										void persist(next);
									},
								},
								[
									["0", t("refreshOff")],
									["10", t("refresh10")],
									["30", t("refresh30")],
									["60", t("refresh60")],
									["120", t("refresh120")],
								].map((pair) => h("option", { key: pair[0], value: pair[0] }, pair[1]))
							)
						)
					),

					mode === "local"
						? row(
								t("localHeading"),
								t("localDesc"),
								h(
									"div",
									{ className: "kb-row-control" },
									h("input", {
										className: "kb-input kb-path",
										placeholder: t("pathPlaceholder"),
										value: cfg.local.path,
										onChange: (e) =>
											setCfg({ ...cfg, local: { name: pathName(e.target.value), path: e.target.value } }),
										onBlur: () => void persist(cfg),
									}),
									h(
										"button",
										{ type: "button", className: "kb-btn", onClick: () => void pickLocal() },
										t("pickDirectory")
									)
								)
						  )
						: null,

					isRepo
						? row(
								t("repoHeading"),
								t("repoDesc"),
								h("input", {
									className: "kb-input kb-repo",
									placeholder: "https://github.com/owner/repo",
									value: cfg.repo.url,
									onChange: (e) => setCfg({ ...cfg, repo: { url: e.target.value } }),
									onBlur: () => void persist(cfg),
								}),
								cfg.repo.url.trim() && !target ? t("repoInvalid") : null
						  )
						: null,

					// The key is generated on first use and shown only as a
					// fingerprint: it is meant to be pasted into GitHub, not read.
					isRepo
						? row(
								t("deployKeyHeading"),
								null,
								h(
									"div",
									{ className: "kb-row-control" },
									h(
										"span",
										{ className: "kb-keyprint", title: key.fingerprint || "" },
										key.fingerprint || (key.generated === false ? t("keyMissing") : t("keyGenerating"))
									),
									h(
										"button",
										{
											type: "button",
											className: "kb-btn",
											disabled: !key.publicKey,
											onClick: () => void copyKey(),
										},
										copied ? t("copied") : t("copyKey")
									)
								),
								t("deployKeyHint")
						  )
						: null,

					isRepo
						? row(
								t("checkHeading"),
								null,
								h(
									"button",
									{
										type: "button",
										className: "kb-btn",
										disabled: checking,
										onClick: () => void runCheck(),
									},
									checking ? t("checking") : t("checkRun")
								),
								checkResult ? checkSummary(checkResult, t) : null
						  )
						: null
				),

				msg ? h("div", { className: "kb-msg", "data-kind": msg.kind }, msg.text) : null
			);
		}

		/* ---------------------------------------------------------------
		   Session view state
		   Survives switching panels (module scope) and is cleared by a page
		   reload, which is what a DSH restart does.
		   --------------------------------------------------------------- */

		const view = { dir: "", file: "", scrollTop: 0, mode: "html" };

		/* ---------------------------------------------------------------
		   Directory picker — Finder-style columns, one per level
		   --------------------------------------------------------------- */

		function splitPath(path) {
			return String(path || "").split("/").filter(Boolean);
		}

		function DirectoryPicker(props) {
			const { startPath, focusPath, onPickFile, onClose, t } = props;

			const [levels, setLevels] = useState([]);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			const columnsRef = useRef(null);

			const loadLevel = useCallback(async (index, path) => {
				setBusy(true);
				setError(null);
				try {
					const out = await api("/browse?path=" + encodeURIComponent(path || ""), { write: true });
					setLevels((prev) => {
						const next = prev.slice(0, index);
						next.push({ path: out.path, entries: out.entries, selected: null });
						return next;
					});
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
				} finally {
					setBusy(false);
				}
			}, []);

			/** Everything before the last slash. */
			const dirOf = (p) => {
				const parts = String(p || "").split("/").filter(Boolean);
				parts.pop();
				return "/" + parts.join("/");
			};

			/**
			 * Open on the document that is already being read, not on the root:
			 * the reader is going back to where they were, so the picker should
			 * already be showing that folder with the file highlighted.
			 *
			 * Levels are rebuilt from the configured root down, so the ancestor
			 * columns appear the way they would after clicking through.
			 */
			const openAt = useCallback(
				async (root, focus) => {
					if (!focus) {
						await loadLevel(0, root || "");
						return;
					}
					const dir = dirOf(focus);
					const prefix = String(root || "").replace(/\/+$/, "");
					const inside = prefix && (dir === prefix || dir.startsWith(prefix + "/"));
					if (!inside) {
						// Outside the configured root: show that folder itself.
						await loadLevel(0, dir);
						return;
					}
					const rest = dir.slice(prefix.length).split("/").filter(Boolean);
					await loadLevel(0, prefix);
					let walked = prefix;
					for (let i = 0; i < rest.length; i += 1) {
						walked += "/" + rest[i];
						await loadLevel(i + 1, walked);
						setLevels((prev) => {
							const next = prev.slice();
							if (next[i]) next[i] = { ...next[i], selected: walked };
							return next;
						});
					}
				},
				[loadLevel]
			);

			useEffect(() => {
				void openAt(startPath || "", focusPath || "");
			}, [openAt, startPath, focusPath]);

			const enterDir = useCallback(
				async (index, entry) => {
					setLevels((prev) => {
						const next = prev.slice(0, index + 1);
						next[index] = { ...next[index], selected: entry.path };
						return next;
					});
					await loadLevel(index + 1, entry.path);
					// Keep the newest column in view.
					requestAnimationFrame(() => {
						const el = columnsRef.current;
						if (el) el.scrollLeft = el.scrollWidth;
					});
				},
				[loadLevel]
			);

			const goUp = useCallback(() => {
				setLevels((prev) => (prev.length > 1 ? prev.slice(0, prev.length - 1) : prev));
			}, []);

			useEffect(() => {
				const onKey = (e) => {
					if (e.key === "Escape") onClose();
				};
				window.addEventListener("keydown", onKey);
				return () => window.removeEventListener("keydown", onKey);
			}, [onClose]);

			const deepest = levels.length ? levels[levels.length - 1] : null;

			const column = (level, index) =>
				h(
					"div",
					{ className: "kb-col", key: "col" + index },
					level.entries.length
						? level.entries.map((entry) =>
								entry.kind === "dir"
									? h(
											"button",
											{
												key: entry.path,
												type: "button",
												className: "kb-pick-row",
												"data-on": level.selected === entry.path ? "1" : undefined,
												onClick: () => void enterDir(index, entry),
											},
											h("span", { className: "kb-pick-icon" }, "📁"),
											h("span", { className: "kb-pick-name" }, entry.name),
											h("span", { className: "kb-pick-arrow" }, "›")
									  )
									: h(
											"button",
											{
												key: entry.path,
												type: "button",
												className: "kb-pick-row kb-pick-file",
												// The document already open stays marked, so coming
												// back to the picker shows where the reader is.
												"data-on": focusPath === entry.path ? "1" : undefined,
												onClick: () => onPickFile(entry.path, level.path),
											},
											h("span", { className: "kb-pick-icon" }, "📄"),
											h("span", { className: "kb-pick-name" }, entry.name),
											h(
												"span",
												{ className: "kb-pick-size" },
												Math.max(1, Math.round((entry.size || 0) / 1024)) + " KB"
											)
									  )
						  )
						: h("div", { className: "kb-pick-empty" }, t("noSubdir"))
				);

			return h(
				"div",
				{
					className: "kb-scrim",
					onMouseDown: (e) => {
						if (e.target === e.currentTarget) onClose();
					},
				},
				h(
					"div",
					{ className: "kb-modal", role: "dialog", "aria-label": t("pickerTitle") },
					h(
						"div",
						{ className: "kb-modal-head" },
						h("span", { className: "kb-modal-glyph" }, "📂"),
						h("span", { className: "kb-modal-title" }, t("pickerTitle")),
						h("span", { className: "kb-grow" }),
						h(
							"button",
							{
								type: "button",
								className: "kb-icon-btn",
								title: t("up"),
								disabled: levels.length < 2,
								onClick: goUp,
							},
							"↑"
						),
						h(
							"button",
							{
								type: "button",
								className: "kb-icon-btn",
								title: t("rescan"),
								disabled: busy,
								onClick: () => void loadLevel(0, levels.length ? levels[0].path : startPath || ""),
							},
							"⟳"
						),
						h("button", { type: "button", className: "kb-btn", onClick: onClose }, t("cancel"))
					),
					error ? h("div", { className: "kb-pick-error" }, error) : null,
					h(
						"div",
						{ className: "kb-cols", ref: columnsRef },
						levels.length
							? levels.map(column)
							: h("div", { className: "kb-col" }, h("div", { className: "kb-pick-empty" }, t("loading")))
					),
				)
			);
		}

		/* ---------------------------------------------------------------
		   Central page — document viewer
		   --------------------------------------------------------------- */

		/** owner/repo from a GitHub URL, or null. */
		function repoFromUrl(value) {
			const text = String(value || "").trim();
			if (!text) return null;
			const https = /^https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/[^?#]*)?(?:[?#].*)?$/.exec(text);
			const ssh = /^git@github\.com:([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/.exec(text);
			const hit = https || ssh;
			if (!hit) return null;
			return { owner: hit[1], repo: hit[2].replace(/\.git$/, "") };
		}

		/** Every document path the current source exposes. */
		function treePaths(data) {
			const out = [];
			for (const root of (data && data.roots) || []) {
				for (const file of root.files || []) out.push(file.path);
			}
			return out;
		}

		/** A document's display name: its file name without the extension. */
		function docTitle(entry) {
			if (!entry) return "";
			const name = entry.name || String(entry.rel || entry.path || "").split("/").pop() || "";
			return name.replace(/\.md$/i, "");
		}

		/* ---- In-document anchors ----
		   The tutorial pages carry a 目录 card whose links point at `#ch0`… and
		   `#case-a`…, but the renderer emits no heading ids, so nothing handled
		   them. Resolve the link against the section list instead of the DOM: in
		   HTML mode a chapter link switches sections, and in Markdown mode the
		   whole document is on screen so it just scrolls. */

		const ANCHOR_CH = /^ch-?(\d+)$/i;
		const ANCHOR_CASE = /^case-?([a-z])$/i;

		/** Lowercase, punctuation collapsed — good enough to compare an id to a title. */
		function anchorSlug(text) {
			return String(text || "")
				.toLowerCase()
				.replace(/[^\p{L}\p{N}]+/gu, "-")
				.replace(/^-+|-+$/g, "");
		}

		/** Which section an anchor points at; -1 when nothing matches. */
		function sectionForAnchor(id, sections) {
			const ch = ANCHOR_CH.exec(id);
			if (ch) {
				const n = ch[1];
				const re = new RegExp("^ch\\." + n + "(?![0-9])", "i");
				return sections.findIndex((section) => re.test(String(section.title || "").trim()));
			}
			const cs = ANCHOR_CASE.exec(id);
			if (cs) {
				const letter = cs[1].toUpperCase();
				const re = new RegExp("^案例\\s*" + letter, "i");
				return sections.findIndex((section) => re.test(String(section.title || "").trim()));
			}
			const want = anchorSlug(id);
			if (!want) return -1;
			return sections.findIndex((section) => {
				const slug = anchorSlug(section.title);
				return slug === want || slug.indexOf(want + "-") === 0;
			});
		}

		/** Instant scroll of the reading column to one element. */
		function scrollViewTo(root, el) {
			if (!root || !el) return;
			const top =
				el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
			root.scrollTop = Math.max(0, top - 20);
		}

		/** Bind the delegated anchor handler once per reading column. */
		function wireDocAnchors(root, getCtx) {
			if (!root || root.__kbAnchors) return;
			root.__kbAnchors = true;
			root.addEventListener("click", (event) => {
				const target = event.target;
				const link = target && target.closest ? target.closest('a[href^="#"]') : null;
				if (!link) return;
				// An in-document jump is ours to handle; the host must not treat
				// the href as a route change.
				event.preventDefault();
				const context = getCtx() || {};
				// The element the listener is bound to, not one remembered during
				// render: a re-render replaces the column, and scrolling the old
				// node would do nothing.
				const viewRoot = root;
				let id = String(link.getAttribute("href") || "").slice(1);
				try {
					id = decodeURIComponent(id);
				} catch (e) {
					/* keep the raw value */
				}
				if (!id) return;

				// 1) Something on the page already owns this id.
				let local = null;
				try {
					local = viewRoot.querySelector('[id="' + id.replace(/"/g, '\\"') + '"]');
				} catch (e) {
					local = null;
				}
				if (local) {
					scrollViewTo(viewRoot, local);
					return;
				}

				// 2) It names a chapter of this document.
				const sections = context.sections || [];
				const at = sectionForAnchor(id, sections);
				if (at < 0) return;

				if (context.mode === "html") {
					// Only one `#` section is on screen at a time, so jumping to
					// another chapter means switching to it.
					if (context.gotoSection) context.gotoSection(at, -1);
					return;
				}

				// 3) Markdown renders the whole file: scroll to that heading.
				const title = String((sections[at] && sections[at].title) || "").trim();
				if (!title) return;
				const heads = viewRoot.querySelectorAll("h1, h2, h3, h4, h5, h6");
				for (let i = 0; i < heads.length; i += 1) {
					if (String(heads[i].textContent || "").trim().indexOf(title) === 0) {
						scrollViewTo(viewRoot, heads[i]);
						return;
					}
				}
			});
		}

		function KnowledgePage(props) {
			const t = props && props.t ? props.t : (key) => key;

			const [tree, setTree] = useState(null);
			const [cssOk, setCssOk] = useState(true);
			const [styleAudit, setStyleAudit] = useState([]);
			const [config, setConfig] = useState(null);
			const [doc, setDoc] = useState(null);
			const [docError, setDocError] = useState(null);
			const [mode, setMode] = useState(view.mode);
			const [pickerOpen, setPickerOpen] = useState(false);
			const [syncing, setSyncing] = useState(false);
			const [syncNotice, setSyncNotice] = useState("");
			const [error, setError] = useState(null);

			const viewRef = useRef(null);
			const generationRef = useRef(0);
			const restored = useRef(false);
			const booted = useRef(false);
			// The anchor handler outlives any single render, so it reads the live
			// section list through this box instead of a captured closure value.
			const anchorCtx = useRef({});

			const setViewNode = useCallback((el) => {
				viewRef.current = el;
				if (el) wireDocAnchors(el, () => anchorCtx.current);
			}, []);

			const loadConfig = useCallback(async () => {
				try {
					setConfig(await api("/config"));
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
				}
			}, []);

			/** Drop the open document and go back to a clean, empty view. */
			const resetDocument = useCallback(() => {
				view.file = "";
				view.scrollTop = 0;
				setDoc(null);
				setDocError(null);
				setSectionIndex(0);
				setActiveBlock(-1);
				if (viewRef.current) viewRef.current.scrollTop = 0;
			}, []);

			const refresh = useCallback(async (force) => {
				try {
					const data = await api("/tree" + (force ? "?refresh=1" : ""));
					setTree(data);
					if (data) generationRef.current = data.generation;
					setError(data.error || null);
					// Switching the source (GitHub repo <-> local folder) leaves
					// view.file pointing at a path that no longer exists. Drop it
					// instead of open()ing it and reporting a missing file.
					if (view.file && treePaths(data).indexOf(view.file) < 0) resetDocument();
					return data;
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
					return null;
				}
			}, [resetDocument]);

			const loadFile = useCallback(async (path, restoreScroll) => {
				view.file = path;
				setDocError(null);
				try {
					const data = await api("/file?path=" + encodeURIComponent(path));
					setDoc(data);
					requestAnimationFrame(() => {
						const el = viewRef.current;
						if (el) {
							el.scrollTop = restoreScroll ? view.scrollTop : 0;
							if (!restoreScroll) view.scrollTop = 0;
							initNodeGraphs(el);
							PiMD.initCopy(el);
						}
					});
				} catch (e) {
					setDoc(null);
					setDocError(e && e.message ? e.message : String(e));
				}
			}, []);

			// A stable prefix keeps generated ids unique inside one document.
			const docPrefix = useMemo(
				() => "kb-" + String((doc && doc.name) || "doc").replace(/[^\w]/g, ""),
				[doc]
			);

			/* ---- Markdown mode: a plain preview, our tags removed ---- */
			const markdownHtml = useMemo(() => {
				if (!doc) return "";
				try {
					const plain = stripCustomTags(doc.content);
					// Reference definitions may live anywhere in the file, so they are
					// collected before rendering and passed down.
					const collected = mdCollectRefs(String(plain).split("\n"));
					// Not PiMD: that one demotes headings and rewrites the opening
					// quote, which is wrong for a faithful Markdown preview.
					return (
						frontmatterHtml(parseFrontmatter(doc.content), true) +
						renderPlainMarkdown(collected.lines.join("\n"), collected.refs)
					);
				} catch (e) {
					return "<p class='kb-err'>渲染失败：" + PiMD.esc(e && e.message ? e.message : e) + "</p>";
				}
			}, [doc, docPrefix]);

			/* ---- HTML mode: split on `#`, then collapse on `##` ---- */
			const sections = useMemo(() => {
				if (!doc) return [];
				try {
					const meta = parseFrontmatter(doc.content);
					const header = frontmatterHtml(meta, false);
					return splitSections(doc.content).map((section, index) => {
						const blocks = splitBlocks(section.lines);
						// A hero section lost its `#` heading to the section split;
						// put it back so renderHero can promote it to the h1.
						const isHero = /^\s*<!--\s*hero\b/.test(section.lines.join("\n"));
						if (isHero && blocks.length) {
							// The heading must sit INSIDE the hero block so renderHero
							// can promote it to h1; insert after the open marker.
							const lines = blocks[0].lines;
							const markerAt = lines.findIndex((l) => /^\s*<!--\s*hero\b/.test(l));
							const at = markerAt >= 0 ? markerAt + 1 : 0;
							lines.splice(at, 0, "# " + section.title);
						}
						const mapped = blocks.map((block, blockIndex) => ({
								title: block.title,
							html: PiMD.render(block.lines.join("\n"), {
								prefix: docPrefix + "-s" + index + "b" + blockIndex,
								pid: docPrefix + "-s" + index + "b" + blockIndex,
							}),
						}));

						return {
							title: section.title || (index === 0 && meta && meta.title ? meta.title : ""),
							index: index,
							isHero: isHero,
							// Kept apart from the blocks: a block's heading is rendered
							// by the wrapping <details>, so injecting the header into a
							// block body would put it *below* that heading.
							header: index === 0 ? header : "",
							blocks: mapped,
						};
					});
				} catch (e) {
					return [
						{
							title: "",
							index: 0,
							blocks: [
								{
									title: "",
									html: "<p class='kb-err'>渲染失败：" + PiMD.esc(e && e.message ? e.message : e) + "</p>",
								},
							],
						},
					];
				}
			}, [doc, docPrefix]);

			/** Every document, in the order the tree lists them. */
			const allFiles = useMemo(() => {
				const out = [];
				for (const root of (tree && tree.roots) || []) {
					for (const entry of root.files || []) out.push(entry);
				}
				return out;
			}, [tree]);

			const nextDoc = useMemo(() => {
				if (!doc || !doc.path) return null;
				const at = allFiles.findIndex((entry) => entry.path === doc.path);
				return at >= 0 ? allFiles[at + 1] || null : null;
			}, [allFiles, doc]);

			const [sectionIndex, setSectionIndex] = useState(0);
			const [activeBlock, setActiveBlock] = useState(-1);
			const activeSection = sections[sectionIndex] || sections[0] || null;

			// The scroll spy writes the same state the nav writes, so both have to
			// agree on the current block without waiting for a render.
			const blockRef = useRef(-1);
			const spyRaf = useRef(0);

			const markBlock = useCallback((blockIndex) => {
				if (blockRef.current === blockIndex) return;
				blockRef.current = blockIndex;
				setActiveBlock(blockIndex);
			}, []);

			/**
			 * Highlight the subsection the reader is inside. The blocks are the
			 * ## cards of the section on screen, and "inside" means the last card
			 * whose top has passed the reading line — the same judgement a点击
			 * makes, so the nav reacts identically either way.
			 */
			const syncOutline = useCallback(
				(root) => {
					if (!root || !root.querySelectorAll) return;
					const nodes = root.querySelectorAll("[data-block]");
					if (!nodes.length) {
						markBlock(-1);
						return;
					}
					const line = root.scrollTop + 140;
					let found = -1;
					for (let i = 0; i < nodes.length; i += 1) {
						if (nodes[i].offsetTop <= line) found = Number(nodes[i].getAttribute("data-block"));
						else break;
					}
					// A short last card can never reach the line, so the bottom of
					// the page always belongs to it.
					if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) {
						found = Number(nodes[nodes.length - 1].getAttribute("data-block"));
					}
					markBlock(found);
				},
				[markBlock]
			);

			/** Switch sections with a fade; land instantly, never smooth-scroll. */
			const gotoSection = useCallback((index, blockIndex) => {
				setSectionIndex(index);
				blockRef.current = blockIndex;
				setActiveBlock(blockIndex);
				view.scrollTop = 0;
				if (viewRef.current) viewRef.current.scrollTop = 0;
				if (blockIndex < 0) return;
				requestAnimationFrame(() => {
					const root = viewRef.current;
					if (!root) return;
					const el = root.querySelector('[data-block="' + blockIndex + '"]');
					if (!el) return;
					el.open = true;
					// Measured against the scroller, not offsetTop: offsetTop is
					// relative to the nearest positioned ancestor, which includes the
					// panel header and put the landing point past the title.
					const top =
						el.getBoundingClientRect().top -
						root.getBoundingClientRect().top +
						root.scrollTop;
					// Clear the card's own top padding so the whole title shows.
					root.scrollTop = Math.max(0, top - 20);
				});
			}, []);

			/**
			 * Where the footer button leads: the next `#` section of this document
			 * first, and only past the last one does it move to the next document.
			 * Stopping at a document boundary alone would skip the sections in
			 * between.
			 */
			const nextStop = useMemo(() => {
				if (!doc) return null;
				const after = sectionIndex + 1;
				if (after < sections.length) {
					const section = sections[after];
					return {
						kind: "section",
						index: after,
						title: (section && section.title) || "§" + (after + 1),
					};
				}
				return nextDoc ? { kind: "doc", path: nextDoc.path, title: docTitle(nextDoc) } : null;
			}, [doc, sections, sectionIndex, nextDoc]);

			/** The mirror of nextStop: the previous section, else the previous file. */
			const prevStop = useMemo(() => {
				if (!doc) return null;
				const before = sectionIndex - 1;
				if (before >= 0) {
					const section = sections[before];
					return {
						kind: "section",
						index: before,
						title: (section && section.title) || "§" + (before + 1),
					};
				}
				if (!doc.path) return null;
				const at = allFiles.findIndex((entry) => entry.path === doc.path);
				const before2 = at > 0 ? allFiles[at - 1] : null;
				return before2 ? { kind: "doc", path: before2.path, title: docTitle(before2) } : null;
			}, [doc, sections, sectionIndex, allFiles]);

			anchorCtx.current = {
				sections,
				sectionIndex,
				mode,
				gotoSection,
			};

			// A new document starts at its own beginning, which is not where the
			// previous one was left: the section index is per document.
			const docPath = doc && doc.path ? doc.path : "";
			useEffect(() => {
				setSectionIndex(0);
				blockRef.current = -1;
				setActiveBlock(-1);
				view.scrollTop = 0;
			}, [docPath]);

			// Which commit the clone sits on, for the header chip.
			const head = (tree && tree.head) || null;
			const commit = head && head.commit ? head.commit : "";
			const shortCommit = commit ? commit.slice(0, 7) : "";

			const html = useMemo(() => {
				if (!activeSection) return "";
				const rendered = activeSection.blocks
					.map((block, blockIndex) =>
						block.title
							? '<details class="kb-block" data-block="' + blockIndex + '" open><summary><h3>' +
							  PiMD.inline(block.title) +
							  '</h3></summary><div class="kb-block-body">' +
							  block.html +
							  "</div></details>"
							: '<div class="kb-block-body">' + block.html + "</div>"
					)
					.join("\n");
				// Title first, then the metadata card, then the blocks.
				return (
					(activeSection.title && !activeSection.isHero
						? '<div class="kb-section-head"><h2>' +
						  PiMD.inline(activeSection.title) +
						  "</h2></div>\n"
						: "") +
					(activeSection.header || "") +
					rendered
				);
			}, [activeSection]);

			useEffect(() => {
				if (mode === "html") {
					requestAnimationFrame(() => {
						initNodeGraphs(viewRef.current);
						PiMD.initCopy(viewRef.current);
						setStyleAudit(auditBodyStyles(viewRef.current));
					});
				}
			}, [mode, html]);

			// Confirm the sheet actually reached this root. A silently ignored
			// adoptedStyleSheets assignment would otherwise render an unstyled page.
			useEffect(() => {
				let ok = false;
				const probe = (root) => {
					if (!root) return false;
					try {
						if (root.querySelector && root.querySelector('style[data-kb="1"]')) return true;
						if (root.adoptedStyleSheets &&
							Array.prototype.some.call(root.adoptedStyleSheets, (sh) => sh && sh.__kb)) return true;
					} catch (e) {
						return false;
					}
					return false;
				};
				try {
					const node = viewRef.current;
					const root = node && node.getRootNode ? node.getRootNode() : document;
					ok = probe(root);
					if (!ok) {
						const target = root && root.querySelector ? root : document;
						installStyles(target);
						// Only accept the document sheet when the slot really lives in it;
						// otherwise a shadow root would stay unstyled while we report OK.
						ok = probe(target) || (target === document && probe(document));
					}
				} catch (e) {
					ok = false;
				}
				setCssOk(Boolean(ok));
			}, [doc, mode]);

			// Boot: restore the previously open document, or ask for a directory.
			// Runs after every render; the flag is only set by a settings save.
			useEffect(() => {
				if (!view.sourceChanged) return;
				view.sourceChanged = false;
				resetDocument();
				void refresh(true);
			});

			useEffect(() => {
				if (booted.current) return;
				booted.current = true;
				void loadConfig();
				void refresh(false).then((data) => {
					if (view.file) {
						restored.current = true;
						void loadFile(view.file, true);
					} else {
						setPickerOpen(true);
					}
				});
			}, [refresh, loadFile]);

			/**
			 * Background refresh: the Host polls the remote on its own interval
			 * and bumps the generation when the file set changed. This only reads
			 * the cached tree, so it costs nothing when nothing moved.
			 */
			useEffect(() => {
				const seconds = (config && config.refresh && config.refresh.interval) || 0;
				if (!seconds) return undefined;
				let alive = true;
				const tick = async () => {
					if (!alive) return;
					try {
						const data = await api("/tree");
						if (!alive || !data) return;
						setTree(data);
						const changed = data.generation !== generationRef.current;
						generationRef.current = data.generation;
						if (changed) {
							setError(data.error || null);
							// The list changed under us; reload the open file so the
							// reader never shows a stale copy.
							if (view.file) await loadFile(view.file, true);
						}
					} catch (e) {
						// A failed poll is not worth a banner; the next tick retries.
					}
				};
				const timer = setInterval(() => void tick(), seconds * 1000);
				return () => {
					alive = false;
					clearInterval(timer);
				};
			}, [config, loadFile]);

			/**
			 * Browsing never changes the configured root. The picker is a
			 * read-only explorer; picking a file only opens it.
			 */
			const pickFile = useCallback(
				async (filePath) => {
					setPickerOpen(false);
					await loadFile(filePath, false);
				},
				[loadFile]
			);

			const syncNow = useCallback(async () => {
				setSyncing(true);
				try {
					const result = await api("/sync", { method: "POST", body: {} });
					// Say plainly whether the fetch was skipped because nothing moved.
					const action = result && result.sync ? result.sync.action : "";
					if (action === "up-to-date") setSyncNotice(t("syncUpToDate"));
					else if (action === "updated" || action === "cloned") setSyncNotice(t("syncDone"));
					else setSyncNotice("");
					await refresh(true);
				} catch (e) {
					setError(e && e.message ? e.message : String(e));
				} finally {
					setSyncing(false);
				}
			}, [refresh]);

			// HTML renders the tutorial's own tag syntax; Markdown hides those tags
			// but stays source; RAW is the file exactly as it is on disk.

			const roots = (tree && tree.roots) || [];
			const activeRoot = roots[0] || null;
			const totalFiles = roots.reduce((n, r) => n + r.files.length, 0);
			const isRepo = Boolean(activeRoot && activeRoot.mode && activeRoot.mode !== "local");

			// The configured root, and the open document's path relative to it.
			const defaultPath = (config && config.active && config.active.path) || (activeRoot && activeRoot.path) || "";
			const defaultName =
				(config && config.active && config.active.name) || (activeRoot && activeRoot.name) || "";
			const openPath = (doc && doc.path) || view.file || "";

			let docRel = "";
			let outside = false;
			if (openPath) {
				if (!defaultPath) {
					docRel = openPath;
					outside = true;
				} else if (openPath === defaultPath) {
					docRel = "";
				} else if (openPath.startsWith(defaultPath.replace(/\/$/, "") + "/")) {
					docRel = openPath.slice(defaultPath.replace(/\/$/, "").length + 1);
				} else {
					docRel = openPath;
					outside = true;
				}
			}

			return h(
				"div",
				{ className: "kb-root", ref: attachStyles },
				h(
					"header",
					{ className: "kb-head" },
					h(
						"button",
						{
							type: "button",
							className: "kb-folder",
							title: t("chooseDir"),
							onClick: () => setPickerOpen(true),
						},
						h("span", { className: "kb-folder-icon" }, "📁"),
						h("span", { className: "kb-folder-name" }, defaultName || t("chooseDir")),
						h("span", { className: "kb-folder-caret" }, "▾")
					),
					docRel
						? h(
								"span",
								{ className: "kb-crumb-file", title: openPath },
								outside ? h("span", { className: "kb-crumb-outside" }, t("outsideRoot")) : null,
								h("span", null, docRel)
						  )
						: null,
					cssOk
						? null
						: h("span", { className: "kb-csswarn", style: CSS_WARN_STYLE, title: "样式表未生效" }, "样式未加载"),
					styleAudit.length
						? h(
								"span",
								{
									className: "kb-csswarn",
									style: CSS_WARN_STYLE,
									title: styleAudit.join("\n"),
								},
								"样式污染 " + styleAudit.length
						  )
						: null,
					h("span", { className: "kb-grow" }),
					syncNotice
						? h("span", { className: "kb-sync-note" }, syncNotice)
						: null,
					commit
						? h(
								"span",
								{
									className: "kb-commit",
									title: (head.branch || "") + " · " + head.commit,
								},
								shortCommit
						  )
						: null,
					isRepo
						? h(
								"button",
								{
									type: "button",
									className: "kb-btn",
									disabled: syncing,
									onClick: () => void syncNow(),
								},
								syncing ? t("syncing") : t("sync")
						  )
						: null,
					h(
						"div",
						{ className: "kb-seg" },
						[
							["html", "Site"],
							["markdown", t("modeMarkdown")],
							["raw", "RAW"],
						].map((pair) =>
							h(
								"button",
								{
									key: pair[0],
									type: "button",
									className: "kb-seg-item",
									"data-on": mode === pair[0] ? "1" : undefined,
									title: t("modeHint_" + pair[0]),
									onClick: () => {
										setMode(pair[0]);
										view.mode = pair[0];
									},
								},
								pair[1]
							)
						)
					)
				),
				h(
					"div",
					{ className: "kb-layout", "data-outline": mode === "html" ? "1" : undefined },
					mode === "html" && sections.length
						? h(
								"nav",
								{ className: "kb-outline" },
								h(
									"div",
									{ className: "kb-outline-head" },
									h("span", { className: "kb-outline-title" }, t("outline")),
									h("span", { className: "kb-outline-count" }, sections.length + " " + t("chaptersUnit"))
								),
								h(
									"div",
									{ className: "kb-outline-body" },
									sections.map((section, index) => {
										const active = index === sectionIndex;
										// Only the active section shows its ## children, so the
										// nav stays short and the hierarchy stays readable.
										// Each entry keeps its ORIGINAL block index: `data-block`
										// is that index, and a section usually opens with an
										// untitled lead block, so a filtered index would point at
										// the block before the one the reader clicked.
										const subs = active
											? section.blocks
													.map((block, at) => ({ block, at }))
													.filter((entry) => entry.block.title)
											: [];
										return h(
											"div",
											{ key: "s" + index, className: "kb-outline-group" },
											h(
												"button",
												{
													type: "button",
													className: "kb-outline-item",
													"data-on": active ? "1" : undefined,
													"data-has-subs": subs.length ? "1" : undefined,
													onClick: () => gotoSection(index, -1),
												},
												h("span", { className: "kb-outline-label" }, section.title || "§" + (index + 1))
											),
											subs.length
												? h(
														"div",
														{ className: "kb-outline-subs" },
														subs.map((entry) =>
															h(
																"button",
																{
																	key: "b" + entry.at,
																	type: "button",
																	className: "kb-outline-sub",
																	"data-on": entry.at === activeBlock ? "1" : undefined,
																	"data-block": entry.at,
																	onClick: () => gotoSection(index, entry.at),
																},
																h("span", { className: "kb-outline-label" }, entry.block.title)
															)
														)
												  )
												: null
										);
									})
								)
						  )
						: null,
					h(
					"div",
					{
						className: "kb-view",
						"data-mode": mode,
						"data-blank": doc ? undefined : "1",
						ref: setViewNode,
						onScroll: (e) => {
							const root = e.currentTarget;
							view.scrollTop = root.scrollTop;
							if (mode !== "html") return;
							// One outline update per frame; a raw handler fires far
							// more often than the highlight can change.
							if (spyRaf.current) return;
							spyRaf.current = requestAnimationFrame(() => {
								spyRaf.current = 0;
								syncOutline(viewRef.current);
							});
						},
					},
					error ? h("div", { className: "kb-banner" }, error) : null,
					docError ? h("div", { className: "kb-banner" }, docError) : null,
					!doc
						? h(
								"div",
								{ className: "kb-blank" },
								h("div", { className: "kb-blank-glyph" }, "📖"),
								h(
									"button",
									{
										type: "button",
										className: "kb-btn kb-btn-primary",
										onClick: () => setPickerOpen(true),
									},
									t("chooseDir")
								)
						  )
						: mode === "raw"
						? h("pre", { className: "kb-source" }, doc.content)
						: mode === "markdown"
						? h("div", {
								className: "kb-doc kb-doc-plain",
								dangerouslySetInnerHTML: { __html: markdownHtml },
						  })
						: h(
								"div",
								{ key: "sec-" + sectionIndex, className: "kb-sec-wrap" },
								h("div", {
									// kb-doc scopes every component style; without it the
									// hero, stats, toc and callout rules never match.
									className: "kb-doc kb-fade",
									dangerouslySetInnerHTML: { __html: html },
								}),
								prevStop || nextStop
									? h(
											"div",
											{ className: "kb-next" },
											h(
												"div",
												{ className: "kb-next-bar" },
												prevStop
													? h(
															"button",
															{
																type: "button",
																className: "kb-next-btn kb-prev",
																"data-kind": prevStop.kind,
																onClick: () =>
																	prevStop.kind === "section"
																		? gotoSection(prevStop.index, -1)
																		: void pickFile(prevStop.path),
															},
															h("span", { className: "kb-next-arrow" }, "\u2190"),
															h(
																"span",
																{ className: "kb-next-text" },
																h(
																	"span",
																	{ className: "kb-next-label" },
																	t(prevStop.kind === "section" ? "prevSection" : "prevChapter")
																),
																h("span", { className: "kb-next-title" }, prevStop.title)
															)
													  )
													: h("span", { className: "kb-next-slot" }),
												nextStop
													? h(
															"button",
															{
																type: "button",
																className: "kb-next-btn kb-next-btn-forward",
																"data-kind": nextStop.kind,
																onClick: () =>
																	nextStop.kind === "section"
																		? gotoSection(nextStop.index, -1)
																		: void pickFile(nextStop.path),
															},
															h(
																"span",
																{ className: "kb-next-text" },
																h(
																	"span",
																	{ className: "kb-next-label" },
																	t(nextStop.kind === "section" ? "nextSection" : "nextChapter")
																),
																h("span", { className: "kb-next-title" }, nextStop.title)
															),
															h("span", { className: "kb-next-arrow" }, "\u2192")
													  )
													: h("span", { className: "kb-next-slot" })
											)
									  )
									: null
						  )
					)
				),
				pickerOpen
					? h(DirectoryPicker, {
							startPath: defaultPath,
							focusPath: view.file || (doc && doc.path) || "",
							onClose: () => setPickerOpen(false),
							onPickFile: (filePath) => void pickFile(filePath),
							t,
					  })
					: null
			);
		}

		const DICT = {
			zh: {
				panel: "知识力量",
				settingsTitle: "知识力量",
				nextChapter: "下一章",
				nextSection: "下一节",
				prevChapter: "上一章",
				prevSection: "上一节",
				loading: "读取配置…",
				loadFailed: "读取配置失败：",
				save: "保存",
				saving: "处理中…",
				reload: "重新读取",
				saved: "已保存。",
				saveFailed: "保存失败：",
				savedButSyncFailed: "已保存，但同步仓库失败：",
				repoCloned: "已克隆：",
				repoUpdated: "已更新：",
				loading: "读取中…",
				up: "上一级",
				pickerTitle: "选择目录",
				cancel: "取消",
				outsideRoot: "默认目录之外：",
				noSubdir: "（没有子目录或 Markdown 文件）",
				chooseDir: "选择目录",
				outline: "目录",
				chaptersUnit: "章",
				settingsIntro: "选择文档来源，改动立即生效。",
				modeHeading: "文档来源",
				modeDesc: "文档来源。",
				modeLocal: "本地目录",
				localHeading: "本地目录",
				localDesc: "文档所在目录。",
				pickDirectory: "选择目录…",
				pickDirectoryLabel: "目录位置",
				pickFailed: "打开目录选择器失败：",
				pathPlaceholder: "/绝对路径/到/文档目录",
				modeRepo: "GitHub 仓库",
				repoHeading: "GitHub 仓库地址",
				repoDesc: "要阅读的仓库。",
				repoInvalid: "只支持 GitHub 仓库地址，例如 https://github.com/owner/repo",
				deployKeyHeading: "Deploy Key",
				deployKeyHint:
					"仓库是私有的、或者需要用这个仓库写东西时，把公钥加到仓库的 Settings → Deploy keys；需要写入还要勾选 Allow write access。",
				keyGenerating: "生成中…",
				keyMissing: "未生成",
				copyKey: "复制公钥",
				copied: "已复制",
				copyFailed: "复制失败，请手动从 ~/.dsh-knowledge-is-power/keys/id_ed25519.pub 取",
				checkHeading: "连通性",
				checkRun: "测试连通性",
				checking: "检测中…",
				checkGit: "git",
				checkGh: "gh",
				checkRead: "读取",
				checkWrite: "写入",
				notInstalled: "未安装",
				notLoggedIn: "未登录",
				loggedIn: "已登录",
				checkFailed: "测试失败：",
				privateHeading: "GitHub 仓库地址",
				syncing: "同步中…",
				syncUpToDate: "已是最新",
				syncDone: "已更新",
				modeMarkdown: "Markdown",
				modeHint_html: "按教程标签渲染（目录、提示框、图谱、自测）",
				modeHint_markdown: "Markdown 源码，已隐藏自定义标签",
				modeHint_raw: "文件原始内容，包含自定义标签",
				refreshHeading: "自动刷新",
				refreshDesc: "后台定时检查远端是否有新提交，发现更新才拉取内容。手动刷新始终可用。",
				refreshOff: "关闭",
				refresh10: "每 10 秒",
				refresh30: "每 30 秒",
				refresh60: "每 60 秒",
				refresh120: "每 120 秒",
				rescan: "重新扫描",
				sync: "同步仓库",
			},
			en: {
				panel: "Knowledge power",
				settingsTitle: "Knowledge power",
				nextChapter: "Next chapter",
				nextSection: "Next section",
				prevChapter: "Previous chapter",
				prevSection: "Previous section",
				settingsIntro: "Choose where documents come from; changes apply at once.",
				loading: "Reading configuration…",
				loadFailed: "Could not read configuration: ",
				save: "Save",
				saving: "Working…",
				reload: "Reload",
				saved: "Saved.",
				saveFailed: "Could not save: ",
				savedButSyncFailed: "Saved, but repository sync failed: ",
				repoCloned: "Cloned: ",
				repoUpdated: "Updated: ",
				loading: "Loading…",
				up: "Up one level",
				pickerTitle: "Choose a directory",
				cancel: "Cancel",
				outsideRoot: "Outside the default root: ",
				noSubdir: "(no sub-directory or Markdown file)",
				chooseDir: "Choose directory",
				outline: "Outline",
				chaptersUnit: "chapters",
				modeHeading: "Document source",
				modeDesc: "Where documents come from.",
				modeLocal: "Local directory",
				modePublic: "Public repository",
				modePrivate: "Private repository",
				localHeading: "Local directory",
				localDesc: "The folder that holds them.",
				pickDirectory: "Choose directory…",
				pickDirectoryLabel: "Directory",
				pickFailed: "Could not open the directory picker: ",
				pathPlaceholder: "/absolute/path/to/docs",
				publicHeading: "GitHub repository URL",
				modeRepo: "GitHub repository",
				repoHeading: "GitHub repository URL",
				repoDesc: "The repository to read from.",
				repoInvalid: "Only GitHub repository URLs work, e.g. https://github.com/owner/repo",
				deployKeyHeading: "Deploy key",
				deployKeyHint:
					"A private repository, or writing to it, needs this key: add the public key under Settings → Deploy keys, and tick Allow write access if you need to push.",
				keyGenerating: "Generating…",
				keyMissing: "Not generated",
				copyKey: "Copy public key",
				copied: "Copied",
				copyFailed: "Copy failed; read ~/.dsh-knowledge-is-power/keys/id_ed25519.pub",
				checkHeading: "Connectivity",
				checkRun: "Test connection",
				checking: "Testing…",
				checkGit: "git",
				checkGh: "gh",
				checkRead: "Read",
				checkWrite: "Write",
				notInstalled: "not installed",
				notLoggedIn: "not signed in",
				loggedIn: "signed in",
				checkFailed: "Test failed: ",
				privateHeading: "GitHub repository URL",
				tokenHint:
					"Prefer a fine-grained token: authorise only this repository with Contents: Read, so it is scoped to the repository instead of the whole account.",
				tokenCreate: "Create a token for this repo",
				tokenCovers: "Token can read",
				tokenKindFine: "repository-scoped",
				tokenKindClassic: "account-wide",
				tokenRejected: "The token cannot read this repository",
				syncing: "Syncing…",
				syncUpToDate: "Already up to date",
				syncDone: "Updated",
				modeMarkdown: "Markdown",
				modeHint_html: "按教程标签渲染（目录、提示框、图谱、自测）",
				modeHint_markdown: "Markdown 源码，已隐藏自定义标签",
				modeHint_raw: "文件原始内容，包含自定义标签",
				modeMarkdown: "Markdown",
				modeHint_html: "Rendered with the tutorial tags: callouts, graphs, quizzes",
				modeHint_markdown: "Markdown source with the custom tags hidden",
				modeHint_raw: "The file exactly as it is on disk, tags included",
				refreshHeading: "Auto refresh",
				refreshDesc: "Checks the remote for a new commit in the background and only fetches when it moved. Manual refresh always works.",
				refreshOff: "Off",
				refresh10: "Every 10s",
				refresh30: "Every 30s",
				refresh60: "Every 60s",
				refresh120: "Every 120s",
				rescan: "Rescan",
				sync: "Sync repository",
			},
		};

		return {
			inject: ["slots", "locale", "uiWorkspace"],
			apply(ctx) {
				ctx.effect(() => {
					// Idempotent: an earlier activation may already have installed it.
					injectStyles();
					return () => {};
				}, "knowledge-is-power.css");
				ctx.effect(() => ctx.locale.register(NS, DICT), "knowledge-is-power.locale");
				const t = ctx.locale.bind(NS);

				ctx.slots.inject("main", () =>
					ctx.slots.register(
						{
							name: "main",
							key: PANEL_ID,
							locale: NS,
							inject: () => ({
								t,
								pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
							}),
						},
						KnowledgePage
					)
				);

				ctx.slots.inject("sidebar.panellist", () =>
					ctx.slots.register(
						{
							name: "sidebar.panellist",
							id: PANEL_ID,
							order: 15,
							locale: NS,
							label: () => t("panel"),
						},
						KnowledgeIcon
					)
				);

				// 设置弹窗里的一个独立页面：导航行 + 内容 + 图标
				ctx.slots.inject("settings.section", () =>
					ctx.slots.register(
						{
							name: "settings.section",
							id: PANEL_ID,
							order: 60,
							locale: NS,
							label: () => t("panel"),
							inject: () => ({
								t,
								pickDirectory: () => ctx.uiWorkspace.pickDirectory(),
							}),
						},
						KnowledgeSettingsSection
					)
				);

				ctx.slots.inject("settings.section.icon", () =>
					ctx.slots.register(
						{
							name: "settings.section.icon",
							id: PANEL_ID,
							order: 60,
							locale: NS,
							label: () => t("panel"),
						},
						KnowledgeIcon
					)
				);
			},
		};
	},
});
