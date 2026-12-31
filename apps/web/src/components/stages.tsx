"use client";

import type { StaticImageData } from "next/image";
import { type ReactNode, useState } from "react";
import stage1 from "../images/stage-1.webp";
import stage2 from "../images/stage-2.webp";
import stage3 from "../images/stage-3.webp";
import stage4 from "../images/stage-4.webp";
import stage5 from "../images/stage-5.webp";
import type { Stage } from "../timeline";

/** The block after each stage */
export const STAGE_IMAGES: Record<Stage, StaticImageData> = {
  clone: stage1,
  install: stage2,
  build: stage3,
  upload: stage4,
  activate: stage5,
};

interface Panel {
  name: string;
  image: StaticImageData;
  text: ReactNode;
  figure: ReactNode;
  note: string;
}

const PANELS: Panel[] = [
  {
    name: "Clone",
    image: STAGE_IMAGES.clone,
    text: (
      <>
        Every build gets the exact commit in a new container of its own: no root, no capabilities, a{" "}
        <span className="whole">read-only</span> system.
      </>
    ),
    figure: "10 min",
    note: "is the most a build may take, with 2 CPUs and 3 GB of memory. You can change that.",
  },
  {
    name: "Install",
    image: STAGE_IMAGES.install,
    text: "With npm, pnpm or yarn. As long as the lockfile stays the same, packages come from the project's own cache.",
    figure: (
      <>
        <s>27.9 s</s> 11.9 s
      </>
    ),
    note: "for a whole deployment without and with the cache. Median of 10 runs of vite-react-flow-template on a laptop.",
  },
  {
    name: "Build",
    image: STAGE_IMAGES.build,
    text: "Your build script runs with your encrypted variables, and you read its log as it is written. No build script? Then the files go up as they are.",
    figure: "1 at a time",
    note: "The others wait in line.",
  },
  {
    name: "Upload",
    image: STAGE_IMAGES.upload,
    text: "What a build leaves behind is not trusted either. Symlinks, paths that lead out of the folder and anything over the limit are refused.",
    figure: "100 MB",
    note: "is the most a site may weigh. You can change that too.",
  },
  {
    name: "Live",
    image: STAGE_IMAGES.activate,
    text: "DROPSLOP opens the new site the way a visitor would. Only if that works does the address switch to it.",
    figure: "10 kept",
    note: "The latest ten versions that worked stay online, each at an address of its own.",
  },
];

/** The five stages side by side. The block grows from one panel to the next. */
export function Stages() {
  const [open, setOpen] = useState(0);
  return (
    <ol className="stages">
      {PANELS.map(({ name, image, text, figure, note }, index) => (
        <li
          key={name}
          data-open={index === open || undefined}
          onPointerEnter={({ pointerType }) => pointerType === "mouse" && setOpen(index)}
        >
          <h3>
            <button
              type="button"
              aria-expanded={index === open}
              aria-controls={`stage-${index + 1}`}
              onFocus={() => setOpen(index)}
              onClick={() => setOpen(index)}
            >
              <span>{String(index + 1).padStart(2, "0")}</span>
              {name}
            </button>
          </h3>
          <img src={image.src} width={image.width} height={image.height} alt="" loading="lazy" decoding="async" />
          <div id={`stage-${index + 1}`} className="body">
            <p className="figure">{figure}</p>
            <p className="note">{note}</p>
            <p className="text">{text}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}
