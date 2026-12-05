const escapeMacro = (value) =>
    typeof value === 'string'
        ? value.replace(/[\n\r\t\v\f\0.^$*+?{}[\]\\/|()]/g, (character) => {
              const escapes = { '\n': '\\n', '\r': '\\r', '\t': '\\t', '\v': '\\v', '\f': '\\f', '\0': '\\0' };
              return escapes[character] || '\\' + character;
          })
        : value;

export function createReadOnlyRegexTransform(engine, settings, substitute) {
    return (text, placement, { isMarkdown, isPrompt, isEdit, depth, characterOverride } = {}) => {
        if (typeof text !== 'string') return '';
        if (!engine || !text || placement === undefined || settings?.disabledExtensions?.includes('regex')) return text;
        for (const script of engine.getRegexScripts({ allowedOnly: true })) {
            if (!script || script.disabled || !script.findRegex || !script.placement?.includes(placement)) continue;
            if (
                !(
                    (script.markdownOnly && isMarkdown) ||
                    (script.promptOnly && isPrompt) ||
                    (!script.markdownOnly && !script.promptOnly && !isMarkdown && !isPrompt)
                )
            )
                continue;
            if (isEdit && !script.runOnEdit) continue;
            if (
                typeof depth === 'number' &&
                ((!isNaN(script.minDepth) &&
                    script.minDepth !== null &&
                    script.minDepth >= -1 &&
                    depth < script.minDepth) ||
                    (!isNaN(script.maxDepth) &&
                        script.maxDepth !== null &&
                        script.maxDepth >= 0 &&
                        depth > script.maxDepth))
            )
                continue;
            const mode = Number(script.substituteRegex);
            const find =
                mode === 1 || mode === 2
                    ? substitute(script.findRegex, mode === 2 ? escapeMacro : undefined, characterOverride)
                    : script.findRegex;
            const regex = engine.RegexProvider.instance.get(find);
            if (!regex) continue;
            text = text.replace(regex, (...args) => {
                const replacement = String(script.replaceString || '').replace(/{{match}}/gi, '$0');
                const grouped = replacement.replaceAll(/\$(\d+)|\$<([^>]+)>/g, (_, number, name) => {
                    const groups = args.at(-1);
                    let match = number
                        ? args[Number(number)]
                        : groups && typeof groups === 'object'
                          ? groups[name]
                          : '';
                    if (!match) return '';
                    for (const trim of script.trimStrings || [])
                        match = match.replaceAll(substitute(trim, undefined, characterOverride), '');
                    return match;
                });
                return substitute(grouped);
            });
        }
        return text;
    };
}
