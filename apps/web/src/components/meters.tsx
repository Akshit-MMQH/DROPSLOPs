import type { CSSProperties } from "react";
import type { Usage } from "../types";
import { Sharpen } from "./reveal";

/** How much of each limit is used up. */
export function Meters({ used, quotas }: Usage) {
  const meters = [
    ["Builds", "in 24 hours", used.buildsPerDay, quotas.buildsPerDay],
    ["Build minutes", "in 24 hours", used.buildMinutesPerDay, quotas.buildMinutesPerDay],
    ["Projects", "", used.projects, quotas.projects],
    ["Storage", "in MB", used.storageMb, quotas.storageMb],
  ] as const;
  return (
    <Sharpen>
      <dl className="columns meters">
        {meters.map(([name, unit, amount, limit]) => (
          <div key={name}>
            <dt>
              {name} <span>{unit}</span>
            </dt>
            <dd>
              {amount.toLocaleString("en")}
              <span> of {limit.toLocaleString("en")}</span>
              <i style={{ "--used": Math.min(1, amount / limit) } as CSSProperties} />
            </dd>
          </div>
        ))}
      </dl>
    </Sharpen>
  );
}
