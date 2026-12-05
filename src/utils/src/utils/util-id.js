let sequence = 0;
export function createId() {
    const crypto = globalThis.crypto;
    if (typeof crypto?.randomUUID === 'function') return crypto.randomUUID();
    const bytes = new Uint8Array(16);
    if (typeof crypto?.getRandomValues === 'function') crypto.getRandomValues(bytes);
    else {
        for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        const stamp = Date.now();
        const serial = ++sequence;
        for (let i = 0; i < 6; i++) bytes[i] ^= Math.floor(stamp / 256 ** i) & 255;
        for (let i = 0; i < 4; i++) bytes[12 + i] ^= serial >>> (i * 8);
    }
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
