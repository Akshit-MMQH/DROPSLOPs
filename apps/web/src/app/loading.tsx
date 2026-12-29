export default function Loading() {
  return (
    <div className="skeleton" role="status">
      <span className="sr-only">Loading…</span>
      <i style={{ width: "14rem", height: "2rem" }} />
      {[1, 2, 3, 4].map((row) => (
        <i key={row} style={{ height: "4rem" }} />
      ))}
    </div>
  );
}
