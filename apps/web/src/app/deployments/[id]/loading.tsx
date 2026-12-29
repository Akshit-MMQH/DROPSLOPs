export default function Loading() {
  return (
    <div className="skeleton" role="status">
      <span className="sr-only">Loading the deployment…</span>
      <i style={{ width: "18rem", height: "2.2rem" }} />
      <i style={{ height: "4.5rem", marginTop: "2.5rem" }} />
      <i style={{ height: "4rem" }} />
      <i style={{ height: "20rem" }} />
    </div>
  );
}
