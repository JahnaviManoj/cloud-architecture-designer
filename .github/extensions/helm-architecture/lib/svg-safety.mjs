// Checks for SVG we serve and publish. The full element/attribute allowlist
// arrives with the stage 2 renderer; stage 0 rejects the dangerous constructs.

const FORBIDDEN = [
    [/<script\b/i, "script element"],
    [/<foreignObject\b/i, "foreignObject element"],
    [/<!DOCTYPE/i, "DOCTYPE"],
    [/<!--/, "comment"],
    [/<\?/, "processing instruction"],
    [/\son[a-z]+\s*=/i, "event handler attribute"],
    [/<style\b/i, "style element"],
    [/<image\b/i, "image element"],
    [/url\(/i, "url() reference"],
    [/javascript:/i, "javascript: URL"],
];

function hrefProblems(text) {
    const problems = [];
    for (const m of text.matchAll(/\s(?:xlink:)?href\s*=\s*"([^"]*)"/g)) {
        if (!/^#[A-Za-z][A-Za-z0-9_-]*$/.test(m[1])) problems.push(`non-local reference ${JSON.stringify(m[1])}`);
    }
    return problems;
}

export function findSvgProblems(text) {
    const problems = FORBIDDEN.filter(([re]) => re.test(text)).map(([, what]) => what);
    problems.push(...hrefProblems(text));
    // Namespace declarations are the only place an absolute URL may appear.
    const withoutXmlns = text.replace(/\sxmlns(?::[a-z]+)?="[^"]*"/g, "");
    if (/https?:\/\//i.test(withoutXmlns)) problems.push("absolute URL");
    return problems;
}

export function assertSafeSvgFragment(text, where) {
    const problems = findSvgProblems(text);
    if (problems.length) throw new Error(`Unsafe SVG in ${where}: ${problems.join(", ")}`);
}
