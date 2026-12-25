import { Text, View } from "@react-pdf/renderer";
import { SIZE, type text } from "./style";
import { wrapped } from "./type";

/** Text that may take several lines, broken for exactly `width` points. */
export const Lines = ({ children, width, style }: { children: string; width: number; style: ReturnType<typeof text> & { marginBottom?: number } }) => (
  <Text style={{ ...style, width: width + 2 }}>{wrapped(children, width, style.fontSize, style.fontWeight)}</Text>
);

/** How high such a text is in a table. */
export const heightOf = (value: string, width: number, fontSize: number = SIZE.table, weight: 400 | 500 = 400) => wrapped(value, width, fontSize, weight).split("\n").length * fontSize * 1.4;

/**
 * The space between two sections. Not a margin: the library counts a margin as part of what must fit, and would move a
 * whole table to the next page because the space under it does not.
 */
export const Gap = ({ height = 26 }: { height?: number }) => <View style={{ height }} />;
