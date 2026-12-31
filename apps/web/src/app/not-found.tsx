import Link from "next/link";
import { Headline } from "../components/headline";
import { Sharpen } from "../components/reveal";
import { Still } from "../components/still";
import tall from "../images/empty-tall.webp";
import wide from "../images/empty-wide.webp";

export default function NotFound() {
  return (
    <section className="part dark scene">
      <Still wide={wide} tall={tall} first />
      <Headline as="h1" lines={[["Not", "*found*"]]} />
      <Sharpen>
        <p className="text">There is no project or deployment at this address. It may have been deleted.</p>
        <Link href="/" className="button primary">
          All projects
        </Link>
      </Sharpen>
    </section>
  );
}
