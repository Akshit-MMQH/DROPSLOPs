import type { Metadata } from "next";
import { NewProject } from "../../components/new-project";

export const metadata: Metadata = { title: "New project: DROPSLOP" };

export default function NewProjectPage() {
  return <NewProject />;
}
