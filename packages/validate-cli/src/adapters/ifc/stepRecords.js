export function decodeText(value) {
  const unicode = value.replace(
    /\\X([24])\\([0-9a-f]+)\\X0\\/gi,
    (encoded, width, hex) => {
      const stride = Number(width) * 2;
      if (hex.length % stride) return encoded;
      let result = "";
      for (let i = 0; i < hex.length; i += stride) {
        const n = parseInt(hex.slice(i, i + stride), 16);
        if (n > 0x10ffff) return encoded;
        result +=
          stride === 4 ? String.fromCharCode(n) : String.fromCodePoint(n);
      }
      return result;
    },
  );
  return unicode.replace(/(?:\\X\\[0-9a-f]{2})+/gi, (segment) => {
    const bytes = Uint8Array.from(segment.match(/[0-9a-f]{2}/gi), (b) =>
      parseInt(b, 16),
    );
    return new TextDecoder("gb18030").decode(bytes);
  });
}
