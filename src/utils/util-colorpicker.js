function _parseRgba(str) {
    if (!str) return null;
    const m = str.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/);
    if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] !== undefined ? +m[4] : 1 };
    const h = str.match(/^#([0-9a-f]{3,8})$/i);
    if (h) {
        let hex = h[1];
        if (hex.length === 3)
            hex = hex
                .split('')
                .map((c) => c + c)
                .join('');
        if (hex.length < 6) return null;
        return {
            r: parseInt(hex.slice(0, 2), 16),
            g: parseInt(hex.slice(2, 4), 16),
            b: parseInt(hex.slice(4, 6), 16),
            a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
        };
    }
    return null;
}

function _rgbToHex(r, g, b) {
    return (
        '#' +
        [r, g, b]
            .map((v) =>
                Math.round(Math.max(0, Math.min(255, v)))
                    .toString(16)
                    .padStart(2, '0'),
            )
            .join('')
    );
}

function _toRgbaStr(r, g, b, a) {
    const ri = Math.round(Math.max(0, Math.min(255, r)));
    const gi = Math.round(Math.max(0, Math.min(255, g)));
    const bi = Math.round(Math.max(0, Math.min(255, b)));
    const ai = Math.round(Math.max(0, Math.min(1, a)) * 100) / 100;
    return ai >= 1 ? `rgb(${ri},${gi},${bi})` : `rgba(${ri},${gi},${bi},${ai})`;
}

