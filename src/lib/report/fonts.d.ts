/** A font as a data URI: only the bundle of `pnpm build:server` imports them (`--loader:.ttf=dataurl`). */
declare module "*.ttf" {
  const uri: string;
  export default uri;
}

/** Has no types of its own; the version is the one `@react-pdf/renderer` asks for, so there is only one copy. */
declare module "pdfkit" {
  export function registerStdFonts(...fonts: unknown[]): void;
}
declare module "pdfkit/standard-fonts/*" {
  const font: unknown;
  export default font;
}
