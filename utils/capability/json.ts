/**
 * Robust JSON extraction for model responses.
 *
 * Models frequently wrap JSON in prose, markdown fences, trailing commas,
 * smart quotes, or truncate it. This finds candidate objects and attempts
 * conservative repairs before giving up.
 */

export function snippet(text: string, max = 180): string {
	const flat = text.replace(/\s+/g, " ").trim();
	if (flat.length <= max) return flat;
	return flat.slice(0, max - 1) + "…";
}

function stripTrailingCommas(s: string): string {
	return s.replace(/,\s*([}\]])/g, "$1");
}

function normalizeSmartQuotes(s: string): string {
	return s.replace(/[\u201C\u201D]/g, '"').replace(/[\u2018\u2019]/g, "'");
}

/** Close unterminated strings/brackets for truncated JSON output. */
export function closeTruncatedJson(input: string): string {
	const stack: string[] = [];
	let inString = false;
	let quote = '"';
	let escape = false;

	for (const ch of input) {
		if (inString) {
			if (escape) {
				escape = false;
				continue;
			}
			if (ch === "\\") {
				escape = true;
				continue;
			}
			if (ch === quote) inString = false;
			continue;
		}
		if (ch === '"' || ch === "'") {
			inString = true;
			quote = ch;
			continue;
		}
		if (ch === "{") stack.push("}");
		else if (ch === "[") stack.push("]");
		else if (ch === "}" || ch === "]") stack.pop();
	}

	let out = input;
	if (inString) out += quote === "'" ? "'" : '"';
	out = out.replace(/[,:\s]+$/, "");
	while (stack.length) out += stack.pop()!;
	return out;
}

/**
 * Repair JSON strings that contain unescaped inner quotes or raw control
 * characters. A quote inside a string is treated as a closing quote only when
 * the next non-whitespace character is a structural token (`,` `}` `]` `:` or
 * end of input); otherwise it is escaped as literal text.
 */
export function escapeInnerQuotes(input: string): string {
	let out = "";
	let inString = false;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (!inString) {
			out += ch;
			if (ch === '"') inString = true;
			continue;
		}
		if (ch === "\\") {
			out += ch;
			if (i + 1 < input.length) {
				out += input[i + 1];
				i++;
			}
			continue;
		}
		if (ch === '"') {
			let j = i + 1;
			while (j < input.length && /\s/.test(input[j])) j++;
			const next = input[j];
			if (
				next === undefined ||
				next === "," ||
				next === "}" ||
				next === "]" ||
				next === ":"
			) {
				out += '"';
				inString = false;
			} else {
				out += '\\"';
			}
			continue;
		}
		if (ch === "\n") {
			out += "\\n";
			continue;
		}
		if (ch === "\r") continue;
		if (ch === "\t") {
			out += "\\t";
			continue;
		}
		out += ch;
	}
	return out;
}

function tryParse(candidate: string): unknown | undefined {
	const singleToDouble = (s: string) => s.replace(/'/g, '"');
	const innerFixed = escapeInnerQuotes(candidate);
	const attempts = [
		candidate,
		stripTrailingCommas(candidate),
		normalizeSmartQuotes(candidate),
		stripTrailingCommas(normalizeSmartQuotes(candidate)),
		closeTruncatedJson(stripTrailingCommas(candidate)),
		closeTruncatedJson(stripTrailingCommas(normalizeSmartQuotes(candidate))),
		innerFixed,
		stripTrailingCommas(innerFixed),
		closeTruncatedJson(stripTrailingCommas(innerFixed)),
		stripTrailingCommas(singleToDouble(candidate)),
		closeTruncatedJson(stripTrailingCommas(singleToDouble(candidate))),
	];
	for (const attempt of attempts) {
		try {
			const parsed = JSON.parse(attempt);
			if (parsed && typeof parsed === "object") return parsed;
		} catch {
			// try next repair
		}
	}
	return undefined;
}

/** Balanced top-level {...} substrings, respecting strings and escapes. */
function balancedObjects(text: string): string[] {
	const results: string[] = [];
	for (let i = 0; i < text.length; i++) {
		if (text[i] !== "{") continue;
		let depth = 0;
		let inString = false;
		let escape = false;
		for (let j = i; j < text.length; j++) {
			const ch = text[j];
			if (inString) {
				if (escape) escape = false;
				else if (ch === "\\") escape = true;
				else if (ch === '"') inString = false;
				continue;
			}
			if (ch === '"') {
				inString = true;
				continue;
			}
			if (ch === "{") depth++;
			else if (ch === "}") {
				depth--;
				if (depth === 0) {
					results.push(text.slice(i, j + 1));
					i = j;
					break;
				}
			}
		}
	}
	return results;
}

/**
 * Return all JSON objects found in the text (deduplicated, in discovery order).
 * Includes fenced blocks, balanced objects embedded in prose, and a repaired
 * truncated tail.
 */
export function extractJsonCandidates(text: string): unknown[] {
	const out: unknown[] = [];
	const seen = new Set<string>();
	const add = (candidate: string) => {
		const trimmed = candidate.trim();
		if (!trimmed) return;
		const value = tryParse(trimmed);
		if (value === undefined) return;
		const key = JSON.stringify(value);
		if (seen.has(key)) return;
		seen.add(key);
		out.push(value);
	};

	for (const match of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
		const body = match[1].trim();
		add(body);
		for (const obj of balancedObjects(body)) add(obj);
	}
	add(text.trim());
	for (const obj of balancedObjects(text)) add(obj);

	const lastBrace = text.lastIndexOf("{");
	if (lastBrace !== -1) add(text.slice(lastBrace).trim());

	return out;
}

/** Last parsed JSON object candidate (or undefined). */
export function extractJsonObject(text: string): unknown | undefined {
	const candidates = extractJsonCandidates(text);
	return candidates.length ? candidates[candidates.length - 1] : undefined;
}
