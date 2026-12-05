export function xmlAttribute(value) {
    const text = String(value ?? '');
    const quote = text.includes('"') && !text.includes("'") ? "'" : '"';
    const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return (
        quote + (quote === '"' ? escaped.replace(/"/g, '&quot;') : escaped.replace(/'/g, '&apos;')) + quote
    );
}
export function readXmlAttribute(attributes, name) {
    const match = new RegExp('\\b' + name + '=(?:"([^"]*)"|\'([^\']*)\')').exec(attributes);
    return (match?.[1] ?? match?.[2] ?? '').replace(
        /&(quot|apos|lt|gt|amp);/g,
        (_, entity) => ({ quot: '"', apos: "'", lt: '<', gt: '>', amp: '&' })[entity],
    );
}
