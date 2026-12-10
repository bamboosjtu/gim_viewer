interface TextureNode {
  tagName?: string;
  attrs: Readonly<Record<string, string>>;
  children?: readonly TextureNode[];
}
const imagePath = (s: string) =>
  /^(?:data:image\/)/i.test(s) ||
  /\.(?:png|jpe?g|bmp|tiff?|webp|dds|ktx2?)(?:$|[?#])/i.test(s.trim());
function reference(attrs: TextureNode["attrs"], keys: RegExp) {
  return Object.entries(attrs).some(
    ([key, value]) => keys.test(key) && imagePath(value),
  );
}
/** A concrete image reference, not UV coordinates or a material colour. */
export function isImageTextureDeclaration(node: TextureNode): boolean {
  if (/^(?:texture|image|imagemap|texturemap)$/i.test(node.tagName ?? "")) {
    return reference(
      node.attrs,
      /^(?:url|src|file|path|value|image|texture(?:file|path)?)$/i,
    );
  }
  return (
    /^(?:material|appearance)$/i.test(node.tagName ?? "") &&
    hasImageTexture(node)
  );
}
export function hasImageTexture(node: TextureNode): boolean {
  return (
    reference(node.attrs, /^(?:texture|image)(?:file|path)?$/i) ||
    !!node.children?.some(isImageTextureDeclaration)
  );
}
