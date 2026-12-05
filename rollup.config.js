import terser from '@rollup/plugin-terser';
import { readFile } from 'node:fs/promises';

export default {
    input: 'src/index.js',
    output: {
        file: 'index.js',
        // SillyTavern loads extension scripts as ES modules. Preserve import.meta.url
        // so template paths cannot depend on an unrelated classic script.
        format: 'es',
        inlineDynamicImports: true,
        globals: {
            '/scripts/world-info.js': 'ST_WorldInfo',
            '/scripts/utils.js': 'ST_Utils'
        }
    },
    external: [
        '/scripts/world-info.js', 
        '/scripts/utils.js',
        '/scripts/extensions/image-captioning/index.js',
        '/scripts/extensions/regex/engine.js'
    ],
    plugins: [
        {
            name: 'embedded-artwork',
            async load(id) {
                const extension = id.match(/\.(png|jpe?g)$/i)?.[1]?.toLowerCase();
                if (!extension) return null;
                const mime = extension === 'png' ? 'image/png' : 'image/jpeg';
                const data = (await readFile(id)).toString('base64');
                return `export default ${JSON.stringify(`data:${mime};base64,${data}`)};`;
            },
        },
        // terser()
    ]
};
