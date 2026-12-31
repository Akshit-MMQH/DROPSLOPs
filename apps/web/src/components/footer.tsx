import Link from "next/link";

export function Footer({ sites, signedOut }: { sites: string; signedOut: boolean }) {
  return (
    <footer className="footer dark">
      <div>
        {!signedOut && (
          <nav aria-label="Footer">
            <Link href="/">Projects</Link>
            <Link href="/new">New project</Link>
          </nav>
        )}
        <p>
          Sites are served at <span>*.{sites}</span>
        </p>
        <a href="#main">Back to top</a>
      </div>
    </footer>
  );
}
