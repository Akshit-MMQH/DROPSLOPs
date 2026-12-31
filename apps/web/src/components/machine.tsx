import type { ReactNode } from "react";
import { Sharpen } from "./reveal";

/** Closed before launch, see SECURITY.md. */
const HOLES = 12;

/**
 * The machine as a drawing: what runs inside, the holes that were closed, and the only way out. Each note hangs
 * from the part it explains.
 */
export function Machine({ sites, builds }: { sites: number; builds: number | undefined }) {
  return (
    <Sharpen className="drawing">
      <ul className="inside cut">
        <Part name="Builds" value={builds ?? 1} note={builds === undefined ? "at a time" : "in 24 hours"} />
        <Part name="Sites" value={sites} note="live right now" />
        <Part name="Logs" value="30 days" note="kept by default" />
        <Part name="Dashboard" value="You are here" note="it runs here too" />
      </ul>
      <p className="holes" aria-hidden="true">
        {Array.from({ length: HOLES }, (_, index) => (
          <i key={index} />
        ))}
      </p>
      <p className="way-out label">
        Cloudflare Tunnel <span>outwards only, if you want it</span>
      </p>
      <ol className="notes">
        <Note number="01" title="All in one place">
          Builds, sites, logs and this dashboard run on the machine you started DROPSLOP on. No cloud account needed.
        </Note>
        <Note number="02" title="Attacked first">
          Before launch it was attacked on purpose. 12 holes were found and all 12 closed. That was a review of its
          own, not an audit by outside experts.
        </Note>
        <Note number="03" title="No open ports">
          Its services only listen on the machine itself. To share your sites, a Cloudflare Tunnel connects outwards,
          and only the GitHub accounts on your list can sign in here.
        </Note>
      </ol>
    </Sharpen>
  );
}

function Part({ name, value, note }: { name: string; value: ReactNode; note: string }) {
  return (
    <li>
      <h3 className="label">{name}</h3>
      <p>
        <b>{value}</b> <span>{note}</span>
      </p>
    </li>
  );
}

function Note({ number, title, children }: { number: string; title: string; children: string }) {
  return (
    <li>
      <span className="label" aria-hidden="true">
        {number}
      </span>
      <h3 className="title">{title}</h3>
      <p className="text">{children}</p>
    </li>
  );
}