export function tagColors(value) {
    const p = _parseRgba(value) || { r: 104, g: 181, b: 213, a: 1 };
    const a = Math.max(0, Math.min(1, p.a));
    const rgb = [p.r, p.g, p.b].map((v, i) =>
        Math.round(Math.max(0, Math.min(255, v)) * a + [32, 32, 39][i] * (1 - a)),
    );
    const luminance = rgb
        .map((v) => v / 255)
        .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    return { background: _rgbToHex(...rgb), text: luminance > 0.179 ? '#101218' : '#ffffff' };
}
function rgbToHsv({ r, g, b }) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b),
        min = Math.min(r, g, b),
        d = max - min;
    const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: h * 60, s: max ? d / max : 0, v: max };
}
function hsvToRgb(h, s, v) {
    const c = v * s,
        x = c * (1 - Math.abs(((h / 60) % 2) - 1)),
        m = v - c;
    return (
        h < 60
            ? [c, x, 0]
            : h < 120
              ? [x, c, 0]
              : h < 180
                ? [0, c, x]
                : h < 240
                  ? [0, x, c]
                  : h < 300
                    ? [x, 0, c]
                    : [c, 0, x]
    ).map((n) => (n + m) * 255);
}
let activePicker = null;
export function showColorPicker(anchorEl, initialVal, onChange) {
    activePicker?.();
    const parsed = _parseRgba(initialVal) || { r: 124, g: 109, b: 250, a: 1 };
    let { h, s, v } = rgbToHsv(parsed),
        a = parsed.a;
    const pop = document.createElement('div');
    pop.className = 'scp-color-pop';
    pop.setAttribute('role', 'dialog');
    pop.setAttribute('aria-label', 'Choose color');
    pop.innerHTML = `<div class="scp-color-pop-heading"><strong>Choose color</strong><button type="button" class="scp-action-btn" aria-label="Close color picker">Done</button></div>
        <div class="scp-color-sv" tabindex="0" role="slider" aria-label="Saturation and brightness" aria-valuemin="0" aria-valuemax="100"><span class="scp-color-cursor"></span></div>
        <label>Hue <input type="range" class="scp-slider scp-color-hue" min="0" max="359" step="1" aria-label="Hue"></label>
        <label>Opacity <input type="range" class="scp-slider scp-color-alpha" min="0" max="100" step="1" aria-label="Opacity"></label>
        <div class="scp-color-swatches"></div><input type="text" class="scp-color-pop-text text_pole" aria-label="Color value"><div class="scp-color-sample">Color preview</div>`;
    document.body.append(pop);
    const sv = pop.querySelector('.scp-color-sv'),
        cursor = pop.querySelector('.scp-color-cursor'),
        hue = pop.querySelector('.scp-color-hue'),
        alpha = pop.querySelector('.scp-color-alpha'),
        text = pop.querySelector('.scp-color-pop-text'),
        sample = pop.querySelector('.scp-color-sample');
    let closed = false;
    const position = () => {
        const viewport = window.visualViewport,
            left = viewport?.offsetLeft || 0,
            top = viewport?.offsetTop || 0,
            w = viewport?.width || innerWidth,
            height = viewport?.height || innerHeight;
        const rect = anchorEl.getBoundingClientRect(),
            box = pop.getBoundingClientRect();
        pop.style.left = Math.max(left + 8, Math.min(rect.left, left + w - box.width - 8)) + 'px';
        pop.style.top = Math.max(top + 8, Math.min(rect.bottom + 6, top + height - box.height - 8)) + 'px';
        pop.style.maxHeight = Math.max(120, height - 16) + 'px';
    };
    const close = () => {
        if (closed) return;
        closed = true;
        pop.remove();
        document.removeEventListener('pointerdown', outside, true);
        document.removeEventListener('keydown', key, true);
        window.removeEventListener('resize', position);
        window.visualViewport?.removeEventListener('resize', position);
        window.visualViewport?.removeEventListener('scroll', position);
        if (activePicker === close) activePicker = null;
    };
    const outside = (e) => {
        if (!pop.contains(e.target) && !anchorEl.contains(e.target)) close();
    };
    const key = (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopImmediatePropagation();
            close();
            anchorEl.focus();
        } else if (e.key === 'Tab') {
            const controls = [...pop.querySelectorAll('button,input,[tabindex="0"]')];
            const index = controls.indexOf(document.activeElement);
            if ((e.shiftKey && index <= 0) || (!e.shiftKey && index === controls.length - 1)) {
                e.preventDefault();
                (e.shiftKey ? controls.at(-1) : controls[0])?.focus();
            }
        }
    };
    activePicker = close;
    const paint = (emit = true) => {
        const value = _toRgbaStr(...hsvToRgb(h, s, v), a);
        sv.style.backgroundColor = `hsl(${h} 100% 50%)`;
        cursor.style.left = s * 100 + '%';
        cursor.style.top = (1 - v) * 100 + '%';
        sv.setAttribute('aria-valuenow', Math.round(s * 100));
        sv.setAttribute(
            'aria-valuetext',
            `Saturation ${Math.round(s * 100)}%, brightness ${Math.round(v * 100)}%`,
        );
        hue.value = h;
        alpha.value = a * 100;
        text.value = value;
        text.removeAttribute('aria-invalid');
        const colors = tagColors(value);
        sample.style.background = colors.background;
        sample.style.color = colors.text;
        if (emit) onChange(value);
    };
    const point = (e) => {
        const r = sv.getBoundingClientRect();
        s = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        v = 1 - Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
        paint();
    };
    let dragging = false;
    sv.addEventListener('pointerdown', (e) => {
        dragging = true;
        sv.setPointerCapture(e.pointerId);
        point(e);
        e.preventDefault();
    });
    sv.addEventListener('pointermove', (e) => {
        if (dragging) point(e);
    });
    for (const name of ['pointerup', 'pointercancel']) sv.addEventListener(name, () => (dragging = false));
    sv.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
        e.preventDefault();
        s = Math.max(0, Math.min(1, s + (e.key === 'ArrowRight' ? 0.02 : e.key === 'ArrowLeft' ? -0.02 : 0)));
        v = Math.max(0, Math.min(1, v + (e.key === 'ArrowUp' ? 0.02 : e.key === 'ArrowDown' ? -0.02 : 0)));
        paint();
    });
    hue.addEventListener('input', () => {
        h = +hue.value;
        paint();
    });
    alpha.addEventListener('input', () => {
        a = +alpha.value / 100;
        paint();
    });
    text.addEventListener('input', () => {
        const p = _parseRgba(text.value);
        if (!p) {
            text.setAttribute('aria-invalid', 'true');
            return;
        }
        ({ h, s, v } = rgbToHsv(p));
        a = p.a;
        const typed = text.value;
        paint();
        text.value = typed;
    });
    for (const value of ['#68b5d5', '#9980ed', '#65caa0', '#e9b868', '#df879d', '#8797ac']) {
        const swatch = document.createElement('button');
        swatch.type = 'button';
        swatch.className = 'scp-color-swatch';
        swatch.style.background = value;
        swatch.setAttribute('aria-label', value);
        swatch.addEventListener('click', () => {
            ({ h, s, v } = rgbToHsv(_parseRgba(value)));
            a = 1;
            paint();
        });
        pop.querySelector('.scp-color-swatches').append(swatch);
    }
    pop.querySelector('button').addEventListener('click', () => {
        close();
        anchorEl.focus();
    });
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key, true);
    window.addEventListener('resize', position);
    window.visualViewport?.addEventListener('resize', position);
    window.visualViewport?.addEventListener('scroll', position);
    paint(false);
    position();
    sv.focus();
    return close;
}
