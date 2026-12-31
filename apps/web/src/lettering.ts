// Headlines fill the width of the page. That takes the width of their letters, and knowing it here instead of
// measuring it in the browser means that nothing moves after the page has appeared.

const CHARACTERS = " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`{|}~";
/** Advance widths in Zalando Sans Expanded at weight 300 and 700, in hundredths of the font size. */
const LIGHT = [
  30, 28, 41, 97, 83, 110, 86, 22, 47, 47, 51, 72, 29, 54, 26, 64, 85, 47, 79, 80, 84, 80, 83, 75, 83, 83, 29, 32, 72, 72, 72, 73, 108,
  84, 83, 92, 92, 77, 75, 95, 87, 24, 49, 80, 72, 97, 87, 96, 82, 103, 86, 83, 77, 84, 85, 118, 83, 80, 79, 42, 64, 42, 56, 76, 40, 48,
  29, 48, 72,
];
const BOLD = [
  28, 34, 53, 101, 87, 117, 92, 28, 50, 50, 51, 72, 36, 56, 31, 73, 90, 53, 83, 86, 88, 86, 87, 80, 87, 87, 35, 39, 72, 72, 72, 79, 111,
  94, 88, 95, 95, 81, 80, 98, 92, 32, 55, 90, 75, 106, 93, 97, 85, 104, 90, 87, 83, 88, 95, 126, 92, 88, 83, 47, 73, 47, 62, 77, 47, 55,
  36, 55, 72,
];
/** Of the letter spacing in globals.css. */
const TIGHTENING = 5.5;
/** What a headline is scrambled with, always at weight 300. */
const NOISE = "NEXAHKDRSBPZVO3680#%&/+=1!:|7LTJ-";
/** How much wider or narrower than the letter that may be. */
const TOLERANCE = 12;

export interface Run {
  text: string;
  bold: boolean;
}

/** Reads "Drop a *repo*". What stands between stars is a key word. */
export function parseLine(line: string): Run[] {
  return line
    .split("*")
    .map((text, index) => ({ text, bold: index % 2 === 1 }))
    .filter(({ text }) => text !== "");
}

/** How wide a line is, in multiples of the font size. */
export function widthOf(runs: Run[]): number {
  let width = 0;
  for (const { text, bold } of runs) {
    for (const character of text.toUpperCase()) {
      width += ((bold ? BOLD : LIGHT)[CHARACTERS.indexOf(character)] ?? 100) - TIGHTENING;
    }
  }
  return width / 100;
}

/** Another character that is about as wide as this letter, so that neighbours never overlap. */
export function noiseFor(letter: string, bold: boolean, seed: number): string {
  const own = letter.toUpperCase();
  const width = (bold ? BOLD : LIGHT)[CHARACTERS.indexOf(own)] ?? 80;
  const misfit = (character: string) => Math.abs((LIGHT[CHARACTERS.indexOf(character)] ?? 0) - width);
  const others = [...NOISE].filter((character) => character !== own).sort((a, b) => misfit(a) - misfit(b));
  // Nothing is as wide as a W, but there have to be two to change between.
  const fitting = Math.max(2, others.filter((character) => misfit(character) <= TOLERANCE).length);
  return others[seed % fitting] ?? "#";
}
