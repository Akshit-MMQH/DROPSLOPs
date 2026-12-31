/** A commit as a mark: each of its first seven digits is a column of four bits. */
export function Stamp({ commit }: { commit: string }) {
  const squares = [...commit.slice(0, 7)].flatMap((digit, x) =>
    [8, 4, 2, 1].flatMap((bit, y) => (Number.parseInt(digit, 16) & bit ? [`M${x} ${y}h1v1h-1z`] : [])),
  );
  return (
    <svg className="stamp" viewBox="0 0 7 4" shapeRendering="crispEdges" aria-hidden="true">
      <path d={squares.join("")} fill="currentColor" />
    </svg>
  );
}
