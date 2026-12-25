import { registerStdFonts } from "pdfkit";
import helvetica from "pdfkit/standard-fonts/Helvetica";
import bold from "pdfkit/standard-fonts/HelveticaBold";
import boldOblique from "pdfkit/standard-fonts/HelveticaBoldOblique";
import oblique from "pdfkit/standard-fonts/HelveticaOblique";

// The library opens these four while it loads and cannot find their measures by itself in a bundle, so this module comes
// before it. No text is set in them. `scripts/build-server.mjs` checks that it is the library's own copy of pdfkit.
registerStdFonts(helvetica, bold, oblique, boldOblique);
