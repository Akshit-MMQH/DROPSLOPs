import Link from "next/link";

export default function NotFound() {
  return (
    <div className="narrow empty">
      <h1>Not found</h1>
      <p className="lead">There is no project or deployment at this address. It may have been deleted.</p>
      <Link href="/" className="button">
        All projects
      </Link>
    </div>
  );
}
