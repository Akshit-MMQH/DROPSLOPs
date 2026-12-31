import type { Metadata } from "next";
import Link from "next/link";
import { apiGet } from "../../api";
import { AutoRefresh } from "../../components/auto-refresh";
import { Gauge, type Part } from "../../components/gauge";
import { Headline } from "../../components/headline";
import { type Build, Hero } from "../../components/hero";
import { Machine } from "../../components/machine";
import { Meters } from "../../components/meters";
import { Questions } from "../../components/questions";
import { Sharpen } from "../../components/reveal";
import { Sites } from "../../components/sites";
import { Stages } from "../../components/stages";
import { Still } from "../../components/still";
import failTall from "../../images/fail-tall.webp";
import failWide from "../../images/fail-wide.webp";
import fieldTall from "../../images/field-tall.webp";
import fieldWide from "../../images/field-wide.webp";
import gapTall from "../../images/gap-tall.webp";
import gapWide from "../../images/gap-wide.webp";
import { isActive, readTrace } from "../../timeline";
import type { ProjectListItem, Usage } from "../../types";
import "./home.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Projects: DROPSLOP",
  description: "Your sites on DROPSLOP: what is live, what is being built, and a place to deploy the next repository.",
};

const PARTS: Part[] = [
  { id: "deploy", label: "Deploy" },
  { id: "sites", label: "Sites" },
  { id: "why", label: "Why" },
  { id: "stages", label: "Stages" },
  { id: "machine", label: "Machine" },
  { id: "questions", label: "Questions" },
  { id: "next", label: "Next" },
];
const EXAMPLE = "https://github.com/safdarjamal/vite-template-react";

export default async function HomePage() {
  const [projects, usage] = await Promise.all([
    apiGet<ProjectListItem[]>("/projects").then((list) => list ?? []),
    apiGet<Usage>("/usage"),
  ]);
  const now = Date.now();
  const all = projects.length;
  const live = projects.filter((project) => project.live).length;

  return (
    <>
      <AutoRefresh active={projects.some(({ latest }) => latest && isActive(latest.status))} />
      <Gauge parts={PARTS} />
      <Hero build={newestBuild(projects)} now={now} />

      <section id="sites" className="part light sites-part">
        <Headline
          lines={[
            all === 0
              ? ["No sites", "*yet*"]
              : all === 1 && live === 1
                ? ["Your site", "is *live*"]
                : [live === all ? `All ${all}` : `${live} of ${all}`, "*live*"],
          ]}
        />
        {all === 0 ? (
          <div className="columns first">
            <Sharpen className="slot">
              <span className="label" aria-hidden="true">
                01
              </span>
              <p className="title">This place is free</p>
            </Sharpen>
            <Sharpen>
              <p className="text">
                Paste a public repository above, and its site shows up here. Nothing at hand? Then try this one:
              </p>
              <p className="mono example">{EXAMPLE}</p>
            </Sharpen>
          </div>
        ) : (
          <Sites projects={projects} now={now} />
        )}
        {usage && <Meters {...usage} />}
      </section>

      <section id="why" className="part dark why">
        <Headline lines={[["Builds", "*fail.*"], ["Sites", "*stay up.*"]]} />
        <div className="columns">
          <Sharpen className="aside">
            <p className="text">
              DROPSLOP opens every new version the way a visitor would. Only when it answers does your address switch
              over. If any stage fails, everyone keeps seeing the last version that worked.
            </p>
          </Sharpen>
        </div>
        <Still wide={failWide} tall={failTall} />
      </section>

      <section id="stages" className="part light">
        <Headline lines={[["Five", "*stages.*"], ["One", "*block.*"]]} />
        <div className="columns">
          <Sharpen className="aside">
            <p className="text">
              Every cube stands for a few milliseconds of a real build. A slow install makes a tall block, a cached one
              a low block. The amber on top is the moment your site goes live.
            </p>
          </Sharpen>
        </div>
        <Stages />
      </section>

      <section id="machine" className="part dark machine">
        <Still wide={fieldWide} tall={fieldTall} />
        <Headline lines={[["One", "*machine.*"], ["*Yours.*"]]} />
        <Machine sites={live} builds={usage?.used.buildsPerDay} />
      </section>

      <section id="questions" className="part light">
        <Headline lines={[["Straight", "*answers.*"]]} />
        <Questions />
      </section>

      <section id="next" className="part dark next">
        <Still wide={gapWide} tall={gapTall} />
        <Headline lines={all === 0 ? [["Drop your"], ["*first one.*"]] : [["Drop the"], ["*next one.*"]]} />
        <Sharpen>
          <p className="text">All it takes is the address of a repository.</p>
          <Link href="/new" className="button primary">
            Deploy a repository
          </Link>
        </Sharpen>
      </section>
    </>
  );
}

/** What the block shows: a build that is running, or the last one that went live and was timed. */
function newestBuild(projects: ProjectListItem[]): Build | null {
  const running = projects.find(({ latest }) => latest && isActive(latest.status) && latest.status !== "queued");
  if (running?.latest) return { name: running.name, deployment: running.latest };
  const finished = projects
    .flatMap(({ name, live }) => (live && readTrace(live.stageTimings) ? [{ name, deployment: live }] : []))
    .sort((a, b) => b.deployment.createdAt.localeCompare(a.deployment.createdAt));
  return finished[0] ?? null;
}
