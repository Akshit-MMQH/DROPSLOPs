"use client";

import { useState } from "react";
import type { DeploymentDetail } from "../types";
import { DeployForm } from "./deploy-form";
import { DeploymentView } from "./deployment-view";
import { Headline } from "./headline";
import { PressView } from "./press-view";
import { Sharpen } from "./reveal";

/** The form turns into the deployment it started, so you can follow it to the live site right here. */
export function NewProject() {
  const [deployment, setDeployment] = useState<DeploymentDetail | null>(null);

  if (deployment) return <DeploymentView initial={deployment} />;

  return (
    <section className="part dark new">
      <PressView trace={null} at={0} motion="resting" live={false} />
      <Headline as="h1" lines={[["New", "*project*"]]} />
      <Sharpen className="start">
        <p className="text">
          Deploy a public GitHub repository. Vite, React and plain HTML sites work without any setup.
        </p>
        <DeployForm
          onStarted={(started) => {
            setDeployment(started);
            // So that a refresh, or a copied link, leads to this deployment.
            window.history.replaceState(null, "", `/deployments/${started.id}`);
          }}
        />
      </Sharpen>
    </section>
  );
}
